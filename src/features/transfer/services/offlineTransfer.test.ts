import { afterEach, describe, expect, it, vi } from "vitest";

import { createR2TransferDescriptor, decodeTransferDescriptor } from "../protocol/fileProtocol";
import { deleteUnpublishedFile, deleteUploadedFile, uploadFile } from "./r2Transfer";

const code = "12345678";
const fileName = "离线示例视频.mp4";
const objectKey = "users/owner/2026-01-02/unique-" + fileName;
const credentials = {
  objectKey,
  endpoint: "https://test.r2.cloudflarestorage.com",
  accountId: "test",
  bucket: "temporary",
  accessKeyId: "test-id",
  secretAccessKey: "test-secret",
  sessionToken: "test-token",
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const file = new File(["test"], fileName, { type: "video/mp4" });
const signal = new AbortController().signal;
const record = { code, objectKey, fileName, signal };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function offer(key = objectKey) {
  return json({
    status: "found",
    variant: "r2",
    offer: JSON.stringify(createR2TransferDescriptor({
      file,
      sha256: "ab".repeat(32),
      objectKey: key,
      downloadUrl: "https://test.r2.cloudflarestorage.com/example",
      expiresAt: Date.now() + 60_000,
    })),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("offline uploads", () => {
  it("uploads and publishes a 28 MiB MP4 without a receiver or a probe object", { timeout: 30_000 }, async () => {
    const video = new File([new Uint8Array(28 * 1024 * 1024)], fileName, { type: "video/mp4" });
    const requests: Request[] = [];
    let offer = "";
    let usage;
    vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
      const req = typeof input === "string" ? new Request(input, init) : input;
      requests.push(req);
      const url = new URL(req.url);
      if (url.pathname === "/v1/r2/credentials") return json(credentials);
      if (url.searchParams.has("uploads")) return new Response("<UploadId>id</UploadId>");
      if (req.method === "PUT") return new Response("", { headers: { ETag: '"etag"' } });
      if (url.searchParams.has("uploadId")) return new Response("<CompleteMultipartUploadResult />");
      if (url.pathname === "/v1/pickups") {
        const body = await req.json();
        expect(body.variant).toBe("r2");
        offer = body.offer;
        return json({ code, expiresAt: Date.now() + 3_600_000 });
      }
      if (url.pathname === "/v1/usage/transfers") {
        usage = await req.json();
        return json({ recorded: true });
      }
      throw new Error("Unexpected request");
    });
    const result = await uploadFile({ file: video, signal });
    expect(requests.map((req) => req.method)).toEqual(["POST", "POST", "PUT", "PUT", "PUT", "PUT", "POST", "POST", "POST"]);
    const parts = requests.filter((req) => req.method === "PUT");
    expect(parts.map((part) => new URL(part.url).searchParams.get("partNumber"))).toEqual(["1", "2", "3", "4"]);
    expect(decodeURIComponent(new URL(parts[0].url).pathname)).toBe("/temporary/" + objectKey);
    expect(result.pickup).toEqual({ code, expiresAt: Date.parse(credentials.expiresAt) });
    expect(result.protocol).toBe(offer);
    expect(await decodeTransferDescriptor(offer)).toMatchObject({
      file: { size: video.size, name: fileName, type: "video/mp4", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
      route: { objectKey },
    });
    expect(usage).toMatchObject({ service: "r2", bytes: video.size });
  });

  it.each([
    ["failed", 204],
    ["aborted", 204],
    ["failed", 503],
    ["aborted", 503],
  ] as const)("handles %s publication and cleanup HTTP %s", async (failure, status) => {
    const controller = new AbortController();
    const onCleanupPending = vi.fn();
    const send = vi.fn(function (this: XMLHttpRequest) {
      Object.defineProperty(this, "status", { value: 200 });
      this.onload?.(new ProgressEvent("load"));
    });
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(send);
    const api = vi.fn().mockResolvedValueOnce(json(credentials));
    if (failure === "failed") api.mockResolvedValueOnce(json({ error: "Pickup unavailable" }, 503));
    api.mockResolvedValueOnce(new Response(null, { status }));
    vi.stubGlobal("fetch", api);
    await expect(uploadFile({
      file,
      signal: controller.signal,
      onCleanupPending,
      onProtocolReady: () => { if (failure === "aborted") controller.abort(); },
    })).rejects.toThrow(status === 503 ? /云端文件清理也未确认/ : failure === "failed" ? /Pickup unavailable/ : /abort/i);
    expect(send).toHaveBeenCalledWith(file);
    const [request, init] = api.mock.calls.at(-1)!;
    expect(request.method).toBe("DELETE");
    expect(init.signal.aborted).toBe(false);
    expect(onCleanupPending.mock.calls).toEqual(status === 503 ? [[objectKey]] : []);
  });
});

describe("offline deletion", () => {
  it("retries unpublished cleanup with a fresh exact-key grant and no pickup operations", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce(json({ ...credentials, sessionToken: "renewed-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", api);
    await deleteUnpublishedFile({ objectKey, fileName, signal });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[0][0]).toMatch(/\/v1\/r2\/credentials$/);
    expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({ fileName, objectKey });
    const request = api.mock.calls[1][0] as Request;
    expect(request.method).toBe("DELETE");
    expect(decodeURIComponent(new URL(request.url).pathname)).toBe("/temporary/" + objectKey);
    expect(request.headers.get("x-amz-security-token")).toBe("renewed-token");
  });

  it.each([
    json({ error: "objectKey does not belong to this user" }, 403),
    json({ ...credentials, objectKey: "users/owner/something-else" }),
    json({ ...credentials, expiresAt: new Date(0).toISOString() }),
  ])("rejects unpublished cleanup without a valid exact-key grant (%#)", async (response) => {
    const api = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", api);
    await expect(deleteUnpublishedFile({ objectKey, fileName, signal })).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("renews credentials, revokes the matching code and sends a signed, single-object DELETE", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce(json(credentials))
      .mockResolvedValueOnce(offer())
      .mockResolvedValueOnce(json({ cancelled: true }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", api);
    await deleteUploadedFile(record);
    expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({ fileName, objectKey });
    expect(api.mock.calls[2][0]).toMatch(/\/12345678\/cancel$/);
    const req = api.mock.calls[3][0] as Request;
    expect(req.method).toBe("DELETE");
    expect(decodeURIComponent(new URL(req.url).pathname)).toBe("/temporary/" + objectKey);
    expect(req.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
    expect(req.headers.get("x-amz-security-token")).toBe(credentials.sessionToken);
  });

  it.each([
    [404, "Pickup code not found or expired"],
    [410, "Pickup transfer was cancelled"],
  ] as const)("still removes the object after pickup status %s", async (status, error) => {
    const api = vi.fn()
      .mockResolvedValueOnce(json(credentials))
      .mockResolvedValueOnce(json({ error }, status))
      .mockResolvedValueOnce(new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }));
    vi.stubGlobal("fetch", api);
    await deleteUploadedFile(record);
    expect(api.mock.calls[2][0].method).toBe("DELETE");
    expect(api).toHaveBeenCalledTimes(3);
  });

  it.each([
    [json({ error: "Unauthorized" }, 401)],
    [json({ error: "objectKey does not belong to this user" }, 403)],
    [json({ ...credentials, objectKey: "users/owner/other" })],
    [json({ ...credentials, expiresAt: new Date(0).toISOString() })],
    [json(credentials), offer("users/owner/other")],
    [json(credentials), json({ error: "Not found" }, 404)],
    [json(credentials), offer(), json({ error: "forbidden" }, 403)],
    [json(credentials), offer(), json({ error: "Conflict" }, 409)],
  ])("stops before DELETE if either authorization or revocation is unconfirmed (%#)", async (...responses) => {
    const api = vi.fn();
    for (const response of responses) api.mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", api);
    await expect(deleteUploadedFile(record)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(responses.length);
  });

  it("does not discard a deletion error after cancellation, then allows retry", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce(json(credentials))
      .mockResolvedValueOnce(offer())
      .mockResolvedValueOnce(json({ cancelled: true }))
      .mockResolvedValueOnce(new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }))
      .mockResolvedValueOnce(json(credentials))
      .mockResolvedValueOnce(json({ error: "Pickup transfer was cancelled" }, 410))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", api);
    await expect(deleteUploadedFile(record)).rejects.toThrow("HTTP 403");
    await expect(deleteUploadedFile(record)).resolves.toBeUndefined();
    expect(api).toHaveBeenCalledTimes(7);
  });
});

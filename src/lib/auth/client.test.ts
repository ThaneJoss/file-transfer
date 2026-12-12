import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/mocks/server";
import { getSession, loginUrl, signOut } from "./client";

describe("central sign-in", () => {
  it("passes only a valid pickup link to the same-origin login endpoint", () => {
    expect(loginUrl("?code=12345678&returnTo=https://example.com")).toBe("/api/auth/login?returnTo=%2F%3Fcode%3D12345678");
    for (const search of ["", "?code=123", "?code=%2F%2Fexample.com", "?returnTo=//example.com"]) {
      expect(loginUrl(search)).toBe("/api/auth/login?returnTo=%2F");
    }
  });

  it("requests the cookie session without exposing unrelated data", async () => {
    const user = { id: "u1", name: "姓名" };
    server.use(http.get(`${window.location.origin}/api/auth/get-session`, ({ request }) => {
      expect(request.credentials).toBe("same-origin");
      expect(request.headers.has("x-pickup-guest-token")).toBe(false);
      return HttpResponse.json({ user: { ...user, extra: "private" }, other: "private" });
    }));
    await expect(getSession(new AbortController().signal)).resolves.toEqual({ user });
  });

  it("rejects malformed sessions and failed sign-out", async () => {
    server.use(
      http.get(`${window.location.origin}/api/auth/get-session`, () => HttpResponse.json({ user: {} })),
      http.post(`${window.location.origin}/api/auth/sign-out`, () => HttpResponse.json({ success: false })),
    );
    await expect(getSession(new AbortController().signal)).rejects.toThrow("Invalid session");
    await expect(signOut()).rejects.toThrow("退出登录失败");
  });
});

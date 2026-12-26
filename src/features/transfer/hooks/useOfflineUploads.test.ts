import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOfflineUploads } from "./useOfflineUploads";

vi.mock("../services/r2Transfer", () => ({
  uploadFile: async ({ file }: { file: File }) => ({
    descriptor: { route: { objectKey: "files/" + file.name, expiresAt: Date.now() + 60_000 } },
    pickup: { code: "12345678", expiresAt: Date.now() + 60_000 },
  }),
  deleteUploadedFile: vi.fn(),
  deleteUnpublishedFile: vi.fn(),
}));

const values = new Map<string, string>();
const openTab = (user = "owner") => renderHook(() => useOfflineUploads(user));
async function upload(tab: ReturnType<typeof openTab>, name: string) {
  act(() => tab.result.current.setFile(new File(["hello"], name)));
  await act(() => tab.result.current.start());
}

describe("offline records", () => {
  beforeEach(() => {
    values.clear();
    vi.stubGlobal("localStorage", {
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("saves independently before storage events arrive and never resurrects another tab's deletion", async () => {
    const first = openTab();
    const second = openTab();
    await upload(first, "one");
    await upload(second, "two");
    expect(values.size).toBe(2);
    const stale = openTab();
    expect(stale.result.current.records.map((item) => item.fileName).sort()).toEqual(["one", "two"]);
    expect(openTab("someone-else").result.current.records).toEqual([]);

    await act(() => first.result.current.remove(first.result.current.current!));
    await upload(stale, "three");
    expect(openTab().result.current.records.map((item) => item.fileName).sort()).toEqual(["three", "two"]);
  });

  it("syncs pending cleanup across tabs and drops it after 24 hours", () => {
    vi.useFakeTimers();
    const tab = openTab();
    const record = {
      objectKey: "files/pending", fileName: "pending", code: "", createdAt: Date.now(),
      expiresAt: 0, deletionRequested: true, unpublished: true,
    };
    const key = "file-transfer:offline:owner:" + encodeURIComponent(record.objectKey);
    values.set(key, JSON.stringify(record));
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key })); });
    expect(tab.result.current.records).toEqual([record]);
    act(() => { vi.advanceTimersByTime(24 * 60 * 60 * 1000); });
    expect(tab.result.current.records).toEqual([]);
    expect(values.size).toBe(0);
  });

  it("keeps an upload manageable in memory when storage is full", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    const tab = openTab();
    await upload(tab, "unsaved");
    expect(tab.result.current.storageWarning).toBe(true);
    expect(tab.result.current.current?.fileName).toBe("unsaved");
  });
});

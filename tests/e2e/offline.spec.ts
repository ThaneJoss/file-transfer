import { expect, test } from "./support/test";
import {
  apiBaseUrl, decodeConnectionCodePayload, expectNoHorizontalOverflow,
  installAppMocks, r2Origin, selectFile,
} from "./support/app";

test("offline files remain downloadable after reload and can be deleted by the sender", async ({ page }) => {
  const mocks = await installAppMocks(page);
  const events: string[] = [];
  await page.route(r2Origin + "/**", async (route) => {
    const request = route.request();
    if (request.method() !== "DELETE") return route.fallback();
    expect(new URL(request.url()).pathname).toBe("/demo-bucket/users/server/demo.txt");
    expect(request.headers().authorization).toContain("Credential=temporary-access-key/");
    events.push("delete");
    return route.fulfill({ status: 204 });
  });
  await page.route(apiBaseUrl + "/v1/pickups/12345678/cancel", (route) => {
    events.push("revoke");
    return route.fallback();
  });
  await page.goto("/");
  await selectFile(page, "离线示例.txt", "hello");
  await page.getByTestId("transfer-speed-offline").click();
  await page.getByRole("button", { name: "开始上传" }).click();
  await expect(page.getByTestId("pickup-code")).toHaveText("12345678");
  expect(mocks.getUploadedBody()?.toString()).toBe("hello");
  expect(mocks.getPostedVariant()).toBe("r2");
  const offer = await decodeConnectionCodePayload(page, mocks.getPostedOffer());
  expect(offer.file).toMatchObject({ name: "离线示例.txt", size: 5 });
  await page.getByRole("button", { name: "复制分享链接" }).click();
  const link = await page.evaluate(() => window.__appTest.clipboardText);
  expect(link).toBe(apiBaseUrl + "/?code=12345678");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/X-Amz|temporary-session|temporary-secret/i);

  await page.goto(link);
  await expect(page.getByTestId("receiver-file")).toContainText("离线示例.txt");
  await page.getByRole("button", { name: "开始接收" }).click();
  await expect(page.getByTestId("download-complete")).toContainText("文件已安全保存");
  await page.goto("/");
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByTestId("transfer-speed-offline").click();
  await expect(page.getByTestId("offline-history")).toContainText("离线示例.txt");
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "删除文件" }).click();
  await page.getByRole("button", { name: "取消删除" }).click();
  expect(events).toEqual([]);
  await page.getByRole("button", { name: "删除文件" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByTestId("offline-history")).toHaveCount(0);
  expect(events).toEqual(["revoke", "delete"]);
  await page.reload();
  await page.getByTestId("transfer-speed-offline").click();
  await expect(page.getByTestId("offline-history")).toHaveCount(0);
});

test("a failed DELETE can be retried after revocation without showing a stale link", async ({ page }) => {
  await installAppMocks(page);
  let attempts = 0;
  await page.route(r2Origin + "/**", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    attempts++;
    return route.fulfill({ status: attempts === 1 ? 503 : 204 });
  });
  await page.route(apiBaseUrl + "/v1/pickups/12345678", (route) =>
    attempts ? route.fulfill({ status: 410, json: { error: "Pickup transfer was cancelled" } }) : route.fallback(),
  );
  await page.goto("/");
  await page.getByTestId("transfer-speed-offline").click();
  await selectFile(page);
  await page.getByRole("button", { name: "开始上传" }).click();
  await page.getByRole("button", { name: "删除文件" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByRole("alert")).toContainText("删除失败");
  await expect(page.getByRole("button", { name: "复制分享链接" })).toHaveCount(0);
  await page.reload();
  await page.getByTestId("transfer-speed-offline").click();
  await page.getByRole("button", { name: "重试删除" }).click();
  await expect(page.getByTestId("offline-history")).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("keeps an unpublished file manageable if automatic cleanup also failed", async ({ page }) => {
  await installAppMocks(page);
  let attempts = 0;
  await page.route(apiBaseUrl + "/v1/pickups", (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable" } }),
  );
  await page.route(r2Origin + "/**", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    return route.fulfill({ status: ++attempts === 1 ? 503 : 204 });
  });
  await page.goto("/");
  await page.getByTestId("transfer-speed-offline").click();
  await selectFile(page, "待清理.txt");
  await page.getByRole("button", { name: "开始上传" }).click();
  await expect(page.getByTestId("offline-history")).toContainText("待清理.txt");
  await expect(page.getByTestId("pickup-code")).toHaveCount(0);
  await page.reload();
  await page.getByTestId("transfer-speed-offline").click();
  await expect(page.getByTestId("offline-history")).toContainText("云端文件待清理");
  await page.getByRole("button", { name: "重试删除" }).click();
  await expect(page.getByTestId("offline-history")).toHaveCount(0);
  expect(attempts).toBe(2);
});

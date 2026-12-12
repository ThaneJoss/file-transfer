import { expect, test } from "@playwright/test";

test("local OAuth handoff sets an HttpOnly cookie and revocation survives reload", async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error("The local Worker baseURL is required");
  await context.route("**/*", (route) => new URL(route.request().url()).origin === baseURL
    ? route.continue()
    : route.abort("blockedbyclient"));
  await page.goto("/");
  const start = await page.getByTestId("transfer-login").getAttribute("href");
  expect(start).toBe("/api/auth/login?returnTo=%2F");
  const response = await context.request.get(start!, { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  const authorize = new URL(response.headers().location);
  expect(authorize.origin + authorize.pathname).toBe("https://login.thanejoss.com/oauth/authorize");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  const callback = new URL(authorize.searchParams.get("redirect_uri")!);
  expect(callback.origin + callback.pathname).toBe(baseURL + "/api/auth/callback");
  callback.searchParams.set("code", "C".repeat(43));
  callback.searchParams.set("state", authorize.searchParams.get("state")!);
  await page.goto(callback.href);
  await expect(page).toHaveURL(baseURL + "/");
  await expect(page.getByTestId("account-area")).toContainText("测试账户");
  await expect(page.getByRole("link", { name: "账户总览" })).toHaveAttribute("href", "https://account.thanejoss.com/login");
  expect((await context.cookies()).find((cookie) => cookie.name === "__Host-file-access")).toMatchObject({
    httpOnly: true, secure: true, sameSite: "Lax",
  });
  expect(await page.evaluate(() => document.cookie)).not.toContain("__Host-file-");
  expect((await context.request.get(callback.href)).status()).toBe(400);
  await page.reload();
  await expect(page.getByTestId("header-usage-summary")).toBeVisible();
  expect((await context.request.get("/v1/me")).status()).toBe(200);
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByTestId("transfer-login")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("transfer-login")).toBeVisible();
  expect((await context.request.get("/v1/me")).status()).toBe(401);
});

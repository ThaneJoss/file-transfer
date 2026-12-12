import { expect, test } from "./support/test";
import { installAppMocks } from "./support/app";

const loginPath = "/api/auth/login?returnTo=%2F";
const accountUrl = "https://account.thanejoss.com/login";

test.describe("central authentication", () => {
  test("sends both login links through the same-origin OAuth entry point", async ({ page }) => {
    await installAppMocks(page, { signedIn: false });
    await page.route("**/api/auth/login?*", (route) => route.fulfill({ contentType: "text/plain", body: "Login entry" }));
    await page.goto("/?returnTo=https://example.org/");
    await expect(page.getByTestId("account-area").getByRole("link", { name: "登录" })).toHaveAttribute("href", loginPath);
    await expect(page.getByTestId("transfer-login")).toHaveAttribute("href", loginPath);
    await page.getByRole("link", { name: "使用通行密钥登录" }).click();
    await expect(page).toHaveURL(loginPath);
  });

  test("links to the central profile, displays quota and signs out", async ({ page }) => {
    await installAppMocks(page);
    await page.goto("/");
    await expect(page.getByTestId("account-area")).toContainText("测试用户");
    await expect(page.getByTestId("header-usage-summary")).toContainText("15.00 MB / 50.00 MB");
    await expect(page.getByRole("link", { name: "账户总览" })).toHaveAttribute("href", accountUrl);
    const signOut = page.waitForRequest("/api/auth/sign-out");
    await page.getByRole("button", { name: "退出登录" }).click();
    expect((await signOut).method()).toBe("POST");
    await expect(page.getByTestId("transfer-login")).toBeVisible();
    await expect(page.getByTestId("account-area")).not.toContainText("测试用户");
    await page.reload();
    await expect(page.getByTestId("transfer-login")).toBeVisible();
  });

  test("rechecks the session after signing out on the other site", async ({ page }) => {
    await installAppMocks(page);
    await page.goto("/");
    await expect(page.getByTestId("header-usage-summary")).toBeVisible();
    await page.route("/api/auth/get-session", (route) => route.fulfill({ contentType: "application/json", body: "null" }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("transfer-login")).toBeVisible();
    await expect(page.getByTestId("header-usage-summary")).toHaveCount(0);
  });
});

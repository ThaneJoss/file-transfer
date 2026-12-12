import { describe, expect, it } from "vitest";
import { bindings, issueToken, registerUser, request, startLogin, updateCookies } from "./support";

describe("central OAuth login", () => {
  it("exchanges the browser-bound code with S256 PKCE and only exposes the profile", async () => {
    const { login, jar, authorize, profile, callback } = await startLogin("/?code=12345678");
    expect(authorize.origin + authorize.pathname).toBe("https://login.thanejoss.com/oauth/authorize");
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: "file-transfer",
      response_type: "code",
      redirect_uri: "https://file.thanejoss.com/api/auth/callback",
      code_challenge_method: "S256",
      scope: "profile",
    });
    expect(authorize.searchParams.get("state")).toMatch(/^[a-zA-Z0-9_-]{43}$/u);
    expect(authorize.searchParams.get("code_challenge")).toMatch(/^[a-zA-Z0-9_-]{43}$/u);
    expect(authorize.searchParams.has("code_verifier")).toBe(false);
    expect(login.headers.get("Cache-Control")).toBe("no-store");
    expect(login.headers.get("Set-Cookie")).toContain("Max-Age=600");

    const result = await request(callback, {}, jar);
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe("/?code=12345678");
    for (const cookie of [...login.headers.getSetCookie(), ...result.headers.getSetCookie()]) {
      expect(cookie.startsWith("__Host-")).toBe(true);
      for (const flag of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"]) expect(cookie).toContain(flag);
      expect(cookie).not.toContain("Domain=");
    }
    expect((await request(callback, {}, jar)).status).toBe(400);
    updateCookies(result, jar);
    expect(jar.has("__Host-file-oauth")).toBe(false);
    expect(jar.has("__Host-file-access")).toBe(true);
    const session = await request("/api/auth/get-session", {}, jar);
    expect(await session.json()).toEqual({ user: { id: profile.sub, name: profile.name } });
    expect((await request(callback, {}, jar)).status).toBe(400);
    const retired = await bindings.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('session', 'account', 'passkey', 'passkey_registration_context', 'verification')",
    ).all();
    expect(retired.results).toEqual([]);
  });

  it("rejects missing, swapped, tampered or ambiguous transactions and invalid clients", async () => {
    const { jar, callback } = await startLogin();
    const other = await startLogin();
    expect((await request(callback)).status).toBe(400);
    expect((await request(callback, {}, other.jar)).status).toBe(400);
    expect((await request(callback + "&state=other", {}, jar)).status).toBe(400);
    expect((await request(callback + "&iss=https://other.example", {}, jar)).status).toBe(400);
    const parts = decodeURIComponent(jar.get("__Host-file-oauth")!).split(".");
    parts[1] = "A".repeat(43);
    jar.set("__Host-file-oauth", encodeURIComponent(parts.join(".")));
    expect((await request(callback, {}, jar)).status).toBe(400);
    const wrongClient = await startLogin("/", { client_id: "account" });
    expect((await request(wrongClient.callback, {}, wrongClient.jar)).status).toBe(400);
  });

  it("keeps redirects on the transfer page and preserves old subject and quota records", async () => {
    const existing = await registerUser("Existing");
    await bindings.DB.prepare("INSERT INTO user_quota VALUES (?, 'turn', 'bytes', 123, 0)").bind(existing.user.id).run();
    for (const target of ["//other.example", "/admin", "https://other.example/", "/?code=12345678&next=bad"]) {
      const { jar, callback } = await startLogin(target, { sub: existing.user.id, name: "Renamed" });
      const result = await request(callback, {}, jar);
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe("/");
    }
    expect(await bindings.DB.prepare("SELECT name FROM user WHERE id = ?").bind(existing.user.id).first("name")).toBe("Renamed");
    expect(await bindings.DB.prepare("SELECT limit_value FROM user_quota WHERE user_id = ?").bind(existing.user.id).first("limit_value")).toBe(123);
  });

  it("requires same-origin logout and rechecks revocation even if a cookie was retained", async () => {
    const { jar } = await registerUser("Logout");
    const rejected = await request("/api/auth/sign-out", { method: "POST", headers: { Origin: "https://other.example" } }, jar);
    expect(rejected.status).toBe(403);
    expect((await request("/v1/me", {}, jar)).status).toBe(200);
    const logout = await request("/api/auth/sign-out", { method: "POST" }, jar);
    expect(logout.status).toBe(200);
    expect((await request("/v1/me", {}, jar)).status).toBe(401);
    expect(await (await request("/api/auth/get-session", {}, jar)).json()).toBeNull();
    updateCookies(logout, jar);
    expect(jar.size).toBe(0);
  });

  it("only allows usage:read tokens from the account client to read that subject's summary", async () => {
    const { jar, user } = await registerUser("Usage");
    await bindings.DB.prepare("INSERT INTO user_quota VALUES (?, 'turn', 'bytes', 123, 0)").bind(user.id).run();
    const profile = { sub: user.id, name: user.name, client_id: "account", scope: "profile usage:read" };
    const usage = (token: string) => request("/api/auth/usage?user_id=other", { headers: { Authorization: "Bearer " + token } });
    expect((await request("/api/auth/usage", {}, jar)).status).toBe(401);
    expect((await usage(issueToken({ ...profile, scope: "profile" }))).status).toBe(401);
    expect((await usage(issueToken({ ...profile, client_id: "file-transfer" }))).status).toBe(401);
    const token = issueToken(profile);
    const result = await usage(token);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ summary: expect.arrayContaining([expect.objectContaining({ service: "turn", quota: 123 })]) });
    expect((await request("/v1/me", {}, new Map([["__Host-file-access", token]]))).status).toBe(401);
  });

  it("keeps authentication routes off preview and unrelated hostnames", async () => {
    for (const origin of ["https://file-transfer.thanejoss.workers.dev", "https://other.example"]) {
      for (const path of ["/api/auth/login", "/api/auth/callback", "/api/auth/get-session"]) {
        expect((await request(path, {}, undefined, origin)).status).toBe(404);
      }
    }
  });
});

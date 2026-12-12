import { env } from "cloudflare:test";
import { expect } from "vitest";
import type { Bindings } from "../src/types";

const { default: app } = await import("../src/index");

const apiOrigin = "https://file.thanejoss.com";
export type CookieJar = Map<string, string>;

type Identity = { sub: string; name: string; client_id: string; scope: string };

const grants = new Map<string, { profile: Identity; challenge: string }>();
const tokens = new Map<string, Identity>();

function random() {
  return Array.from(crypto.getRandomValues(new Uint8Array(22)), (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 43);
}

export function issueToken(profile: Identity) {
  const token = random();
  tokens.set(token, profile);
  return token;
}

// Replace only the remote Service Binding. The actual client exchanges the
// code, writes the user projection into test D1, and authenticates each call.
async function loginFetch(input: RequestInfo, init?: RequestInit) {
  const req = new Request(input, init);
  const url = new URL(req.url);
  expect(url.origin).toBe("https://login.thanejoss.com");
  if (url.pathname === "/oauth/userinfo") {
    const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/u)?.[1];
    const profile = token && tokens.get(token);
    return profile ? Response.json(profile) : new Response(null, { status: 401 });
  }

  expect(req.method).toBe("POST");
  expect(req.headers.get("Content-Type")).toContain("application/x-www-form-urlencoded");
  const params = new URLSearchParams(await req.text());
  if (url.pathname === "/oauth/revoke") {
    tokens.delete(params.get("token")!);
    return new Response(null);
  }
  expect(url.pathname).toBe("/oauth/token");
  expect(params.get("client_id")).toBe("file-transfer");
  expect(params.get("grant_type")).toBe("authorization_code");
  expect(params.get("redirect_uri")).toBe(apiOrigin + "/api/auth/callback");
  const grant = grants.get(params.get("code")!);
  grants.delete(params.get("code")!);
  const verifier = params.get("code_verifier")!;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  if (!grant || grant.challenge !== challenge) return new Response(null, { status: 400 });
  return Response.json({ access_token: issueToken(grant.profile), token_type: "Bearer", expires_in: 3600 });
}

export const bindings = { ...env, LOGIN: { fetch: loginFetch } } as unknown as Bindings;

export function updateCookies(response: Response, jar: CookieJar) {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(";", 1);
    const separator = pair.indexOf("=");
    const name = pair.slice(0, separator);
    if (cookie.includes("Max-Age=0")) jar.delete(name);
    else if (separator > 0) jar.set(name, pair.slice(separator + 1));
  }
}

export async function request(path: string, init: RequestInit = {}, jar?: CookieJar, origin = apiOrigin) {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", apiOrigin);
  if (jar?.size) {
    headers.set("Cookie", Array.from(jar, ([name, value]) => name + "=" + value).join("; "));
  }
  return app.fetch(new Request(origin + path, { ...init, headers }), bindings);
}

export async function startLogin(returnTo = "/", overrides: Partial<Identity> = {}) {
  const jar: CookieJar = new Map();
  const login = await request("/api/auth/login?returnTo=" + encodeURIComponent(returnTo), {}, jar);
  expect(login.status).toBe(302);
  const authorize = new URL(login.headers.get("Location")!);
  updateCookies(login, jar);
  const profile = { sub: crypto.randomUUID(), name: "User", client_id: "file-transfer", scope: "profile", ...overrides };
  const code = random();
  grants.set(code, { profile, challenge: authorize.searchParams.get("code_challenge")! });
  const state = authorize.searchParams.get("state")!;
  return { login, jar, authorize, profile, callback: "/api/auth/callback?code=" + code + "&state=" + state };
}

export async function registerUser(label: string) {
  const { jar, callback, profile } = await startLogin("/", { name: label + " " + crypto.randomUUID() });
  const response = await request(callback, {}, jar);
  expect(response.status).toBe(303);
  updateCookies(response, jar);
  const me = await request("/v1/me", {}, jar);
  expect(me.status).toBe(200);
  const user = { id: profile.sub, name: profile.name };
  expect(await me.json()).toEqual({ user });
  return { jar, user };
}

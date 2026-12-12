import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Bindings } from "./types";
import { getUsageSummary } from "./usage";

const issuer = "https://login.thanejoss.com";
const clientId = "file-transfer";
const transactionCookie = "__Host-file-oauth";
const accessCookie = "__Host-file-access";
const cookieOptions = { secure: true, httpOnly: true, sameSite: "Lax", path: "/" } as const;
const opaque = /^[A-Za-z0-9_-]{43}$/u;
const loginSeconds = 600;

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function randomValue() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function destination(input?: string) {
  return input && /^\/\?code=[0-9]{8}$/u.test(input) ? input : "/";
}

function callbackUrl(env: Bindings) {
  return env.APP_ORIGIN + "/api/auth/callback";
}

async function loginRequest(env: Bindings, endpoint: string, init: RequestInit) {
  const unavailable = new HTTPException(502, { message: "统一登录服务暂时不可用，请稍后重试。" });
  try {
    const response = await env.LOGIN.fetch(issuer + "/oauth/" + endpoint, { ...init, redirect: "manual" });
    if (response.status >= 500 || response.status === 429) throw unavailable;
    return response;
  } catch {
    throw unavailable;
  }
}

async function identity(env: Bindings, token: string | undefined, client: "file-transfer" | "account") {
  if (!token || !opaque.test(token)) return null;
  const response = await loginRequest(env, "userinfo", {
    headers: { Authorization: "Bearer " + token },
  });
  if (!response.ok) return null;
  const profile = await response.json<{ sub: string; name: string; client_id: string; scope: string }>();
  const requiredScope = client === "account" ? "usage:read" : "profile";
  if (
    profile?.client_id !== client || typeof profile.scope !== "string" ||
    !profile.scope.split(" ").includes(requiredScope) ||
    typeof profile.sub !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/u.test(profile.sub) ||
    typeof profile.name !== "string" || !profile.name
  ) return null;
  return { id: profile.sub, name: profile.name };
}

export async function readSession(c: Context<AppEnv>) {
  if (new URL(c.req.url).origin !== c.env.APP_ORIGIN) return null;
  return identity(c.env, getCookie(c, accessCookie), clientId);
}

export const auth = new Hono<AppEnv>();

auth.use("*", async (c, next) => {
  if (new URL(c.req.url).origin !== c.env.APP_ORIGIN) return c.notFound();
  await next();
});

auth.get("/login", async (c) => {
  const state = randomValue();
  const verifier = randomValue();
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: callbackUrl(c.env),
    scope: "profile",
    state,
    code_challenge: base64url(new Uint8Array(challenge)),
    code_challenge_method: "S256",
  });
  const target = destination(c.req.query("returnTo"));
  const expires = Date.now() + loginSeconds * 1000;
  setCookie(c, transactionCookie, [state, verifier, expires, target].join("."), {
    ...cookieOptions,
    maxAge: loginSeconds,
  });
  return c.redirect(issuer + "/oauth/authorize?" + params);
});

auth.get("/callback", async (c) => {
  const [state, verifier, expires, target] = (getCookie(c, transactionCookie) ?? "").split(".");
  setCookie(c, transactionCookie, "", { ...cookieOptions, maxAge: 0 });
  const params = new URL(c.req.url).searchParams;
  const code = params.get("code");
  const retry = () => c.html(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录未完成</title><p>登录未完成或链接已失效。</p><a href="/">返回文件中转站重新登录</a></html>',
    400,
  );
  if (
    !opaque.test(state) || !opaque.test(verifier) || !(Number(expires) > Date.now()) ||
    params.getAll("state").length !== 1 || params.get("state") !== state ||
    params.getAll("code").length !== 1 || !code || !opaque.test(code) ||
    params.has("error") || (params.has("iss") && params.get("iss") !== issuer)
  ) return retry();

  const response = await loginRequest(c.env, "token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: callbackUrl(c.env),
      code,
      code_verifier: verifier,
    }),
  });
  if (!response.ok) return retry();
  const grant = await response.json<{ token_type: string; access_token: string; expires_in: number }>();
  if (
    grant?.token_type !== "Bearer" || !Number.isSafeInteger(grant.expires_in) || grant.expires_in < 1
  ) return retry();
  const user = await identity(c.env, grant.access_token, clientId);
  if (!user) return retry();

  // Keep existing usage, R2 object ownership and quotas keyed by the same sub.
  // The legacy user table requires a unique placeholder email. Never match on it.
  const now = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `INSERT INTO user (id, name, email, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
     WHERE user.name != excluded.name`,
  ).bind(user.id, user.name, user.id + "@oauth.invalid", now, now).run();

  setCookie(c, accessCookie, grant.access_token, { ...cookieOptions, maxAge: grant.expires_in });
  return c.redirect(destination(target), 303);
});

auth.get("/get-session", async (c) => {
  const user = await readSession(c);
  return c.json(user ? { user } : null);
});

auth.post("/sign-out", async (c) => {
  if (c.req.header("Origin") !== c.env.APP_ORIGIN) return c.json({ error: "Origin not allowed" }, 403);
  const token = getCookie(c, accessCookie);
  if (token && opaque.test(token)) {
    const response = await loginRequest(c.env, "revoke", {
      method: "POST",
      body: new URLSearchParams({ token }),
    });
    if (!response.ok) return c.json({ error: "Sign-out failed" }, 502);
  }
  setCookie(c, accessCookie, "", { ...cookieOptions, maxAge: 0 });
  setCookie(c, transactionCookie, "", { ...cookieOptions, maxAge: 0 });
  return c.json({ success: true });
});

// account can read its own monthly summary only. Neither a file session
// cookie nor a caller-supplied user ID grants access to this endpoint.
auth.get("/usage", async (c) => {
  const token = c.req.header("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/iu)?.[1];
  const user = await identity(c.env, token, "account");
  if (!user) return c.json({ error: "Unauthorized" }, 401);
  return c.json(await getUsageSummary(c.env, user.id));
});

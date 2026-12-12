export type AuthSession = { user: { id: string; name: string } };

export const accountUrl = "https://account.thanejoss.com/login";

export function loginUrl(search = "") {
  const code = new URLSearchParams(search).get("code");
  const returnTo = code && /^\d{8}$/.test(code) ? `/?code=${code}` : "/";
  return `/api/auth/login?${new URLSearchParams({ returnTo })}`;
}

// Session endpoints always live on the site that owns the HttpOnly cookie.
// Never forward guest credentials or follow redirects from these API calls.
export async function getSession(signal: AbortSignal): Promise<AuthSession | null> {
  const response = await fetch(new URL("/api/auth/get-session", window.location.origin), {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("Session unavailable");
  const session = await response.json();
  if (session === null) return null;
  if (!session?.user?.id || typeof session.user.id !== "string" || typeof session.user.name !== "string") {
    throw new Error("Invalid session");
  }
  return { user: { id: session.user.id, name: session.user.name } };
}

export async function signOut() {
  const response = await fetch(new URL("/api/auth/sign-out", window.location.origin), {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
  });
  if (!response.ok || (await response.json())?.success !== true) {
    throw new Error("退出登录失败，请重试。");
  }
}

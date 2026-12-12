// Isolated local provider for scripts/test-worker-browser.mjs only.
const token = "T".repeat(43);
let active = false;

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.origin !== "https://login.thanejoss.com") return new Response(null, { status: 404 });
    if (url.pathname === "/oauth/token" && request.method === "POST") {
      const data = await request.formData();
      if (
        data.get("code") !== "C".repeat(43) || data.get("client_id") !== "file-transfer" ||
        data.get("redirect_uri") !== "http://localhost:8788/api/auth/callback"
      ) return new Response(null, { status: 400 });
      active = true;
      return Response.json({ token_type: "Bearer", access_token: token, expires_in: 120 });
    }
    if (url.pathname === "/oauth/userinfo" && active && request.headers.get("Authorization") === "Bearer " + token) {
      return Response.json({ sub: "test-sub", name: "测试账户", client_id: "file-transfer", scope: "profile" });
    }
    if (url.pathname === "/oauth/revoke" && (await request.formData()).get("token") === token) {
      active = false;
      return new Response(null);
    }
    return new Response(null, { status: 401 });
  },
};

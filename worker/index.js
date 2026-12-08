// step1.alexrog.com
// 1. Password gate: one shared password, remembered per device for a year with a signed cookie.
// 2. /api/state: her whole plan state (settings + what she's checked off), kept in one Durable Object
//    so it's the same on her phone, laptop and iPad.
// 3. Everything else: static files from ./public (login page until signed in).
import { DurableObject } from "cloudflare:workers";

const COOKIE = "step1_session";
const MAX_AGE = 60 * 60 * 24 * 365;
const enc = new TextEncoder();

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
// the cookie is tied to the password, so changing the secret signs every device out
async function makeToken(env) {
  const exp = Date.now() + MAX_AGE * 1000;
  return `${exp}.${await hmac(env.SITE_PASSWORD, "v1." + exp)}`;
}
async function isSignedIn(request, env) {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = m[1].split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(env.SITE_PASSWORD, "v1." + exp));
}
const cookie = (value, maxAge, secure) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const secure = url.protocol === "https:";
    if (!env.SITE_PASSWORD) return new Response("SITE_PASSWORD is not set (npx wrangler secret put SITE_PASSWORD)", { status: 500 });

    if (url.pathname === "/api/login" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const a = await hmac("cmp", String(body.password || "").trim());
      const b = await hmac("cmp", env.SITE_PASSWORD);
      if (!safeEqual(a, b)) {
        await new Promise((r) => setTimeout(r, 600)); // slow down guessing
        return json({ error: "Wrong password" }, 401);
      }
      return json({ ok: true }, 200, { "set-cookie": cookie(await makeToken(env), MAX_AGE, secure) });
    }

    const signedIn = await isSignedIn(request, env);

    if (url.pathname.startsWith("/api/")) {
      if (!signedIn) return json({ error: "Not signed in" }, 401);
      if (request.method !== "GET" && request.headers.get("x-requested-with") !== "step1") return json({ error: "Bad request" }, 400);
      return env.PLAN.get(env.PLAN.idFromName("main")).fetch(request);
    }

    if (!signedIn) {
      if (url.pathname.endsWith(".css") || url.pathname.endsWith(".svg")) return env.ASSETS.fetch(request);
      return env.ASSETS.fetch(new Request(new URL("/login", url), { headers: request.headers }));
    }
    return env.ASSETS.fetch(request);
  },
};

// One stored document plus a version number. A save names the version it started from; if another
// device saved in between, the save is refused and the app re-applies its change on top.
export class Plan extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/state") return json({ error: "Not found" }, 404);
    const cur = (await this.ctx.storage.get("doc")) || { version: 0, state: null };
    if (request.method === "GET") return json(cur);
    if (request.method === "PUT") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Bad JSON" }, 400); }
      if (!body || typeof body.state !== "object" || body.state === null) return json({ error: "Missing state" }, 400);
      if (body.version !== cur.version) return json({ error: "conflict", ...cur }, 409);
      const next = { version: cur.version + 1, state: body.state, savedAt: new Date().toISOString() };
      await this.ctx.storage.put("doc", next);
      // keep a few daily snapshots in case something ever goes wrong
      await this.ctx.storage.put("backup:" + next.savedAt.slice(0, 10), next);
      const backups = [...(await this.ctx.storage.list({ prefix: "backup:" })).keys()].sort();
      if (backups.length > 14) await this.ctx.storage.delete(backups.slice(0, backups.length - 14));
      return json({ version: next.version });
    }
    return json({ error: "Method not allowed" }, 405);
  }
}

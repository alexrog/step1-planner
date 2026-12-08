// step1.alexrog.com: a Step 1 study planner for a few friends.
// - Everyone has their own account (name + password). Creating one needs the invite code,
//   which is the SITE_PASSWORD secret, so strangers can't sign up.
// - Each account is its own Durable Object (named "user:<name>") holding the password hash,
//   sign-in sessions and that person's plan state. Nobody can read anyone else's.
// - Static files come from ./public. Signed-out visitors get the sign-in page.
import { DurableObject } from "cloudflare:workers";

const COOKIE = "step1_session";
const MAX_AGE = 60 * 60 * 24 * 365; // stay signed in for a year
const enc = new TextEncoder();

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const setCookie = (value, maxAge, secure) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function sha(s) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}
async function hashPassword(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return { salt: hex(salt), hash: hex(bits) };
}

// names are case-insensitive: "Emma" and "emma " are the same account
const cleanName = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
const validName = (n) => /^[a-z0-9][a-z0-9 ._-]{1,29}$/.test(n);

function readCookie(request) {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const v = decodeURIComponent(m[1]);
  const i = v.lastIndexOf(":");
  if (i < 1) return null;
  return { name: v.slice(0, i), token: v.slice(i + 1) };
}
const userStub = (env, name) => env.PLAN.get(env.PLAN.idFromName("user:" + name));
const toDO = (stub, path, body, token) =>
  stub.fetch("https://do" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function readBody(request) {
  try { return await request.json(); } catch { return {}; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const secure = url.protocol === "https:";
    const p = url.pathname;
    if (!env.SITE_PASSWORD) return new Response("SITE_PASSWORD (the invite code) is not set", { status: 500 });

    // every write has to come from the app itself (blocks cross-site form posts)
    if (request.method !== "GET" && p.startsWith("/api/") && request.headers.get("x-requested-with") !== "step1")
      return json({ error: "Bad request" }, 400);

    if (p === "/api/signup" && request.method === "POST") {
      const body = await readBody(request);
      const invite = await sha(String(body.invite || "").trim());
      if (!safeEqual(invite, await sha(env.SITE_PASSWORD))) {
        await sleep(600);
        return json({ error: "That invite code isn't right." }, 401);
      }
      const name = cleanName(body.name);
      if (!validName(name)) return json({ error: "Pick a name with 2–30 letters or numbers." }, 400);
      if (String(body.password || "").length < 4) return json({ error: "Use a password with at least 4 characters." }, 400);
      const r = await toDO(userStub(env, name), "/signup", { name, password: String(body.password) });
      const out = await r.json();
      if (!r.ok) return json(out, r.status);
      return json({ ok: true, name }, 200, { "set-cookie": setCookie(encodeURIComponent(`${name}:${out.token}`), MAX_AGE, secure) });
    }

    if (p === "/api/login" && request.method === "POST") {
      const body = await readBody(request);
      const name = cleanName(body.name);
      const fail = async () => (await sleep(600), json({ error: "That name and password don't match." }, 401));
      if (!validName(name)) return fail();
      const r = await toDO(userStub(env, name), "/login", { password: String(body.password || "") });
      if (!r.ok) return fail();
      const out = await r.json();
      return json({ ok: true, name }, 200, { "set-cookie": setCookie(encodeURIComponent(`${name}:${out.token}`), MAX_AGE, secure) });
    }

    const session = readCookie(request);

    if (p === "/api/logout" && request.method === "POST") {
      if (session && validName(session.name)) await toDO(userStub(env, session.name), "/logout", {}, session.token);
      return json({ ok: true }, 200, { "set-cookie": setCookie("", 0, secure) });
    }

    if (p === "/api/state") {
      if (!session || !validName(session.name)) return json({ error: "Not signed in" }, 401);
      const stub = userStub(env, session.name);
      if (request.method === "GET") return toDO(stub, "/state", undefined, session.token);
      if (request.method === "PUT") return toDO(stub, "/state", await readBody(request), session.token);
      return json({ error: "Method not allowed" }, 405);
    }
    if (p.startsWith("/api/")) return json({ error: "Not found" }, 404);

    // pages: a cookie is enough to load the app shell, which has nothing private in it;
    // the app's first /api/state call checks the session for real and bounces to /login if it's bad
    if (!session && !/\.(css|svg|js)$/.test(p)) return env.ASSETS.fetch(new Request(new URL("/login", url), { headers: request.headers }));
    return env.ASSETS.fetch(request);
  },
};

// One per person. Holds: "auth" (name + password hash), "sessions" (token hash → expiry) and "doc" (plan state).
export class Plan extends DurableObject {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = request.method === "POST" ? await readBody(request) : null;
    const auth = await this.ctx.storage.get("auth");

    if (path === "/signup") {
      if (auth) return json({ error: "That name is taken. Try another, or sign in." }, 409);
      const { salt, hash } = await hashPassword(body.password);
      await this.ctx.storage.put("auth", { name: body.name, salt, hash, created: new Date().toISOString() });
      return json({ token: await this.newSession() });
    }
    if (path === "/login") {
      if (!auth) return json({ error: "no account" }, 401);
      const { hash } = await hashPassword(body.password, auth.salt);
      if (!safeEqual(hash, auth.hash)) return json({ error: "wrong password" }, 401);
      return json({ token: await this.newSession() });
    }

    // everything below needs a valid session
    const token = request.headers.get("x-token") || "";
    const sessions = (await this.ctx.storage.get("sessions")) || {};
    const key = await sha(token);
    if (!auth || !token || !sessions[key] || sessions[key] < Date.now()) return json({ error: "Not signed in" }, 401);

    if (path === "/logout") {
      delete sessions[key];
      await this.ctx.storage.put("sessions", sessions);
      return json({ ok: true });
    }
    if (path === "/state") {
      const cur = (await this.ctx.storage.get("doc")) || { version: 0, state: null };
      if (request.method === "GET") return json({ ...cur, name: auth.name });
      // a save names the version it started from; if another device saved in between it's refused
      // and the app replays its change on top
      if (!body || typeof body.state !== "object" || body.state === null) return json({ error: "Missing state" }, 400);
      if (body.version !== cur.version) return json({ error: "conflict", ...cur, name: auth.name }, 409);
      const next = { version: cur.version + 1, state: body.state, savedAt: new Date().toISOString() };
      await this.ctx.storage.put("doc", next);
      // keep two weeks of daily snapshots in case anything ever goes wrong
      await this.ctx.storage.put("backup:" + next.savedAt.slice(0, 10), next);
      const backups = [...(await this.ctx.storage.list({ prefix: "backup:" })).keys()].sort();
      if (backups.length > 14) await this.ctx.storage.delete(backups.slice(0, backups.length - 14));
      return json({ version: next.version });
    }
    return json({ error: "Not found" }, 404);
  }

  async newSession() {
    const token = hex(crypto.getRandomValues(new Uint8Array(24)));
    const sessions = (await this.ctx.storage.get("sessions")) || {};
    const now = Date.now();
    for (const k in sessions) if (sessions[k] < now) delete sessions[k];
    // one per device; keep the 20 newest
    const keys = Object.keys(sessions).sort((a, b) => sessions[a] - sessions[b]);
    while (keys.length >= 20) delete sessions[keys.shift()];
    sessions[await sha(token)] = now + MAX_AGE * 1000;
    await this.ctx.storage.put("sessions", sessions);
    return token;
  }
}

/* Ask SCAN proxy: Cloudflare Worker that holds the Claude API key for the
   public dashboard chat (assets/chat/chat.js).

   The browser sends only { messages }. The Worker loads the public supplier
   data, then builds the request with the same scan_core.js the page uses, so
   model, system prompt, tools and limits are fixed here and cannot be changed
   by a visitor. Tools still run in the browser; the Worker only relays.

   Secrets and vars (see wrangler.toml and README.md):
     ANTHROPIC_API_KEY  secret, set with `wrangler secret put ANTHROPIC_API_KEY`
     ALLOWED_ORIGINS    comma separated origins allowed to call this Worker
     DATA_URL           public data/suppliers.json URL
     RATE_LIMITER       optional Cloudflare rate limiting binding */
import "../assets/chat/scan_core.js";

const Core = globalThis.SCANCore;
const MAX_BODY = 400_000; // bytes from the browser
const MAX_MESSAGES = 80;
let dataAt = 0, dataPromise = null;

function loadData(env) {
  if (!dataPromise || Date.now() - dataAt > 10 * 60 * 1000) {
    dataAt = Date.now();
    dataPromise = fetch(env.DATA_URL, { cf: { cacheTtl: 600 } })
      .then((r) => { if (!r.ok) throw new Error("data HTTP " + r.status); return r.json(); })
      .then((d) => Core.init(d))
      .catch((e) => { dataPromise = null; throw e; });
  }
  return dataPromise;
}

function cors(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = origin && allowed.includes(origin);
  return {
    ok,
    headers: ok ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "86400",
      vary: "origin",
    } : { vary: "origin" },
  };
}

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function validMessages(m) {
  if (!Array.isArray(m) || !m.length || m.length > MAX_MESSAGES) return false;
  if (m[0].role !== "user") return false;
  return m.every((x) => x && (x.role === "user" || x.role === "assistant") && (typeof x.content === "string" || Array.isArray(x.content)));
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("origin");
    const c = cors(origin, env);
    if (request.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (request.method !== "POST") return json({ error: "POST only" }, 405, c.headers);
    if (!c.ok) return json({ error: "Origin not allowed" }, 403, c.headers);

    if (env.RATE_LIMITER) {
      const ip = request.headers.get("cf-connecting-ip") || "unknown";
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json({ error: "Too many requests" }, 429, c.headers);
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: "Conversation too long. Start a new chat." }, 413, c.headers);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "Bad JSON" }, 400, c.headers); }
    if (!validMessages(body.messages)) return json({ error: "Bad messages" }, 400, c.headers);

    try { await loadData(env); } catch (e) { return json({ error: "Supplier data unavailable" }, 502, c.headers); }

    const upstream = await fetch(Core.API.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": Core.API.version,
        "anthropic-beta": Core.API.beta,
      },
      body: JSON.stringify(Core.buildRequest(body.messages, { model: env.MODEL || undefined })),
    });
    const text = await upstream.text();
    if (!upstream.ok) {
      // Do not pass upstream details (they can name the account); log them for the owner.
      console.log("anthropic error", upstream.status, text.slice(0, 500));
      return json({ error: upstream.status === 429 ? "Too many requests" : "Claude is unavailable right now" }, upstream.status === 429 ? 429 : 502, c.headers);
    }
    return new Response(text, { status: 200, headers: { "content-type": "application/json", ...c.headers } });
  },
};

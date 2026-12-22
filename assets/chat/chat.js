/* Ask SCAN chat widget for the dashboard.
   Needs assets/chat/scan_core.js loaded first. Configure with
     window.SCAN_CHAT = { endpoint: "https://<worker>.workers.dev/chat" }
   before this script. Two ways to reach Claude:
     1. endpoint set: the Cloudflare Worker in worker/ holds the API key and
        adds the system prompt and tools. This is the public setup.
     2. no endpoint: "backend not connected". A tester can paste their own
        Claude API key; it stays in this browser tab (sessionStorage) and goes
        only to api.anthropic.com.
   Tools always run here in the page, on the public data, so numbers are exact. */
(function () {
  "use strict";
  const CFG = Object.assign({ endpoint: "", dataUrl: "data/suppliers.json", maxQuestions: 12 }, window.SCAN_CHAT || {});
  const Core = window.SCANCore;
  if (!Core) return;
  const KEY_STORE = "scan-chat-key";
  const EXAMPLES = [
    "How many suppliers are in each tier, and how many are in Western New York?",
    "Which Tier 2 suppliers are within 100 miles of Micron, nearest first?",
    "List vacuum, gas and chemical delivery suppliers with miles to both fabs.",
    "Which fab capabilities have fewer than 3 Western New York suppliers?",
    "Compare the Buffalo and Rochester metros by tier.",
    "Tell me about Edwards Vacuum and its scorecard.",
  ];

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const getKey = () => { try { return sessionStorage.getItem(KEY_STORE) || ""; } catch (e) { return ""; } };
  const setKey = (k) => { try { k ? sessionStorage.setItem(KEY_STORE, k) : sessionStorage.removeItem(KEY_STORE); } catch (e) {} };
  const mode = () => (CFG.endpoint ? "endpoint" : getKey() ? "key" : "none");

  /* ---------- styles (use the dashboard's theme variables) ---------- */
  const css = `
.sc-fab{position:fixed;right:18px;bottom:18px;z-index:70;display:inline-flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 18px;min-height:48px;
  font:600 15px var(--body,sans-serif);color:#fff;background:var(--t1,#0b3d91);box-shadow:0 14px 30px -12px rgba(10,40,100,.6);cursor:pointer}
.sc-fab:focus-visible,.sc button:focus-visible,.sc textarea:focus-visible,.sc input:focus-visible{outline:3px solid var(--accent2,#19a7ce);outline-offset:2px}
.sc-fab svg{width:20px;height:20px}
.sc{position:fixed;right:18px;bottom:18px;z-index:71;width:min(440px,calc(100vw - 24px));height:min(680px,calc(100vh - 36px));display:flex;flex-direction:column;
  background:var(--panel,#fff);color:var(--ink,#0b1e3a);border:1px solid var(--line,#d8e4f2);border-radius:16px;box-shadow:0 30px 60px -20px rgba(10,40,100,.5);overflow:hidden;font:14.5px/1.5 var(--body,sans-serif)}
.sc[hidden],.sc-fab[hidden]{display:none}
.sc-h{display:flex;align-items:start;justify-content:space-between;gap:10px;padding:14px 16px;color:#fff;background:linear-gradient(120deg,var(--hero1,#0b3d91),var(--hero2,#1f6feb) 60%,var(--hero3,#19a7ce))}
.sc-h b{display:block;font:700 18px/1.2 var(--display,sans-serif)}
.sc-h small{opacity:.85}
.sc-h button{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35);color:#fff;border-radius:10px;min-width:40px;min-height:40px;cursor:pointer;font-size:18px}
.sc-log{flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:14px}
.sc-me{align-self:flex-end;max-width:88%;background:var(--t1,#0b3d91);color:#fff;padding:8px 12px;border-radius:14px 14px 2px 14px}
.sc-bot{border-left:3px solid var(--accent,#1f6feb);padding-left:12px}
.sc-bot p{margin:0 0 6px}.sc-bot ul{margin:0 0 6px;padding-left:18px}.sc-bot li{margin:2px 0}
.sc-bot table{border-collapse:collapse;font-size:13px;margin:4px 0 8px;width:100%}
.sc-bot th,.sc-bot td{border-bottom:1px solid var(--line,#d8e4f2);padding:4px 6px;text-align:left;vertical-align:top}
.sc-bot th{background:var(--soft,#edf3fb);font-weight:600}
.sc-tw{overflow-x:auto}
.sc-tag{display:inline-block;font-size:11.5px;font-weight:600;padding:0 7px;border-radius:9px;margin-right:4px;border:1px solid currentColor}
.sc-f{color:var(--t4,#0f8a6a)}.sc-n{color:#b45309}
.sc-trace{font-size:12px;color:var(--muted,#566c8a);margin-top:4px}
.sc-think{color:var(--muted,#566c8a);font-style:italic}
.sc-err{color:var(--i90,#d62828)}
.sc-ex{display:grid;gap:6px}
.sc-ex button{text-align:left;background:var(--soft,#edf3fb);color:var(--ink,#0b1e3a);border:1px solid var(--line,#d8e4f2);border-radius:10px;padding:8px 10px;min-height:40px;font:inherit;cursor:pointer}
.sc-ex button:hover{border-color:var(--accent,#1f6feb)}
.sc-note{font-size:12.5px;color:var(--muted,#566c8a)}
.sc-cfg{border:1px solid var(--line,#d8e4f2);border-radius:12px;padding:10px 12px;background:var(--soft,#edf3fb)}
.sc-cfg b{display:block;margin-bottom:4px}
.sc-cfg form{display:flex;gap:6px;margin-top:8px}
.sc-cfg input{flex:1;font:16px var(--body,sans-serif);padding:8px 10px;border:1px solid var(--line,#d8e4f2);border-radius:8px;background:var(--panel,#fff);color:var(--ink,#0b1e3a)}
.sc-in{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--line,#d8e4f2)}
.sc-in textarea{flex:1;font:16px/1.35 var(--body,sans-serif);padding:9px 10px;border:1px solid var(--line,#d8e4f2);border-radius:10px;background:var(--panel,#fff);color:var(--ink,#0b1e3a);resize:none;height:48px}
.sc-btn{border:0;border-radius:10px;min-height:44px;padding:0 14px;font:600 14px var(--body,sans-serif);background:var(--accent,#1f6feb);color:#fff;cursor:pointer}
.sc-btn:disabled{opacity:.5;cursor:default}
.sc-link{background:none;border:0;padding:0;color:var(--accent,#1f6feb);font:inherit;text-decoration:underline;cursor:pointer}
@media (max-width:560px){.sc{right:0;bottom:0;width:100vw;height:100dvh;border-radius:0}}
@media print{.sc,.sc-fab{display:none}}`;
  const st = document.createElement("style");
  st.textContent = css;
  document.head.appendChild(st);

  /* ---------- DOM ---------- */
  const fab = document.createElement("button");
  fab.className = "sc-fab";
  fab.type = "button";
  fab.setAttribute("aria-haspopup", "dialog");
  fab.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" stroke-linejoin="round"/></svg>Ask SCAN';
  const box = document.createElement("section");
  box.className = "sc";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Ask SCAN chat");
  box.innerHTML = `
    <div class="sc-h"><div><b>Ask SCAN</b><small>Analytics questions on the public supplier directory</small></div>
      <div style="display:flex;gap:6px"><button type="button" class="sc-new" title="New chat" aria-label="New chat">↺</button><button type="button" class="sc-x" title="Close" aria-label="Close chat">×</button></div></div>
    <div class="sc-log" aria-live="polite"></div>
    <form class="sc-in"><textarea aria-label="Your question" placeholder="Ask about tiers, capabilities, regions or distance to the fabs"></textarea><button class="sc-btn" type="submit">Ask</button></form>`;
  document.body.append(fab, box);
  const log = box.querySelector(".sc-log"), ta = box.querySelector("textarea"), sendBtn = box.querySelector(".sc-btn");

  let ready = null, convo = [], asked = 0, busy = false;

  function load() {
    if (!ready) ready = fetch(CFG.dataUrl, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then((d) => Core.init(d));
    return ready;
  }

  /* ---------- small, safe Markdown ---------- */
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|\s|\()(Fact|Inference):/g, (m, p, w) => `${p}<span class="sc-tag ${w === "Fact" ? "sc-f" : "sc-n"}">${w}</span>`);
  function md(t) {
    const L = String(t).replace(/\r/g, "").split("\n"), out = [];
    let i = 0;
    const row = /^\s*\|.*\|\s*$/, item = /^\s*([-*]|\d+\.)\s+/;
    while (i < L.length) {
      const l = L[i];
      if (row.test(l) && i + 1 < L.length && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1])) {
        const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const h = cells(l), rows = [];
        i += 2;
        while (i < L.length && row.test(L[i])) rows.push(cells(L[i++]));
        out.push(`<div class="sc-tw"><table><thead><tr>${h.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
        continue;
      }
      if (item.test(l)) {
        const items = [];
        while (i < L.length && item.test(L[i])) items.push(L[i++].replace(item, ""));
        out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
        continue;
      }
      if (l.trim()) out.push(`<p>${inline(l.replace(/^#+\s*/, ""))}</p>`);
      i++;
    }
    return out.join("");
  }

  function add(cls, html) {
    const d = document.createElement("div");
    d.className = cls;
    d.innerHTML = html;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  function intro() {
    log.innerHTML = "";
    const m = mode();
    if (m === "none") {
      add("sc-cfg", `<b>Backend not connected</b>
        <span class="sc-note">The public chat backend (a Cloudflare Worker that holds the API key) is not set up yet. To test now, paste your own Claude API key. It stays in this browser tab only, is sent only to api.anthropic.com, and is forgotten when you close the tab. Use a key with a low spend limit.</span>
        <form class="sc-key"><input type="password" autocomplete="off" placeholder="sk-ant-..." aria-label="Claude API key"><button class="sc-btn" type="submit">Use key</button></form>`);
    } else if (m === "key") {
      add("sc-note", `Test mode: using your own API key in this tab. <button type="button" class="sc-link sc-forget">Forget key</button>`);
    }
    add("sc-note", "Answers mark each claim as <b>Fact</b> (from the data) or <b>Inference</b> (judgement). Only public fields are used: no contacts, emails, street addresses, revenue, NAICS or certifications.");
    const ex = add("sc-ex", EXAMPLES.map((e, i) => `<button type="button" data-i="${i}">${esc(e)}</button>`).join(""));
    log.scrollTop = 0;
    ex.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { ta.value = EXAMPLES[+b.dataset.i]; ask(); } });
  }

  log.addEventListener("submit", (e) => {
    if (!e.target.classList.contains("sc-key")) return;
    e.preventDefault();
    const v = e.target.querySelector("input").value.trim();
    if (!/^sk-ant-/.test(v)) { e.target.querySelector("input").setCustomValidity("Keys start with sk-ant-"); e.target.querySelector("input").reportValidity(); return; }
    setKey(v);
    newChat();
  });
  log.addEventListener("click", (e) => { if (e.target.classList.contains("sc-forget")) { setKey(""); newChat(); } });

  function newChat() { convo = []; asked = 0; intro(); ta.focus(); }

  /* ---------- one call to Claude, through the Worker or direct ---------- */
  async function callClaude(messages) {
    let res;
    if (mode() === "endpoint") {
      res = await fetch(CFG.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }) });
    } else {
      res = await fetch(Core.API.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": getKey(),
          "anthropic-version": Core.API.version,
          "anthropic-beta": Core.API.beta,
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify(Core.buildRequest(messages)),
      });
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (j.error && (j.error.message || j.error)) || "HTTP " + res.status;
      const err = new Error(res.status === 401 ? "The API key was not accepted." : res.status === 429 ? "Too many questions right now. Wait a minute and try again." : String(msg));
      err.status = res.status;
      throw err;
    }
    return j;
  }

  async function ask() {
    const text = ta.value.trim();
    if (!text || busy) return;
    if (mode() === "none") { add("sc-err", "Connect a backend or paste a test key first."); return; }
    if (asked >= CFG.maxQuestions) { add("sc-note", `This chat has reached ${CFG.maxQuestions} questions. Start a new chat with ↺ to keep going.`); return; }
    busy = true; sendBtn.disabled = true; ta.value = "";
    add("sc-me", esc(text));
    const out = add("sc-bot", '<p class="sc-think">Thinking…</p>');
    const used = [];
    const start = convo.length;
    try {
      await load();
      convo.push({ role: "user", content: text });
      let final = "";
      for (let round = 0; round < 8; round++) {
        const r = await callClaude(convo);
        convo.push({ role: "assistant", content: r.content });
        const said = r.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
        if (r.stop_reason === "refusal") { final = said || "This question can't be answered here."; break; }
        if (r.stop_reason !== "tool_use") { final = said; break; }
        const results = r.content.filter((b) => b.type === "tool_use").map((b) => {
          out.innerHTML = `<p class="sc-think">Running ${esc(b.name.replace(/_/g, " "))}…</p>`;
          try {
            const v = Core.runTool(b.name, b.input);
            used.push(b.name + (v && v.count != null ? ` (${v.count})` : v && v.companies_matched != null ? ` (${v.companies_matched} companies)` : ""));
            return { type: "tool_result", tool_use_id: b.id, content: JSON.stringify(v) };
          } catch (e) {
            return { type: "tool_result", tool_use_id: b.id, content: String(e.message || e), is_error: true };
          }
        });
        convo.push({ role: "user", content: results });
        if (round === 7) { final = said || "I ran out of steps on this one. Try a narrower question."; convo.length = start; }
      }
      asked++;
      out.innerHTML = md(final || "No answer came back.") + `<div class="sc-trace">${used.length ? "Queries run: " + esc(used.join(", ")) : "No query run for this answer."}</div>`;
    } catch (e) {
      convo.length = start; // drop the failed turn so the next question starts clean
      out.innerHTML = `<p class="sc-err">${esc(e.message || e)}</p>`;
      if (e.status === 401 && mode() === "key") { setKey(""); add("sc-note", "Key removed. Paste a valid key to try again."); intro(); }
    }
    log.scrollTop = log.scrollHeight;
    busy = false; sendBtn.disabled = false; ta.focus();
  }

  box.querySelector("form.sc-in").addEventListener("submit", (e) => { e.preventDefault(); ask(); });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
  box.querySelector(".sc-new").addEventListener("click", newChat);
  const open = () => { box.hidden = false; fab.hidden = true; if (!log.childElementCount) intro(); load().catch(() => {}); ta.focus(); };
  const close = () => { box.hidden = true; fab.hidden = false; fab.focus(); };
  fab.addEventListener("click", open);
  box.querySelector(".sc-x").addEventListener("click", close);
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  if (/[?&#]chat\b/.test(location.search + location.hash)) open();
})();

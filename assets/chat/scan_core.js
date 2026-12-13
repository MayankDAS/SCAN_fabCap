/* Ask SCAN: data layer, system prompt, tools and request builder for the
   dashboard chat. No UI and no browser APIs here, so the same file runs in the
   page (assets/chat/chat.js) and in the Cloudflare Worker proxy
   (worker/scan-chat-worker.js). init() applies the privacy gate first, so only
   public fields are ever placed in the prompt. */
(function (root) {
  "use strict";

  const FABS = {
    micron: { name: "Micron megafab (Clay, NY)", lat: 43.197, lon: -76.176 },
    gf: { name: "GlobalFoundries Fab 8 (Malta, NY)", lat: 42.971, lon: -73.76 },
  };
  const METROS = [
    { name: "Buffalo", lat: 42.886, lon: -78.878 },
    { name: "Rochester", lat: 43.157, lon: -77.615 },
    { name: "Syracuse", lat: 43.049, lon: -76.147 },
  ];
  // NY SMART I-Corridor Tech Hub ring, same polygon as the dashboard (lon, lat)
  const CORRIDOR = [[-79.15,43.12],[-78.6,43.42],[-77.6,43.40],[-76.6,43.42],[-75.85,43.30],[-75.80,42.95],[-76.25,42.30],[-76.75,42.35],[-77.3,42.70],[-78.2,42.72],[-78.95,42.62]];
  const SCORE_RANGE = 200, METRO_MI = 25, KW_FULL = 6, WNY_LON = -77.0;

  let ROWS = [], META = {};

  function miles(a, b) {
    const R = 3958.8, t = Math.PI / 180, dl = (b.lat - a.lat) * t, dn = (b.lon - a.lon) * t;
    const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dn / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function pip(r, x, y) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  const r1 = (x) => Math.round(x * 10) / 10;
  const low = (s) => String(s == null ? "" : s).toLowerCase();

  // Same rules as the dashboard scorecard (PR 22)
  function score(d) {
    if (d.tier === 5) return null;
    const sited = d.lat != null && d.lon != null;
    const near = Math.min(d.mi_micron ?? Infinity, d.mi_gf ?? Infinity);
    const metro = sited ? METROS.map((m) => ({ m, mi: miles(m, d) })).sort((a, b) => a.mi - b.mi)[0] : null;
    let loc;
    if (metro && metro.mi <= METRO_MI) loc = 4;
    else if (sited && (d.in_corridor || (d.state === "NY" && d.lon < WNY_LON))) loc = 2.5;
    else loc = 1 + (isFinite(near) ? 1.5 * Math.max(0, 1 - near / SCORE_RANGE) : 0);
    const kw = new Set([...d.primary, ...d.secondary].map((x) => low(x).trim()).filter(Boolean)).size;
    const total = Math.min(5, Math.max(1, Math.round((loc + (d.statement ? 0.5 : 0) + Math.min(1, kw / KW_FULL)) * 2) / 2));
    return { total, location: r1(loc), statement: d.statement ? 0.5 : 0, keywords: kw };
  }

  /* Privacy gate. Accepts data/suppliers.json as the dashboard ships it and
     keeps only public fields. Contact name, contact email, street address and
     the capability statement link never reach the model. */
  function publicView(raw) {
    if (!raw.meta) return raw; // already the public shape
    const caps = raw.meta.capability_names || {};
    return {
      data_version: raw.meta.data_version,
      generated_utc: raw.meta.generated_utc,
      suppliers: raw.suppliers.map((s) => ({
        id: s.id, name: s.supplier_name, tier: s.tier, tier_label: s.tier_label,
        city: s.city ?? null, county: s.county ?? null, state: s.state ?? null, zip: s.zip_code ?? null,
        type: s.supplier_type_list || [], sector: s.industry_sector ?? null,
        primary: s.primary_capability_list || [], secondary: s.secondary_capability_list || [],
        fab_caps: (s.capability_keys || []).map((k) => caps[k] || k),
        website: s.website ?? null, statement: !!s.capability_statement_url,
        lat: s.latitude ?? null, lon: s.longitude ?? null,
      })),
    };
  }

  function init(input) {
    const data = publicView(input);
    META = { data_version: data.data_version, generated_utc: data.generated_utc, row_count: data.suppliers.length };
    ROWS = data.suppliers.map((s) => {
      const d = Object.assign({}, s);
      const sited = d.lat != null && d.lon != null;
      d.mi_micron = sited ? r1(miles(FABS.micron, d)) : null;
      d.mi_gf = sited ? r1(miles(FABS.gf, d)) : null;
      d.in_corridor = sited && pip(CORRIDOR, d.lon, d.lat);
      const metro = sited ? METROS.map((m) => ({ m, mi: miles(m, d) })).sort((a, b) => a.mi - b.mi)[0] : null;
      d.region = !sited ? "Location not recorded"
        : metro.mi <= METRO_MI ? metro.m.name + " metro"
        : d.in_corridor || (d.state === "NY" && d.lon < WNY_LON) ? "Western New York, outside metros"
        : d.state === "NY" ? "New York, east of WNY" : "Outside New York";
      d.wny = d.region.endsWith("metro") || d.region.startsWith("Western New York");
      const sc = score(d);
      d.stars = sc ? sc.total : null;
      return d;
    });
    return META;
  }

  // ---------- deterministic filters ----------
  const TIER_ALIASES = { unclassified: 0, "tier 1": 1, "tier 2": 2, "tier 3": 3, support: 4, "support organization": 4, fab: 5 };
  function tierNum(t) {
    if (typeof t === "number") return t;
    const s = low(t).trim();
    if (s in TIER_ALIASES) return TIER_ALIASES[s];
    const m = s.match(/\d/);
    return m ? +m[0] : null;
  }
  const textOf = (d) => low([d.name, d.sector, ...d.type, ...d.primary, ...d.secondary, ...d.fab_caps].join(" | "));
  const anyHas = (list, q) => list.some((x) => low(x).includes(low(q)));

  function applyFilters(f = {}) {
    let out = ROWS;
    if (f.tiers && f.tiers.length) { const ts = f.tiers.map(tierNum); out = out.filter((d) => ts.includes(d.tier)); }
    if (f.exclude_fabs) out = out.filter((d) => d.tier !== 5);
    if (f.states && f.states.length) { const ss = f.states.map((s) => low(s)); out = out.filter((d) => ss.includes(low(d.state))); }
    if (f.cities && f.cities.length) out = out.filter((d) => f.cities.some((c) => low(d.city) === low(c)));
    if (f.counties && f.counties.length) out = out.filter((d) => f.counties.some((c) => low(d.county) === low(c)));
    if (f.region) out = out.filter((d) => low(d.region).includes(low(f.region)));
    if (f.wny_only) out = out.filter((d) => d.wny);
    if (f.in_corridor != null) out = out.filter((d) => d.in_corridor === !!f.in_corridor);
    if (f.sector) out = out.filter((d) => low(d.sector).includes(low(f.sector)));
    if (f.supplier_type) out = out.filter((d) => anyHas(d.type, f.supplier_type));
    if (f.fab_capability) out = out.filter((d) => anyHas(d.fab_caps, f.fab_capability));
    if (f.keywords && f.keywords.length) {
      const mode = f.keywords_mode === "all" ? "every" : "some";
      out = out.filter((d) => { const t = textOf(d); return f.keywords[mode]((k) => t.includes(low(k))); });
    }
    if (f.max_miles_micron != null) out = out.filter((d) => d.mi_micron != null && d.mi_micron <= f.max_miles_micron);
    if (f.max_miles_gf != null) out = out.filter((d) => d.mi_gf != null && d.mi_gf <= f.max_miles_gf);
    if (f.near && f.near.lat != null) out = out.filter((d) => d.lat != null && miles(f.near, d) <= (f.near.miles ?? 25));
    if (f.has_statement != null) out = out.filter((d) => d.statement === !!f.has_statement);
    if (f.min_stars != null) out = out.filter((d) => d.stars != null && d.stars >= f.min_stars);
    return out;
  }

  const brief = (d) => ({
    name: d.name, tier: d.tier_label, city: d.city, state: d.state, region: d.region, sector: d.sector,
    fab_capabilities: d.fab_caps, primary: d.primary, mi_micron: d.mi_micron, mi_gf: d.mi_gf, stars: d.stars,
  });
  const full = (d) => {
    const x = Object.assign({}, d);
    delete x.lat; delete x.lon;
    x.scorecard = score(d);
    return x;
  };

  function sortRows(rows, by, dir) {
    const k = { miles_micron: "mi_micron", miles_gf: "mi_gf", stars: "stars", tier: "tier", name: "name" }[by] || "name";
    const s = rows.slice().sort((a, b) => {
      const av = a[k], bv = b[k];
      if (av == null) return 1; if (bv == null) return -1;
      return typeof av === "string" ? av.localeCompare(bv) : av - bv;
    });
    return dir === "desc" ? s.reverse() : s;
  }

  function groupKey(d, by) {
    switch (by) {
      case "tier": return [d.tier_label];
      case "state": return [d.state || "Not recorded"];
      case "city": return [d.city || "Not recorded"];
      case "county": return [d.county || "Not recorded"];
      case "region": return [d.region];
      case "sector": return [d.sector || "Not recorded"];
      case "supplier_type": return d.type.length ? d.type : ["Not recorded"];
      case "fab_capability": return d.fab_caps.length ? d.fab_caps : ["Not mapped to a fab capability"];
      case "stars": return [d.stars == null ? "Not scored (fab)" : String(d.stars)];
      case "statement": return [d.statement ? "Statement on file" : "No statement"];
      default: return ["All"];
    }
  }

  // ---------- tools (Claude tool definitions with local execute) ----------
  const FILTER_SCHEMA = {
    type: "object",
    description: "All filters are optional and combine with AND.",
    properties: {
      tiers: { type: "array", items: { type: "string" }, description: 'Tier names or numbers: "Tier 1", "Tier 2", "Tier 3", "Support Organization", "Unclassified", "Fab"' },
      exclude_fabs: { type: "boolean" },
      states: { type: "array", items: { type: "string" }, description: "Two letter state codes" },
      cities: { type: "array", items: { type: "string" } },
      counties: { type: "array", items: { type: "string" } },
      region: { type: "string", description: 'Substring of region: "Buffalo metro", "Rochester metro", "Syracuse metro", "Western New York", "east of WNY", "Outside New York"' },
      wny_only: { type: "boolean", description: "Buffalo, Rochester or Syracuse metro, the I-Corridor, or NY west of 77.0 W" },
      in_corridor: { type: "boolean", description: "Inside the NY SMART I-Corridor Tech Hub polygon" },
      sector: { type: "string", description: "Substring of industry sector" },
      supplier_type: { type: "string", description: "Substring, e.g. Manufacturer, Distributor, Service Provider" },
      fab_capability: { type: "string", description: "Substring of a mapped fab capability, e.g. Vacuum, CNC, Optics, Gas" },
      keywords: { type: "array", items: { type: "string" }, description: "Free text matched against name, sector, type, primary, secondary and fab capabilities" },
      keywords_mode: { type: "string", enum: ["any", "all"] },
      max_miles_micron: { type: "number" },
      max_miles_gf: { type: "number" },
      near: { type: "object", properties: { lat: { type: "number" }, lon: { type: "number" }, miles: { type: "number" } } },
      has_statement: { type: "boolean" },
      min_stars: { type: "number" },
    },
  };

  const tools = [
    {
      name: "query_suppliers",
      description: "Filter, sort and list suppliers. Returns the exact count of matches and up to limit rows. Use for any list, count or ranking question.",
      inputSchema: {
        type: "object",
        properties: {
          filters: FILTER_SCHEMA,
          sort_by: { type: "string", enum: ["name", "miles_micron", "miles_gf", "stars", "tier"] },
          sort_dir: { type: "string", enum: ["asc", "desc"] },
          limit: { type: "number", description: "Rows to return, default 25, max 152" },
        },
      },
      execute(input = {}) {
        const rows = sortRows(applyFilters(input.filters), input.sort_by, input.sort_dir);
        const lim = Math.min(152, Math.max(1, input.limit || 25));
        return { count: rows.length, returned: Math.min(lim, rows.length), rows: rows.slice(0, lim).map(brief) };
      },
    },
    {
      name: "count_by",
      description: "Exact counts grouped by one field, after optional filters. A company with several types or fab capabilities counts once in each.",
      inputSchema: {
        type: "object",
        properties: {
          group_by: { type: "string", enum: ["tier", "state", "city", "county", "region", "sector", "supplier_type", "fab_capability", "stars", "statement"] },
          filters: FILTER_SCHEMA,
        },
        required: ["group_by"],
      },
      execute(input) {
        const rows = applyFilters(input.filters), m = new Map();
        rows.forEach((d) => groupKey(d, input.group_by).forEach((k) => m.set(k, (m.get(k) || 0) + 1)));
        return { companies_matched: rows.length, groups: [...m].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })) };
      },
    },
    {
      name: "get_supplier",
      description: "Full public record and scorecard for companies whose name contains the text.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      execute(input) {
        const hits = ROWS.filter((d) => low(d.name).includes(low(input.name)));
        return { count: hits.length, rows: hits.slice(0, 5).map(full) };
      },
    },
    {
      name: "distance",
      description: 'Straight line miles between two places. Each place is a company name, "Micron", "GlobalFoundries", "Buffalo", "Rochester" or "Syracuse".',
      inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
      execute(input) {
        const place = (q) => {
          const s = low(q);
          if (s.includes("micron")) return FABS.micron;
          if (s.includes("globalfoundries") || s === "gf") return FABS.gf;
          const m = METROS.find((x) => low(x.name) === s);
          if (m) return m;
          const d = ROWS.find((x) => low(x.name) === s) || ROWS.find((x) => low(x.name).includes(s));
          if (!d) throw new Error("No place or company matches " + q);
          if (d.lat == null) throw new Error(d.name + " has no location recorded");
          return d;
        };
        const a = place(input.from), b = place(input.to);
        return { from: a.name, to: b.name, miles: r1(miles(a, b)) };
      },
    },
  ];

  // ---------- context ----------
  function datasetText() {
    const head = "name | tier | city, state | region | sector | type | fab capabilities | primary; secondary capabilities | mi to Micron | mi to GF | corridor | stars | statement";
    const lines = ROWS.map((d) => [
      d.name, d.tier_label, [d.city, d.state].filter(Boolean).join(", "), d.region, d.sector || "",
      d.type.join("/"), d.fab_caps.join("/"), [...d.primary, ...d.secondary].join("; "),
      d.mi_micron ?? "", d.mi_gf ?? "", d.in_corridor ? "yes" : "no", d.stars ?? "fab", d.statement ? "yes" : "no",
    ].join(" | "));
    return head + "\n" + lines.join("\n");
  }

  function systemPrompt() {
    return `You are the SCAN analyst, the chat assistant on the SCAN dashboard (Supply Chain Activation Network) run by the University at Buffalo Center for Supply Chain Analytics for the NY SMART I-Corridor Tech Hub. You answer analytics questions about the ${META.row_count} companies in the SCAN supplier directory (data version ${META.data_version}).

Rules:
1. Every number you state (counts, distances, shares, rankings) must come from a tool result in this conversation. Call query_suppliers, count_by, get_supplier or distance first, then answer. The table below is for orientation and spotting names; do not count rows from it by eye.
2. Label each claim. Start a sentence or bullet with "Fact:" when it is read directly from the data or a tool result, and "Inference:" when it is your judgement, a pattern, a gap or a recommendation. Keep inferences modest.
3. Never use the hyphen character in your own prose. Write "Tier 2 suppliers", "well known", "end to end", "in house". Company names and URLs keep their own spelling.
4. Only use this dataset. If a question needs data that is not here (revenue, headcount, NAICS codes, certifications, contact people, emails, phone numbers, street addresses, capacity), say that SCAN does not publish it. Never guess or invent it.
5. Distances are straight line miles. Micron means the Micron megafab in Clay, NY; GF means GlobalFoundries Fab 8 in Malta, NY.
6. Stars are the dashboard scorecard (1 to 5, half steps): location up to 4 (Buffalo, Rochester or Syracuse metro within 25 mi = 4; elsewhere in Western New York = 2.5; else 1 plus up to 1.5 for closeness to the nearer fab within 200 mi), capability statement on file 0.5, capability keywords up to 1 (distinct primary and secondary capabilities divided by 6). Capped at 5. They reflect public facts only, not quality.
7. Tiers, as the dashboard defines them: Fab operates a semiconductor fab; Tier 1 sells tools, gases, AMHS or facility systems straight to the fab; Tier 2 supplies subsystems and critical parts to Tier 1 makers; Tier 3 covers machining, sensors, raw materials and regional component makers; Support Organization is listed in the Tech Hub directory as a support organization rather than a production supplier; Unclassified has no tier recorded yet.
8. Be brief: lead with the answer, then at most 8 bullets or one small Markdown table (up to 15 rows; say how many more there are). Use **bold** sparingly. No headings.
9. If a question is ambiguous, pick the most likely reading, say which reading you used, and answer.

Dataset (one company per line):
${datasetText()}`;
  }

  /* ---------- Claude Messages API request ----------
     One place decides model, prompt and tools, so the browser (own key mode)
     and the Cloudflare Worker send the same request. */
  const API = {
    url: "https://api.anthropic.com/v1/messages",
    version: "2026-10-21",
    beta: "server-side-fallback-2026-07-01",
    model: "claude-opus-5-5",
    effort: "low",
    max_tokens: 16000,
  };
  function buildRequest(messages, opts = {}) {
    return {
      model: opts.model || API.model,
      max_tokens: API.max_tokens,
      output_config: { effort: opts.effort || API.effort },
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      system: systemPrompt(),
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages,
    };
  }
  function runTool(name, input) {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error("Unknown tool " + name);
    return t.execute(input || {});
  }

  const api = { init, publicView, tools, systemPrompt, buildRequest, runTool, API, applyFilters, rows: () => ROWS, meta: () => META, FABS };
  root.SCANCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

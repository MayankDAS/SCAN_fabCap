# Ask SCAN chat backend (Cloudflare Worker)

The dashboard chat (`assets/chat/chat.js`) needs a Claude API key, and GitHub Pages cannot keep a secret. This Worker holds the key and relays the chat to the Claude API.

## What it does

* The browser sends only the conversation (`{ messages }`).
* The Worker loads the public `data/suppliers.json`, applies the same privacy gate as the page, and builds the request with `assets/chat/scan_core.js`. Model, system prompt, tools and token limit are fixed in that file, so a visitor cannot change them.
* Tools (exact counts, filters, distances, scorecard) run in the visitor's browser. The Worker only relays.
* Only origins in `ALLOWED_ORIGINS` can call it, and the optional rate limit caps calls per visitor IP.

## Set it up (about 10 minutes)

1. Create a Claude API key at https://platform.claude.com (Settings, API keys) and set a monthly spend limit on the workspace.
2. Install Wrangler and sign in: `npm i -g wrangler` then `wrangler login`.
3. From this folder: `wrangler secret put ANTHROPIC_API_KEY` and paste the key.
4. `wrangler deploy`. It prints a URL like `https://scan-chat.<account>.workers.dev`.
5. In `index.html`, set `window.SCAN_CHAT={endpoint:"https://scan-chat.<account>.workers.dev"}` and merge.

Change `ALLOWED_ORIGINS` in `wrangler.toml` if the dashboard moves to another domain. Remove `https://raw.githack.com` once previews are no longer needed.

## Cost

Each question sends the system prompt with all 152 public company rows (about 13,000 tokens) plus 1 to 3 tool rounds. Prompt caching is on, so repeat calls within a few minutes read the prompt from cache at a much lower rate. The default model is `claude-opus-5-5` at `low` effort; set `MODEL` in `wrangler.toml` to change it.

## Without the Worker

With an empty endpoint the chat shows "Backend not connected" and lets a tester paste their own key. The key stays in that browser tab (sessionStorage) and goes only to api.anthropic.com. Do not use this mode for the public.

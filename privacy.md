# Privacy — Game Deals and Price History MCP

Last updated December 28, 2026.

Operated by Class Action Hero. Contact: classactionherohq@proton.me
MCP endpoint: https://game-deals-mcp.jzeichner.workers.dev/mcp
Registry name: app.classactionhero/game-deals

## Cookies

**This server sets no cookies.** Cloudflare, which hosts the
server, may set cookies under its own policy.

## What the server receives when you call it

- **Tool-call arguments**: game titles, game ids, and deal filters.
  To answer, the server queries the CheapShark API live. Because
  CheapShark blocks unapproved Cloudflare Workers, queries may pass
  through public relay services (corsproxy.link first, then
  allOrigins) before reaching CheapShark. That means a game title
  or id you search for can be visible to CheapShark and to the
  relay that carried the request, under their own policies. Do not
  send anything in a search you would not type into a public deals
  search box; the tools need nothing else.
- **Tool-call metadata**: per-tool and per-day call counts in
  aggregate (fleet ToolStats store, operator-only).
- **API key identifier, if you use a key.** Anonymous callers are
  limited to 25 tool calls per day per IP address. A free fleet API
  key raises the limit to 1,000 per day; keyed callers are counted
  by a SHA-256 hash prefix of the key. The raw key is never stored
  or logged by this server. Keys are issued at
  https://classactionhero.app/api/ .

## What the server does not do

No sale of data. No advertising or third-party trackers run by this
server (the relays and CheapShark are third parties, named above).
No accounts, no purchase handling: deals link to stores, purchases
happen at the store under the store's policy.

## Retention

Aggregate per-tool, per-day counts, and per-key-hash daily limit
counters. Search terms are processed in the request and forwarded
as described above. Deletion or correction requests:
classactionherohq@proton.me.

## What this server's tools access

top_deals, search_games, game_deals, deal_verdict, price_history,
deal_stats. No database: every answer is a live query.

## Data sources

The CheapShark API (live PC game deals, store offers, and cheapest
price ever per game), fetched live per query as described above.
Store coverage at build: 35 stores listed, 13 active.

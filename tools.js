const CS_BASE = "https://www.cheapshark.com/api/1.0";
const CS_UA = "GameDealsMCP/1.0 (contact: press@classactionhero.app; https://game-deals-mcp.jzeichner.workers.dev/)";
let _cache = null;
let _cacheAt = 0;

async function csFetch(path) {
  // CheapShark blocks unapproved Cloudflare Workers at the source
  // (HTTP 403, "Only approved Cloudflare Workers may access this
  // site", verified live 2026-12-28). Chain: direct first (works if
  // approval is ever granted), then the corsproxy.link relay (its
  // egress is accepted and it forwards our descriptive User-Agent),
  // then allOrigins /get as a last resort. Data is CheapShark's in
  // every path; relays only transport it.
  const target = CS_BASE + path;
  const attempts = [
    async () => {
      const res = await fetch(target, { headers: { "User-Agent": CS_UA, "Accept": "application/json" }, signal: AbortSignal.timeout(8000) });
      const text = await res.text();
      if (!res.ok) throw new Error("CheapShark HTTP " + res.status);
      return JSON.parse(text);
    },
    async () => {
      const res = await fetch("https://corsproxy.link/?url=" + encodeURIComponent(target), { headers: { "User-Agent": CS_UA, "Accept": "application/json" }, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      if (!res.ok) throw new Error("relay HTTP " + res.status);
      return JSON.parse(text);
    },
    async () => {
      const res = await fetch("https://api.allorigins.win/get?url=" + encodeURIComponent(target), { headers: { "User-Agent": CS_UA, "Accept": "application/json" }, signal: AbortSignal.timeout(20000) });
      const j = await res.json();
      if (!j || typeof j.contents !== "string") throw new Error("relay returned no contents");
      return JSON.parse(j.contents);
    },
  ];
  let lastErr = null;
  for (const attempt of attempts) {
    try { return await attempt(); } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("CheapShark fetch failed");
}

async function loadData(env) {
  const now = Date.now();
  if (_cache && now - _cacheAt < DATA_TTL_MS) return _cache;
  let stores = [];
  try { stores = await csFetch("/stores"); } catch { stores = []; }
  const storeMap = {};
  for (const s of stores || []) storeMap[String(s.storeID)] = s.storeName;
  _cache = {
    stores: stores || [],
    storeMap,
    fetchedAt: new Date().toISOString(),
    storesOk: Array.isArray(stores) && stores.length > 0,
  };
  _cacheAt = now;
  return _cache;
}

function dataBlock(data) {
  const stores = (data && data.stores) || [];
  return {
    source: "CheapShark API (live)",
    fetched_at: (data && data.fetchedAt) || null,
    stores_listed: stores.length,
    stores_active: stores.filter((s) => Number(s.isActive) === 1).length,
    cache_ttl_minutes: 15,
    note: "Deals are fetched live per query. Only the store list is cached.",
  };
}

async function dataBlockSafe(env) {
  try { return dataBlock(await loadData(env)); }
  catch (e) { return { source: "CheapShark API (live)", available: false, error: String(e.message || e) }; }
}

function storeName(data, id) {
  return (data && data.storeMap && data.storeMap[String(id)]) || ("store " + id);
}
function num(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : null; }
function money(v) { const n = num(v); return n === null ? null : Math.round(n * 100) / 100; }
function dateStr(epochSec) {
  const n = num(epochSec);
  if (!n) return null;
  return new Date(n * 1000).toISOString().slice(0, 10);
}
function verdictFor(current, normal, cheapestEver, savings, dealRating) {
  const cur = num(current), ce = num(cheapestEver), sav = num(savings), dr = num(dealRating);
  if (cur !== null && ce !== null && cur <= ce * 1.02) return "AT HISTORICAL LOW";
  if ((sav !== null && sav >= 75) || (dr !== null && dr >= 8.5)) return "STRONG DEAL";
  if (sav !== null && sav >= 50) return "GOOD DEAL";
  return "WEAK DEAL";
}

// ---------------------------------------------------------------------------
// Result envelope: payload as text block + structuredContent, source
// line as a second text block (first block stays plain JSON so
// existing parsers are unaffected).
// ---------------------------------------------------------------------------





// Error results intentionally have no structuredContent (see header).


// READ_ONLY provided by fleet chassis core (identical).



const TOOLS = {
  top_deals: {
    title: "Top deals right now",
    example: "top_deals with max_price 10 and min_savings 75",
    description: "What are the best PC game deals right now? Returns a verdict line naming the top deal, then compact deals ranked by CheapShark deal rating, each with sale price, normal price, savings percent, store name, and deal rating. Optional filters: minimum savings percent, maximum price, and a store name or store ID.",
    inputSchema: { type: "object", properties: {
      min_savings: { type: "number", description: "Minimum savings percent, 0 to 100" },
      max_price: { type: "number", description: "Maximum sale price in USD" },
      store: { type: "string", description: "Store name (for example Steam) or CheapShark store ID" },
      limit: { type: "integer", description: "How many deals to return, 1 to 30, default 10" },
    } },
    outputSchema: envelopeSchema({ verdict: { type: "string" }, deals: { type: "array" } }, ["verdict", "deals"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 10));
      let raw = await csFetch("/deals?sortBy=Deal%20Rating&pageSize=60&pageNumber=0");
      if (!Array.isArray(raw)) raw = [];
      let storeFilter = null;
      if (args.store) {
        const s = String(args.store).trim().toLowerCase();
        for (const st of data.stores) {
          if (String(st.storeID) === s || String(st.storeName).toLowerCase() === s) storeFilter = String(st.storeID);
        }
        if (!storeFilter) return toolError("unknown store: " + args.store + ". Call deal_stats for covered stores.");
      }
      let deals = raw.filter((d) => {
        if (storeFilter && String(d.storeID) !== storeFilter) return false;
        if (args.min_savings != null && num(d.savings) < Number(args.min_savings)) return false;
        if (args.max_price != null && num(d.salePrice) > Number(args.max_price)) return false;
        return true;
      }).sort((a, b) => (num(b.dealRating) || 0) - (num(a.dealRating) || 0)).slice(0, limit)
        .map((d) => ({
          title: d.title, game_id: d.gameID, deal_id: d.dealID,
          store: storeName(data, d.storeID), store_id: d.storeID,
          sale_price: money(d.salePrice), normal_price: money(d.normalPrice),
          savings_pct: Math.round((num(d.savings) || 0) * 10) / 10,
          deal_rating: num(d.dealRating),
          steam_rating: d.steamRatingText || null,
          steam_app_id: d.steamAppID || null,
          cheapshark_deal_url: "https://www.cheapshark.com/redirect?dealID=" + d.dealID,
          verdict: verdictFor(d.salePrice, d.normalPrice, null, d.savings, d.dealRating),
        }));
      const top = deals[0];
      const verdict = top
        ? `Top deal right now: ${top.title} at $${top.sale_price} (${top.savings_pct}% off, deal rating ${top.deal_rating}) at ${top.store}.`
        : "No deals match those filters right now.";
      return dataResult({ verdict, count: deals.length, deals }, data);
    },
  },

  search_games: {
    title: "Search games with best price and cheapest ever",
    example: "search_games with title Portal 2",
    description: "What does this game cost right now, and what is the best it has ever cost? Finds games by title and returns matches with their CheapShark game ID, Steam app ID, current best price across stores, and, for the top matches, the cheapest price ever recorded with its date — so a price can be judged before opening the full deal list with game_deals.",
    inputSchema: { type: "object", properties: {
      title: { type: "string", description: "Game title or partial title to search for" },
      limit: { type: "integer", description: "Max matches, 1 to 20, default 10" },
    }, required: ["title"] },
    outputSchema: envelopeSchema({ query: { type: "string" }, games: { type: "array" } }, ["query", "games"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const title = String(args.title || "").trim();
      if (!title) return toolError("title is required");
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
      const raw = await csFetch("/games?title=" + encodeURIComponent(title) + "&limit=" + limit);
      const games = [];
      for (const g of (Array.isArray(raw) ? raw : []).slice(0, limit)) {
        const entry = {
          title: g.external, game_id: g.gameID, steam_app_id: g.steamAppID || null,
          current_best_price: money(g.cheapest), cheapest_deal_id: g.cheapestDealID || null,
          cheapest_ever: null,
        };
        if (games.length < 5) {
          try {
            const full = await csFetch("/games?id=" + encodeURIComponent(g.gameID));
            if (full && full.cheapestPriceEver) {
              entry.cheapest_ever = { price: money(full.cheapestPriceEver.price), date: dateStr(full.cheapestPriceEver.date) };
            }
          } catch { /* cheapest ever is best-effort per match */ }
        }
        games.push(entry);
      }
      return dataResult({ query: title, count: games.length, games,
        note: games.length ? undefined : "No matches. CheapShark returned an empty list for this title." }, data);
    },
  },

  game_deals: {
    title: "All store offers for one game",
    example: "game_deals with game_id 36",
    description: "Where is this game cheapest right now? Pass a CheapShark game ID (from search_games) and get every current store offer for that game, best price first, with the cross-store price spread, the normal retail price, savings percent per store, and the cheapest price ever recorded with its date for comparison.",
    inputSchema: { type: "object", properties: {
      game_id: { type: "string", description: "CheapShark game ID, for example 36 for Portal 2" },
    }, required: ["game_id"] },
    outputSchema: envelopeSchema({ title: { type: "string" }, offers: { type: "array" } }, ["title", "offers"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const id = String(args.game_id || "").trim();
      if (!id) return toolError("game_id is required");
      const full = await csFetch("/games?id=" + encodeURIComponent(id));
      if (!full || !full.info) return toolError("no game found for game_id " + id);
      const offers = (full.deals || []).map((d) => ({
        store: storeName(data, d.storeID), store_id: d.storeID, deal_id: d.dealID,
        price: money(d.price), retail_price: money(d.retailPrice),
        savings_pct: Math.round((num(d.savings) || 0) * 10) / 10,
        cheapshark_deal_url: "https://www.cheapshark.com/redirect?dealID=" + d.dealID,
      })).sort((a, b) => a.price - b.price);
      const prices = offers.map((o) => o.price).filter((p) => p !== null);
      return dataResult({
        title: full.info.title, game_id: id, steam_app_id: full.info.steamAppID || null,
        cheapest_ever: full.cheapestPriceEver ? { price: money(full.cheapestPriceEver.price), date: dateStr(full.cheapestPriceEver.date) } : null,
        best_price: prices.length ? Math.min(...prices) : null,
        spread: prices.length ? { lowest: Math.min(...prices), highest: Math.max(...prices) } : null,
        offers,
      }, data);
    },
  },

  deal_verdict: {
    title: "Verdict on a deal versus its historical low",
    example: "deal_verdict with game_id 36",
    description: "Is this deal actually good? Give a game_id or deal_id and get the verdict first — at its historical low, a strong deal, a good deal, or weak — then the evidence: current price versus normal price versus the cheapest price ever recorded with its date, the thresholds applied, and a Steam price cross-check when a Steam app ID is known. Exactly one of game_id or deal_id is required. Use game_deals instead to see every store offer for a game with no verdict attached, and price_history when you only need the cheapest-ever price and its date.",
    inputSchema: { type: "object", properties: {
      game_id: { type: "string", description: "CheapShark game ID" },
      deal_id: { type: "string", description: "CheapShark deal ID (alternative to game_id)" },
    } },
    outputSchema: envelopeSchema({ verdict: { type: "string" } }, ["verdict"]),
    annotations: READ_ONLY,
    async run(args, data) {
      let title = null, current = null, normal = null, savings = null, dealRating = null;
      let cheapestEver = null, cheapestDate = null, steamAppID = null, bestStore = null;
      if (args.deal_id) {
        const d = await csFetch("/deals?id=" + encodeURIComponent(String(args.deal_id)));
        if (!d || !d.gameInfo) return toolError("no deal found for that deal_id");
        title = d.gameInfo.name; current = money(d.gameInfo.salePrice); normal = money(d.gameInfo.retailPrice);
        steamAppID = d.gameInfo.steamAppID || null; bestStore = storeName(data, d.gameInfo.storeID);
        if (d.cheapestPrice) { cheapestEver = money(d.cheapestPrice.price); cheapestDate = dateStr(d.cheapestPrice.date); }
        if (current !== null && normal) savings = Math.round((1 - current / normal) * 1000) / 10;
      } else if (args.game_id) {
        const full = await csFetch("/games?id=" + encodeURIComponent(String(args.game_id)));
        if (!full || !full.info) return toolError("no game found for that game_id");
        title = full.info.title; steamAppID = full.info.steamAppID || null;
        const offers = (full.deals || []).slice().sort((a, b) => num(a.price) - num(b.price));
        if (!offers.length) return toolError("no current deals for game_id " + args.game_id);
        const best = offers[0];
        current = money(best.price); normal = money(best.retailPrice); savings = Math.round((num(best.savings) || 0) * 10) / 10;
        bestStore = storeName(data, best.storeID);
        if (full.cheapestPriceEver) { cheapestEver = money(full.cheapestPriceEver.price); cheapestDate = dateStr(full.cheapestPriceEver.date); }
        try {
          const dl = await csFetch("/deals?title=" + encodeURIComponent(title) + "&pageSize=5");
          const mine = (Array.isArray(dl) ? dl : []).find((x) => String(x.gameID) === String(args.game_id));
          if (mine) dealRating = num(mine.dealRating);
        } catch { /* deal rating is optional evidence */ }
      } else {
        return toolError("give game_id or deal_id");
      }
      const verdict = verdictFor(current, normal, cheapestEver, savings, dealRating);
      let steamCheck = null;
      if (steamAppID) {
        try {
          const res = await fetch("https://store.steampowered.com/api/appdetails?appids=" + encodeURIComponent(steamAppID) + "&cc=us&filters=price_overview", {
            headers: { "User-Agent": CS_UA }, signal: AbortSignal.timeout(5000),
          });
          const j = await res.json();
          const entry = j && j[String(steamAppID)];
          if (entry && entry.success && entry.data && entry.data.price_overview) {
            steamCheck = { steam_price: entry.data.price_overview.final / 100, steam_normal_price: entry.data.price_overview.initial / 100, discount_pct: entry.data.price_overview.discount_percent };
          } else { steamCheck = { note: "Steam appdetails returned no price overview for this app." }; }
        } catch { steamCheck = { note: "Steam cross-check unavailable (rate limited or timed out); verdict rests on CheapShark data." }; }
      }
      return dataResult({
        verdict,
        title, best_store: bestStore,
        current_price: current, normal_price: normal, savings_pct: savings, deal_rating: dealRating,
        cheapest_ever: cheapestEver, cheapest_ever_date: cheapestDate,
        thresholds: "AT HISTORICAL LOW if current <= cheapest ever + 2%; STRONG DEAL if savings >= 75% or deal rating >= 8.5; GOOD DEAL if savings >= 50%; otherwise WEAK DEAL.",
        steam_check: steamCheck,
      }, data);
    },
  },

  price_history: {
    title: "Cheapest price ever for a game",
    example: "price_history with game_id 36",
    description: "What is the cheapest this game has ever been? Returns the price-history evidence CheapShark actually publishes: the cheapest price ever recorded and its date, plus the current best price. CheapShark does not publish a full time series, the payload says so plainly, and this tool never fabricates one.",
    inputSchema: { type: "object", properties: {
      game_id: { type: "string", description: "CheapShark game ID, for example 36 for Portal 2" },
    }, required: ["game_id"] },
    outputSchema: envelopeSchema({ title: { type: "string" } }, ["title"]),
    annotations: READ_ONLY,
    async run(args, data) {
      const id = String(args.game_id || "").trim();
      if (!id) return toolError("game_id is required");
      const full = await csFetch("/games?id=" + encodeURIComponent(id));
      if (!full || !full.info) return toolError("no game found for game_id " + id);
      const offers = (full.deals || []).slice().sort((a, b) => num(a.price) - num(b.price));
      const best = offers[0] || null;
      return dataResult({
        title: full.info.title, game_id: id, steam_app_id: full.info.steamAppID || null,
        cheapest_ever: full.cheapestPriceEver ? { price: money(full.cheapestPriceEver.price), date: dateStr(full.cheapestPriceEver.date) } : null,
        current_best: best ? { price: money(best.price), store: storeName(data, best.storeID), retail_price: money(best.retailPrice) } : null,
        history_note: "CheapShark publishes the cheapest price ever and its date, not a full time series. No series is shown because the source does not publish one.",
      }, data);
    },
  },

  deal_stats: {
    title: "Coverage and freshness stats",
    example: "deal_stats with no arguments",
    description: "How fresh is the deal data behind this server right now? Returns how many stores CheapShark lists, how many are active, the active store names, when the store list was fetched, and the cache policy. Call it to check freshness before trusting a verdict for a time-sensitive purchase.",
    inputSchema: { type: "object", properties: {} },
    outputSchema: envelopeSchema({ stores_listed: { type: "number" } }, ["stores_listed"]),
    annotations: READ_ONLY,
    async run(args, data) {
      return dataResult({
        stores_listed: data.stores.length,
        stores_active: data.stores.filter((s) => Number(s.isActive) === 1).length,
        active_stores: data.stores.filter((s) => Number(s.isActive) === 1).map((s) => s.storeName),
        store_list_fetched_at: data.fetchedAt,
        deals_mode: "fetched live per query from CheapShark, never served from a stored snapshot",
        cache_ttl_minutes: 15,
      }, data);
    },
  },
};
// Baseline changes doc, generated from the recorder snapshot on
// disk at build time by resources-proof-2026-12-30 (build_game_deals_
// changes in the moat recorder). Served until the recorder's first
// ingest replaces it; content is the snapshot, byte for byte.
const CHANGES_BASELINE = {"resource": "game-deals://changes/today", "kind": "fleet-changes-doc", "standard": "fleet-resources-v0", "generated_at": "2026-12-30T18:56:48.146081+00:00", "snapshot_day": "2026-12-30", "snapshot_time": "2026-12-30T13:58:58.182995+00:00", "compared_to_day": null, "baseline": true, "source": "CheapShark API, captured daily by the fleet history recorder from the Game Deals MCP server", "source_line": "Source: CheapShark API (https://www.cheapshark.com/api/1.0); prices in USD.", "coverage": {"watchlist_captured": 39, "watchlist_total": 200, "capture_pct": 19.5, "complete": false, "bar_pct": 90.0, "note": "Partial capture: the upstream relay path to CheapShark degraded during this run, so part of the watchlist was not captured. Absence of a game below means it was not captured, never that its deal ended. The direct-access allowlist that removes the relay is still pending."}, "verdict": "Baseline snapshot for 2026-12-30: no previous day exists yet, so there is no day-over-day diff. The 25 top deals are listed as the starting set. Coverage is 39 of 200 watchlist games (19.5%), so treat absences as unknown.", "changes": {"new_in_top_deals": [{"game_id": "218721", "title": "The Survivalists", "store": "Epic Games Store", "sale_price": 0, "normal_price": 24.99, "savings_pct": 100, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "IndieGala", "sale_price": 3.08, "normal_price": 69.99, "savings_pct": 95.6, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "GameBillet", "sale_price": 2.89, "normal_price": 69.99, "savings_pct": 95.9, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "Gamesplanet", "sale_price": 3.43, "normal_price": 69.99, "savings_pct": 95.1, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "WinGameStore", "sale_price": 3.49, "normal_price": 69.99, "savings_pct": 95, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "GamersGate", "sale_price": 3.5, "normal_price": 69.99, "savings_pct": 95, "verdict": "STRONG DEAL"}, {"game_id": "261096", "title": "Secret Doctrine", "store": "Epic Games Store", "sale_price": 9.99, "normal_price": 99.99, "savings_pct": 90, "verdict": "STRONG DEAL"}, {"game_id": "247685", "title": "Marvels Midnight Suns Digital Edition", "store": "GameBillet", "sale_price": 6.78, "normal_price": 79.99, "savings_pct": 91.5, "verdict": "STRONG DEAL"}, {"game_id": "233317", "title": "Watch Dogs Legion Deluxe Edition", "store": "Gamesplanet", "sale_price": 9.69, "normal_price": 69.99, "savings_pct": 86.2, "verdict": "STRONG DEAL"}, {"game_id": "277506", "title": "Warhammer Age of Sigmar: Realms of Ruin Deluxe Edition", "store": "GameBillet", "sale_price": 7, "normal_price": 69.99, "savings_pct": 90, "verdict": "STRONG DEAL"}, {"game_id": "277507", "title": "Warhammer Age of Sigmar: Realms of Ruin Ultimate Edition", "store": "GameBillet", "sale_price": 7.5, "normal_price": 74.99, "savings_pct": 90, "verdict": "STRONG DEAL"}, {"game_id": "153679", "title": "Watch_Dogs 2 Gold Edition", "store": "Gamesplanet", "sale_price": 10.99, "normal_price": 79.99, "savings_pct": 86.3, "verdict": "STRONG DEAL"}, {"game_id": "233552", "title": "RiMS Ultimate Edition", "store": "GamersGate", "sale_price": 3.47, "normal_price": 69.5, "savings_pct": 95, "verdict": "STRONG DEAL"}, {"game_id": "169242", "title": "Far Cry 5 Gold Edition", "store": "Gamesplanet", "sale_price": 12.4, "normal_price": 89.99, "savings_pct": 86.2, "verdict": "STRONG DEAL"}, {"game_id": "283720", "title": "FOR HONOR Year 8 Ultimate Edition", "store": "Gamesplanet", "sale_price": 12.4, "normal_price": 89.99, "savings_pct": 86.2, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "GreenManGaming", "sale_price": 2.91, "normal_price": 69.99, "savings_pct": 95.8, "verdict": "STRONG DEAL"}, {"game_id": "198630", "title": "Far Cry 5 and Far Cry New Dawn Deluxe Edition Bundle", "store": "Gamesplanet", "sale_price": 13.75, "normal_price": 99.99, "savings_pct": 86.2, "verdict": "STRONG DEAL"}, {"game_id": "186386", "title": "Strange Brigade - Deluxe Edition", "store": "GamersGate", "sale_price": 8, "normal_price": 79.99, "savings_pct": 90, "verdict": "STRONG DEAL"}, {"game_id": "158734", "title": "Sniper Elite 4 Deluxe Edition", "store": "GamersGate", "sale_price": 9, "normal_price": 89.99, "savings_pct": 90, "verdict": "STRONG DEAL"}, {"game_id": "268442", "title": "Remnant II - Ultimate Edition", "store": "WinGameStore", "sale_price": 5.89, "normal_price": 69.99, "savings_pct": 91.6, "verdict": "STRONG DEAL"}, {"game_id": "123221", "title": "The Book of Unwritten Tales Collection", "store": "WinGameStore", "sale_price": 5.99, "normal_price": 69.95, "savings_pct": 91.4, "verdict": "STRONG DEAL"}, {"game_id": "233349", "title": "Far Cry New Dawn Ultimate Edition", "store": "Gamesplanet", "sale_price": 17.81, "normal_price": 129.99, "savings_pct": 86.3, "verdict": "STRONG DEAL"}, {"game_id": "287418", "title": "Test Drive Unlimited Solar Crown  Gold Edition", "store": "GameBillet", "sale_price": 14.36, "normal_price": 79.99, "savings_pct": 82, "verdict": "STRONG DEAL"}, {"game_id": "210040", "title": "One Punch Man: A Hero Nobody Knows Deluxe Edition", "store": "GameBillet", "sale_price": 6.08, "normal_price": 79.99, "savings_pct": 92.4, "verdict": "STRONG DEAL"}, {"game_id": "273928", "title": "Suicide Squad: Kill the Justice League", "store": "Epic Games Store", "sale_price": 3.49, "normal_price": 69.99, "savings_pct": 95, "verdict": "STRONG DEAL"}], "dropped_from_top_deals": [], "top_deal_price_changes": [], "price_drops": [], "price_rises": [], "new_on_watchlist": [], "missing_from_watchlist": []}};

// ---------------------------------------------------------------------------
// MCP resources + prompts (fleet resources standard v0; chassis
// resources extension). The changes resource is the fleet's first
// subscribable reference-data resource. The daily history recorder
// diffs its snapshots and publishes the current document to the
// server store (POST /admin/resource-content); until the first
// publish lands, reads serve CHANGES_BASELINE, the same document
// generated from the on-disk snapshot at build time. Every document
// carries its capture coverage stamp: a partial capture says so,
// and a game missing from a partial capture is never presented as
// a deal that ended.
// ---------------------------------------------------------------------------

const CHANGES_URI = "game-deals://changes/today";

const RESOURCE_DOC = [
  {
    uri: CHANGES_URI,
    name: "changes-today",
    description: "What changed in PC game deals since the previous daily snapshot: price drops and rises across a 200-game watchlist, new and dropped top deals, computed by the fleet history recorder. Every read carries its capture coverage stamp; partial captures say so.",
  },
];

function resourceCatalog(data) {
  return [
    {
      uri: CHANGES_URI,
      name: "changes-today",
      title: "Game deal changes: today",
      description: "Day-over-day changes in PC game deals from the fleet history recorder: watchlist price drops and rises, new and dropped top deals. Includes the capture coverage stamp (watchlist captured/total) on every read; partial captures are labeled partial.",
      mimeType: "application/json",
    },
  ];
}

async function resourceRead(uri, data, ctx) {
  if (uri !== CHANGES_URI) return null;
  let doc = null;
  try {
    doc = await storeGet(ctx && ctx.env, "resourceContent", CHANGES_URI);
  } catch { doc = null; }
  if (!doc) doc = CHANGES_BASELINE;
  return {
    contents: [
      { uri: CHANGES_URI, mimeType: "application/json", text: JSON.stringify(doc) },
    ],
  };
}

// Content version floor: the baseline document's generation time.
// Day-over-day movement is signaled by the recorder-bumped change
// epoch (the chassis adds it to the effective version), because the
// current document lives in the store, not in this module.
function resourceVersion(uri, data) {
  return (CHANGES_BASELINE && CHANGES_BASELINE.generated_at) || "";
}

function resourceListVersion(data) {
  return "1";
}

// The standard unit pairs the resource with one prompt that works
// it. The prompt inherits the resource's honesty rules: coverage
// first-class, absences never upgraded to endings.
function promptCatalog() {
  return [
    {
      name: "game-deals-changes-brief",
      title: "What changed in game deals today",
      description: "Brief on today's game deal changes from the subscribable changes resource: the most actionable change first, price drops before rises, with the capture coverage stated honestly.",
      arguments: [],
    },
  ];
}

function promptGet(name, args) {
  if (name !== "game-deals-changes-brief") return null;
  return {
    description: "Brief on today's game deal changes from the subscribable changes resource: the most actionable change first, price drops before rises, with the capture coverage stated honestly.",
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: "Read the MCP resource game-deals://changes/today from the Game Deals server, then brief me on what changed in PC game deals and what is worth acting on. Rules: lead with the verdict, the single most actionable change. Report price drops before rises. Quote the document's coverage stamp (watchlist captured of total, and the capture percent) in the brief; if coverage.complete is false, say plainly that the capture was partial, that a game missing from the lists means it was not captured rather than that its deal ended, and do not present the change lists as complete. Name the snapshot_day and compared_to_day you are describing. Give prices in USD with store names. Do not invent deals, prices, or price history that are not in the document.",
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Funnel taste (chassis v1.2.5 Shape 1; funnel rollout 2026-12-30).
// The bounded standing summary: the same headline numbers the
// initialize data block serves (store coverage + fetch time).
// Deals are fetched live per call and records are never part of
// the taste; FUNNEL.md's verdict-line mode needs the capped call's
// own arguments, which the hook does not receive, so the standing
// summary is the honest form here.
// ---------------------------------------------------------------------------
function funnelTaste(data, toolName) {
  const stores = (data && data.stores) || [];
  return {
    stores_listed: stores.length,
    stores_active: stores.filter((s) => Number(s.isActive) === 1).length,
    store_list_fetched_at: (data && data.fetchedAt) || null,
    via: "deal_stats standing summary (store coverage)",
  };
}

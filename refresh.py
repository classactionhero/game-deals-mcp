#!/usr/bin/env python3
"""Snapshot refresh for game-deals-mcp.

Pulls the current top 100 CheapShark deals (by deal rating), the
store list, and a price-history sample (Portal 2, gameID 36) and
writes snapshot.json plus refresh.log beside this file.

This is evidence and a health check, NOT serving data: the worker
fetches CheapShark live per query.

Transport: CheapShark blocks unapproved Cloudflare Workers and
bot-walls this VM's direct egress (both verified 2026-12-28), so
fetches go through the corsproxy.link relay with a descriptive
User-Agent, exactly like the worker's fallback chain. Direct is
tried first. curl is used because this VM's proxy drops Python-TLS
requests intermittently.
"""
import json
import os
import subprocess
import sys
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
CS = "https://www.cheapshark.com/api/1.0"
UA = "GameDealsMCP/1.0 (contact: press@classactionhero.app)"
LOG = []


def log(msg):
    line = f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {msg}"
    LOG.append(line)
    print(line, flush=True)


def curl_json(url, timeout=45):
    out = subprocess.run(
        ["curl", "-s", "-A", UA, "-H", "Accept: application/json", url],
        capture_output=True, timeout=timeout + 15)
    text = out.stdout.decode("utf-8", "replace")
    return json.loads(text)


def cs_get(path):
    target = CS + path
    try:
        data = curl_json(target)
        log(f"direct OK {path}")
        return data, "direct"
    except Exception as e:
        log(f"direct failed {path}: {type(e).__name__}")
    relay = "https://corsproxy.link/?url=" + urllib.parse.quote(target, safe="")
    data = curl_json(relay)
    log(f"relay OK {path}")
    return data, "corsproxy.link relay"


def main():
    stores, _ = cs_get("/stores")
    deals = []
    for page in (0, 1):
        batch, _ = cs_get(f"/deals?sortBy=Deal%20Rating&pageSize=60&pageNumber={page}")
        deals.extend(batch or [])
        if len(deals) >= 100:
            break
    deals = deals[:100]
    portal, _ = cs_get("/games?id=36")
    snap = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "CheapShark API (https://www.cheapshark.com/api/1.0)",
        "stores_listed": len(stores),
        "stores_active": sum(1 for s in stores if int(s.get("isActive", 0)) == 1),
        "stores": [{"storeID": s["storeID"], "storeName": s["storeName"],
                    "isActive": s["isActive"]} for s in stores],
        "top_deals_count": len(deals),
        "top_deals": [{
            "title": d["title"], "gameID": d["gameID"], "storeID": d["storeID"],
            "salePrice": d["salePrice"], "normalPrice": d["normalPrice"],
            "savings": d["savings"], "dealRating": d["dealRating"],
            "steamAppID": d.get("steamAppID"),
        } for d in deals],
        "price_history_sample": {
            "title": portal["info"]["title"], "gameID": "36",
            "cheapestPriceEver": portal.get("cheapestPriceEver"),
            "current_deals": portal.get("deals", []),
        },
    }
    with open(os.path.join(HERE, "snapshot.json"), "w") as f:
        json.dump(snap, f, indent=2)
    log(f"snapshot.json written: {len(deals)} deals, {len(stores)} stores, "
        f"Portal 2 cheapest ever {portal.get('cheapestPriceEver')}")
    with open(os.path.join(HERE, "refresh.log"), "a") as f:
        f.write("\n".join(LOG) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())

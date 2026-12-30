# GOLDEN: Game Deals and Price History

Written BEFORE the tools were built. Each case runs live against
CheapShark through the deployed worker. calls.json mirrors these.

Verdict thresholds (defined here, implemented in deal_verdict):
- AT HISTORICAL LOW: current price <= cheapest ever price + 2%
- STRONG DEAL: savings >= 75% OR dealRating >= 8.5
- GOOD DEAL: savings >= 50%
- WEAK DEAL: everything else
Every verdict shows current vs normal vs cheapest ever with date.

## Cases

1. top_deals, no arguments
   Expect: real deals sorted by dealRating descending, verdict line
   first naming the top deal, each deal with salePrice, normalPrice,
   savings percent, store name and dealRating. At probe time the
   top was Suicide Squad: Kill the Justice League at $2.89,
   95.87% savings, dealRating 10.0 (prices move; shape must hold).

2. top_deals with max_price 5 and min_savings 90
   Expect: every returned deal at or under $5.00 and at or over
   90% savings, or an honest empty list.

3. search_games with title "Portal 2"
   Expect: Portal 2 present with gameID 36, current best $1.99
   (probe time) and cheapest ever $0.99 with its date.

4. game_deals with game_id 36 (Portal 2)
   Expect: all store offers for Portal 2, best price first, Steam
   among them, cross-store spread stated, cheapest ever $0.99.

5. deal_verdict with game_id 36 (Portal 2)
   Expect: a verdict from the thresholds above with current
   ($1.99 at probe), normal ($9.99) and cheapest ever ($0.99,
   dated) shown. At probe values: 80.08% savings and current above
   cheapest ever + 2%, so STRONG DEAL.

6. price_history with game_id 36
   Expect: cheapest ever $0.99 with date, current best price, and
   the plain statement that the source does not publish a full
   time series. No invented series points.

7. search_games with title "zxqw nonsense game that does not exist 12345"
   Expect: honest empty result, no fabricated matches, no error.

8. deal_stats, no arguments
   Expect: store coverage counts (35 stores listed, active subset
   named), snapshot freshness timestamp from the live store fetch.

## Pass rule

All 8 cases return non-error results with the Source line as the
second text block, and cases 3 to 6 match the probe values above
within live price movement (a price may move; gameID, cheapest
ever price and its date for Portal 2 are stable facts).

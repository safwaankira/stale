# Stale

**Your AI is wrong about crypto. Stale shows you where.**

Paste any ChatGPT, Gemini, Grok or Claude answer about crypto. Stale finds every price, market cap, rank, supply, % change, BTC dominance and Fear & Greed number in it, checks each one against live CoinMarketCap data, and strikes out the wrong ones in red with the real value next to them.

- **Live:** https://stale-cmc.fly.dev (no login, opens on a real Gemini answer already checked)
- **Track:** AI Agents and Automation
- **Demo video (45 s):** [stale-cmc.fly.dev/demo.mp4](https://stale-cmc.fly.dev/demo.mp4)

![Stale checking a Gemini answer](docs/screenshot.png)

## The number

We asked Gemini 4 everyday crypto questions with web search off (9 Dec 2026, answers saved unedited in [`data/presets.json`](data/presets.json)) and ran them through Stale:

| | |
|---|---|
| Numbers found | 32 |
| Wrong against CMC | **23 (72%)** |
| Median error of a wrong price / market cap / supply | **69%** |
| When the wrong numbers were last true | BTC, ETH, BNB answers: **5 to 18 Nov 2026** (about 5 weeks old). XRP and SOL price: **7 to 22 Jan 2026** (about 11 months old) |
| Correct | 9: fixed facts (BTC 21M cap, XRP 100B max supply, USDT ≈ $1), the top-3 ranks plus BNB at #5, and BTC circulating supply |

The same model, in the same session, was 5 weeks out of date on Bitcoin and 11 months out of date on XRP, and gave both in the same confident tone. Baseline, to be honest about it: the numbers that rarely change were right. Everything that moves with the market (prices, market caps, most ranks below #3, dominance) was wrong, and the answer never said so beyond "based on my built-in knowledge". Reproduce with `node bench/run.js`; the last run is in [`bench/results.json`](bench/results.json) with the CMC call log.

## Why an agent, not a single API call

A plain `quotes/latest` call answers "what is SOL's price". It can't read "Solana sits just outside the top 5 at rank #6 ... trades around $135 per token" and tell you which numbers are claims, which coin each one is about, which field to compare it with, and how far off it is. Stale does that:

1. **Find coins** in free text by name and ticker against CMC's ID map (longest name first, so "Bitcoin Cash" beats "Bitcoin"; lowercase words like "cap" or "near" aren't coins; "It trades at..." carries the coin from the previous sentence).
2. **Find claims** with written rules: `$84,000` after "trading around" is a price, `$1.68 trillion` after "market capitalization" is a market cap, "fifth-largest" is rank 5, "19.95 million coins in circulation" is circulating supply, "21 million hard cap" is max supply. All-time highs, forecasts, ETF flows and fees are skipped on purpose.
3. **Check** each claim against the matching CMC field with a written tolerance (price, market cap and FDV within 5%, supply within 2%, max supply within 0.5%, rank exact, dominance within 1.5 points, % change within 2 to 5 points).
4. **Date the answer:** for every wrong price or market cap, walk back through the coin's daily CMC history to the latest day the number was within 5%. The median of those dates is when the model's numbers were last true ("These numbers were last true around 5 Nov 2026").
5. **Show its work:** every mark links to the endpoint, the JSON field (`data[id=5426].quote.USD.price`), and CMC's own timestamp.

Rules decide, no model guesses. If a number can't be tied to a coin it is left alone, and a missing CMC field is reported as "unverifiable", never as right or wrong.

### For other agents: an MCP tool

Stale is also an MCP server (Streamable HTTP) with one tool, `check_crypto_claims`. An agent sends its draft answer and gets back every wrong number with the CMC value, so it can fix the draft before a user sees it.

```bash
claude mcp add --transport http stale https://stale-cmc.fly.dev/mcp
```

```text
> tools/call check_crypto_claims {"text":"ETH trades at $4,000 and is ranked #2."}
1 of 2 checkable claims are wrong (CoinMarketCap, 2026-12-09T13:36:25Z).
WRONG | ETH price: said $4,000, CMC now $1,477 (171% too high; not true at any point in the past 12 months)
OK | ETH CMC rank: said #2, CMC now #2 (exact)

Corrected text:
ETH trades at $1,477 and is ranked #2.
```

## CMC API endpoints used

| Endpoint | What Stale reads | Where |
|---|---|---|
| `GET /v1/cryptocurrency/listings/latest?limit=1000` | price, market cap, FDV, 24h volume, circulating and max supply, `cmc_rank`, 24h/7d/30d % change for the top 1,000 coins | [`lib/cmc.js`](lib/cmc.js), [`lib/verify.js`](lib/verify.js) |
| `GET /v1/cryptocurrency/map` | every active ticker, to warn when a ticker is shared by several coins | [`lib/extract.js`](lib/extract.js) |
| `GET /v1/global-metrics/quotes/latest` | total crypto market cap, BTC and ETH dominance | [`lib/verify.js`](lib/verify.js) |
| `GET /v3/fear-and-greed/latest` | CMC Fear & Greed value | [`lib/verify.js`](lib/verify.js) |
| `GET /v2/cryptocurrency/quotes/historical?interval=daily` | 12 months of daily price and market cap per coin, to find the last day a wrong number was true | [`lib/cmc.js`](lib/cmc.js), [`lib/verify.js`](lib/verify.js) |

**Evidence of real calls** (request and response, key redacted): [`docs/evidence/`](docs/evidence/): listings, map, global metrics, Fear & Greed, historical quotes, and Stale's own API and MCP responses. Every Stale response also returns its own `calls` log (endpoint, HTTP status, CMC timestamp, credits, latency); see [`docs/evidence/stale_api_check.txt`](docs/evidence/stale_api_check.txt).

## What the API made possible, and where it got in the way

**Made possible:** one `listings/latest` call (4 credits for 1,000 coins) returns every field a chatbot is likely to quote, so a whole answer is checked in about 4 CMC calls, cached for 10 minutes. The `/v3/fear-and-greed/latest` and global metrics endpoints cover the market-wide claims chatbots love ("Bitcoin makes up 59% of the market").

**Got in the way:**
- Historical quotes stop at 12 months on this plan (`"Your plan allows 12 months of historical access"`), so a number last true before that is reported as "not true at any point in the past 12 months" rather than dated.
- `/v3/cryptocurrency/quotes/historical` rejects older start dates with a 400, while `/v2/.../quotes/historical` with `interval=daily&count=400` returns the full year in one 4-credit call; the docs don't make the difference obvious.
- `cmc_rank` isn't in historical quotes, so ranks can't be dated, only checked against now.
- Tickers are not unique (the map has several active `SOL`, `LUNA`, `AI` entries), so the map has to be pulled and ranked client-side.
- 50 calls a minute and 15,000 credits a month on the key we used mean caching is mandatory for a public page: listings are cached 10 minutes, coin history 6 hours.

## Closest entry, and how Stale differs

[Stopped Clock](https://dorahacks.io/buidl/53823) (Data and Visualisation track) also uses CMC price history on AI answers: it finds the single day a model's remembered prices match, across 45 models. Stale's job is different. It **corrects** one answer claim by claim (price, market cap, FDV, rank, supply, % change, dominance, Fear & Greed), shows the CMC field behind each mark, and is an **MCP tool an agent calls on its own draft** before replying. Dating the numbers is one step inside that check, not the product.

## Run it

```bash
git clone https://github.com/safwaankira/stale && cd stale
CMC_API_KEY=your_key node server.js     # http://localhost:8080
npm test                                 # offline tests for the extractor and the verdict rules
CMC_API_KEY=your_key node bench/run.js   # re-run the Gemini benchmark
```

Node 18+, no dependencies. Deployed on Fly.io (`fly.toml`, `Dockerfile`); the key lives in a Fly secret, never in the repo.

### API

`POST /api/check` with `{"text": "..."}` returns `corrected_text` (the answer with every wrong number replaced), `summary` (claims, checked, wrong, worst), `claims[]` (kind, coin, said, CMC value, verdict, how far off, character offsets, source endpoint and field) and `calls[]`.

## Limits

- Verdicts compare against **now**: an answer that was right in November is still wrong for someone reading it today. The "last true" date is how Stale tells stale from simply wrong.
- English text; top 1,000 coins by market cap.
- Rule-based extraction misses unusual phrasing; it would rather skip a number than mismatch it. Price, market cap, rank, supply, dominance, % change and Fear & Greed are covered; TVL, ETF flows, fees, ATHs and forecasts are skipped.

## Credits

Built for **Build with CMC: API Hackathon Round 2** (DoraHacks). The claim-by-claim check (decompose an answer into claims, decide which are checkable, verify each against a source) follows the pipeline popularised by open-source fact-checkers such as [Loki / OpenFactVerification](https://github.com/Libr-AI/OpenFactVerification); Stale's extractor, matcher and rules are written for this hackathon. MIT licence. Not financial advice.

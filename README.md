# Stale

**Your AI is wrong about crypto. Stale shows you where.**

Paste any ChatGPT, Gemini, Grok or Claude answer about crypto. Stale finds every price, market cap, rank, supply, % change, BTC dominance and Fear & Greed number in it, checks each one against live CoinMarketCap data, and strikes out the wrong ones in red with the real value next to them.

- **Live:** https://stale-cmc.fly.dev (no login, opens on a real Gemini answer already checked; "Watch an agent fix itself" runs NEAR AI Cloud (DeepSeek fallback) + Stale live)
- **Track:** AI Agents and Automation
- **Demo video (42 s):** [stale-cmc.fly.dev/demo.mp4](https://stale-cmc.fly.dev/demo.mp4)

![Stale checking a Gemini answer](docs/screenshot.png)

## The numbers

**1. Chatbots without web search.** 12 real answers to the same 4 everyday questions from Gemini, DeepSeek V3 and DeepSeek's reasoner, web search and tools off, asked 9 Dec 2026, saved unedited in [`data/presets.json`](data/presets.json):

| Model (no web) | Gave numbers | Numbers wrong vs CMC | Median error of a wrong number | Wrong numbers last true around |
|---|---|---|---|---|
| DeepSeek V3 | 3 of 4 answers | **13 of 15** | 71% | 14 Oct 2026 |
| Gemini | 4 of 4 answers | **23 of 32** | 65% | 5 Nov 2026 |
| DeepSeek reasoner | 2 of 4 answers | **3 of 4** | 146% | 15 Jan 2026 |
| **All** | | **39 of 51 (76%)** | 66% | |

What was right: numbers that rarely move (BTC's 21M cap, XRP's 100B max supply, USDT at $1, the top 3 ranks). What was wrong: everything that moves with the market. Gemini's Bitcoin numbers were 5 weeks out of date while its XRP numbers were 11 months out, in the same session, in the same tone. Re-run: `node bench/run.js` (last run with its CMC call log: [`bench/results.json`](bench/results.json)).

**2. The same model with Stale as a tool.** [`bench/agent-loop.js`](bench/agent-loop.js) asks DeepSeek (the saved results below are from the DeepSeek API; the script now tries NEAR AI Cloud first) 8 questions twice: once plain, once with `check_crypto_claims` available and one instruction (check your draft, fix what's wrong). Both final answers are then checked by Stale from scratch against CMC.

| DeepSeek V3 | Numbers checked | Wrong |
|---|---|---|
| Plain (no tools) | 23 | **21 (91%)** |
| With Stale (1 tool call per question) | 27 | **0** |

The reasoner model mostly declined to give numbers without data (4 of 8 answers had none); with Stale it answered all 8, 31 numbers, 0 wrong. Raw runs, including every draft and tool result: [`bench/agent-loop-results-chat.json`](bench/agent-loop-results-chat.json), [`bench/agent-loop-results-reasoner.json`](bench/agent-loop-results-reasoner.json). Honest caveat: the "with Stale" score is checked by Stale itself, so it shows the agent really used and applied the tool, not that Stale is infallible; we also compared Stale's CMC values with coinmarketcap.com in a browser on 9 Dec 2026 (BTC price and market cap, total market cap, BTC dominance and Fear & Greed matched).

## Why an agent, not a single API call

A plain `quotes/latest` call answers "what is SOL's price". It can't read "Solana sits just outside the top 5 at rank #6 ... trades around $135 per token" and tell you which numbers are claims, which coin each one is about, which field to compare it with, and how far off it is. Stale does that:

1. **Find coins** in free text by name and ticker against CMC's ID map (longest name first, so "Bitcoin Cash" beats "Bitcoin"; lowercase words like "cap" or "near" aren't coins; "It trades at..." carries the coin from the previous sentence).
2. **Find claims** with written rules: `$84,000` after "trading around" is a price, `$1.68 trillion` after "market capitalization" is a market cap, "fifth-largest" is rank 5, "19.95 million coins in circulation" is circulating supply, "21 million hard cap" is max supply. All-time highs, forecasts, ETF flows and fees are skipped on purpose.
3. **Check** each claim against the matching CMC field with a written tolerance (price, market cap and FDV within 5%, supply within 2%, max supply within 0.5%, rank exact, dominance within 1.5 points, % change within 2 to 5 points).
4. **Date the answer:** for every wrong price or market cap, walk back through the coin's daily CMC history to the latest day the number was within 5%. The median of those dates is when the model's numbers were last true ("These numbers were last true around 5 Nov 2026").
5. **Show its work:** every mark links to the endpoint, the JSON field (`data[id=5426].quote.USD.price`), and CMC's own timestamp; a 12-month chart shows the coin's real curve against the AI's number and the day they last met; an API receipts table lists every CMC call behind the check.

Ranges count too ("$130–170", "#6–#7" is right if CMC's value is inside), and hedged history ("has historically ranged 40–60%", "was $20,000 as of mid-2022") is skipped, not marked, while a single number stated as current is checked even under an old date ("as of mid-2025, Bitcoin trades around $67,000"). Rules decide, no model guesses. If a number can't be tied to a coin it is left alone, and a missing CMC field is reported as "unverifiable", never as right or wrong.

### Watch an agent fix itself (live on the page)

`POST /api/agent` ([`lib/agent.js`](lib/agent.js)) runs the loop in front of you with NEAR AI Cloud (DeepSeek fallback, used automatically on error, timeout, 402/429/5xx): the model drafts from memory, Stale checks the draft, the model rewrites using the CMC values, and Stale checks the rewrite again. Caps are in code: 4 runs a minute per visitor, 300 a day, answers cached 15 minutes.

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

**Usage counts and privacy.** Stale keeps daily totals only: visits, checks, agent runs, API and MCP callers, and useful/not useful votes ([`lib/usage.js`](lib/usage.js)). No cookies, and no text or IP addresses are saved. The sample check that runs on page load is never counted. Totals sit behind a key at `/stats`; without `STATS_KEY` set, that page doesn't exist. To leave yourself out, open the site once at `/#mine`, or send `x-stale-mine: 1` from scripts and MCP clients.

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
NEARAI_API_KEY=your_key node bench/agent-loop.js   # agent benchmark; set DEEPSEEK_API_KEY too for the fallback (see .env.example)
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

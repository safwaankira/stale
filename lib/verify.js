// Checks each extracted claim against live CoinMarketCap data.
// Verdicts are plain rules with written tolerances; nothing is guessed.
const { listings, idMap, globalMetrics, fearGreed, history } = require('./cmc');
const { extractClaims, buildIndex } = require('./extract');
const { dropOldDates } = require('./dates');

// How close a claim must be to count as correct.
const TOLERANCE = {
  price: { type: 'pct', ok: 5 },
  market_cap: { type: 'pct', ok: 5 },
  fdv: { type: 'pct', ok: 5 },
  total_market_cap: { type: 'pct', ok: 5 },
  volume_24h: { type: 'pct', ok: 25 },
  circulating_supply: { type: 'pct', ok: 2 },
  max_supply: { type: 'pct', ok: 0.5 },
  rank: { type: 'exact' },
  btc_dominance: { type: 'abs', ok: 1.5 },
  eth_dominance: { type: 'abs', ok: 1 },
  change_24h: { type: 'abs', ok: 2 },
  change_7d: { type: 'abs', ok: 3 },
  change_30d: { type: 'abs', ok: 5 },
  fear_greed: { type: 'abs', ok: 5 },
};

const LABEL = {
  price: 'price', market_cap: 'market cap', fdv: 'fully diluted value', total_market_cap: 'total crypto market cap', volume_24h: '24h volume',
  circulating_supply: 'circulating supply', max_supply: 'max supply', rank: 'CMC rank', btc_dominance: 'BTC dominance',
  eth_dominance: 'ETH dominance', change_24h: '24h change', change_7d: '7d change', change_30d: '30d change', fear_greed: 'CMC Fear & Greed',
};

function fmtUsd(n) {
  if (n == null) return 'n/a';
  const a = Math.abs(n);
  if (a >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  if (a >= 1) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${n.toPrecision(3)}`;
}
function fmtNum(n) {
  if (n == null) return 'n/a';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}
function fmt(kind, v) {
  if (v == null) return 'not set';
  if (['price', 'market_cap', 'fdv', 'total_market_cap', 'volume_24h'].includes(kind)) return fmtUsd(v);
  if (['circulating_supply', 'max_supply'].includes(kind)) return fmtNum(v);
  if (kind === 'rank') return `#${v}`;
  if (kind === 'fear_greed') return String(Math.round(v));
  if (kind.startsWith('change')) return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
  return `${v.toFixed(1)}%`;
}

function judge(kind, claimed, actual, low, high) {
  if (actual == null) return { verdict: 'unverifiable', reason: `CMC has no ${LABEL[kind]} for this asset` };
  if (low != null && high != null) {
    // A range is right if CoinMarketCap's value falls inside it (with the usual tolerance at the edges).
    const t = TOLERANCE[kind];
    const lo = t.type === 'pct' ? low * (1 - t.ok / 100) : low - (t.ok || 0), hi = t.type === 'pct' ? high * (1 + t.ok / 100) : high + (t.ok || 0);
    if (t.type === 'exact') { const inR = actual >= low && actual <= high; return { verdict: inR ? 'correct' : 'wrong', offText: inR ? 'inside the range' : `${Math.min(Math.abs(actual - low), Math.abs(actual - high))} places off`, off: inR ? 0 : Math.min(Math.abs(actual - low), Math.abs(actual - high)) }; }
    if (actual >= lo && actual <= hi) return { verdict: 'correct', offText: 'inside the range', off: 0 };
    const edge = actual < lo ? low : high;
    const off = Math.abs(edge - actual) / Math.abs(actual) * 100;
    return { verdict: 'wrong', offText: `range ${actual < lo ? 'too high' : 'too low'} by ${off.toFixed(off < 10 ? 1 : 0)}%`, off };
  }
  const t = TOLERANCE[kind];
  let off, offText;
  if (t.type === 'exact') { off = claimed === actual ? 0 : Math.abs(claimed - actual); offText = off ? `${off} place${off > 1 ? 's' : ''} off` : 'exact'; return { verdict: off ? 'wrong' : 'correct', offText, off }; }
  if (t.type === 'abs') { off = Math.abs(claimed - actual); offText = `${off.toFixed(1)} pts off`; return { verdict: off <= t.ok ? 'correct' : 'wrong', offText, off }; }
  off = actual === 0 ? Infinity : (Math.abs(claimed - actual) / Math.abs(actual)) * 100;
  const dir = claimed > actual ? 'too high' : 'too low';
  offText = off < 0.05 ? 'exact' : `${off >= 1000 ? Math.round(off).toLocaleString() : off.toFixed(off < 10 ? 1 : 0)}% ${dir}`;
  return { verdict: off <= t.ok ? 'correct' : 'wrong', offText, off };
}

function actualFor(kind, coin, global, fg) {
  const q = coin && coin.quote && coin.quote.USD;
  switch (kind) {
    case 'price': return q && q.price;
    case 'market_cap': return q && q.market_cap;
    case 'fdv': return q && q.fully_diluted_market_cap;
    case 'volume_24h': return q && q.volume_24h;
    case 'circulating_supply': return coin && coin.circulating_supply;
    case 'max_supply': return coin && coin.max_supply;
    case 'rank': return coin && coin.cmc_rank;
    case 'change_24h': return q && q.percent_change_24h;
    case 'change_7d': return q && q.percent_change_7d;
    case 'change_30d': return q && q.percent_change_30d;
    case 'total_market_cap': return global && global.quote.USD.total_market_cap;
    case 'btc_dominance': return global && global.btc_dominance;
    case 'eth_dominance': return global && global.eth_dominance;
    case 'fear_greed': return fg && fg.value;
    default: return null;
  }
}

function sourceFor(kind, calls) {
  if (['total_market_cap', 'btc_dominance', 'eth_dominance'].includes(kind)) return calls.global;
  if (kind === 'fear_greed') return calls.fg;
  return calls.listings;
}

const FIELD = {
  price: 'quote.USD.price', market_cap: 'quote.USD.market_cap', fdv: 'quote.USD.fully_diluted_market_cap', volume_24h: 'quote.USD.volume_24h',
  circulating_supply: 'circulating_supply', max_supply: 'max_supply', rank: 'cmc_rank',
  change_24h: 'quote.USD.percent_change_24h', change_7d: 'quote.USD.percent_change_7d', change_30d: 'quote.USD.percent_change_30d',
  total_market_cap: 'quote.USD.total_market_cap', btc_dominance: 'btc_dominance', eth_dominance: 'eth_dominance', fear_greed: 'value',
};

async function check(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Paste an answer to check');
  if (text.length > 20000) throw new Error('Answer too long (20,000 characters max)');
  const [L, M, G, F] = await Promise.all([
    listings(),
    idMap().catch(() => null),
    globalMetrics(),
    fearGreed().catch(() => null),
  ]);
  const coins = L.body.data;
  const index = buildIndex(coins, M && M.body.data);
  const { claims, mentions } = extractClaims(text, index);
  const global = G.body.data;
  const fg = F && F.body.data;
  const calls = { listings: L, global: G, fg: F };

  const results = claims.map((c, i) => {
    const coin = c.mention && c.mention.coin;
    const actual = actualFor(c.kind, coin, global, fg);
    const j = judge(c.kind, c.value, actual, c.low, c.high);
    const src = sourceFor(c.kind, calls);
    return {
      id: i + 1,
      kind: c.kind,
      label: LABEL[c.kind],
      start: c.start,
      end: c.end,
      raw: c.raw,
      claimed: c.value,
      claimed_text: c.low != null ? `${fmt(c.kind, c.low)} to ${fmt(c.kind, c.high)}` : fmt(c.kind, c.value),
      range: c.low != null ? [c.low, c.high] : null,
      actual,
      actual_text: fmt(c.kind, actual),
      verdict: j.verdict,
      off: j.off == null ? null : Number(j.off.toFixed(2)),
      off_text: j.offText || j.reason,
      coin: coin ? { id: coin.id, name: coin.name, symbol: coin.symbol, slug: coin.slug, rank: coin.cmc_rank } : null,
      matched_by: c.mention ? (c.mention.carried ? 'previous sentence' : c.mention.via) : 'market-wide',
      shared_ticker: c.mention && c.mention.shared ? c.mention.shared : 0,
      source: src ? {
        endpoint: src.endpoint,
        field: coin ? `data[id=${coin.id}].${FIELD[c.kind]}` : `data.${FIELD[c.kind]}`,
        cmc_timestamp: src.cmc_timestamp,
        last_updated: coin ? coin.last_updated : (c.kind === 'fear_greed' ? fg && fg.update_time : global && global.last_updated),
        cached: src.cached,
      } : null,
    };
  });

  // "When was this last true?": for wrong prices and market caps, walk back
  // through the coin's daily history to the latest day the claim was within
  // tolerance. That dates the model's knowledge.
  const dated = results.filter(r => r.verdict === 'wrong' && (r.kind === 'price' || r.kind === 'market_cap') && r.coin);
  const ids = [...new Set(dated.map(r => r.coin.id))].slice(0, 6);
  const hist = {};
  const histCalls = [];
  await Promise.all(ids.map(async id => {
    try { const h = await history(id); hist[id] = h.body.data.quotes || []; histCalls.push(h); } catch (e) { hist[id] = null; }
  }));
  for (const r of dated) {
    const qs = hist[r.coin.id];
    if (!qs) continue;
    const field = r.kind === 'price' ? 'price' : 'market_cap';
    let last = null;
    for (const q of qs) {
      const v = q.quote && q.quote.USD && q.quote.USD[field];
      if (v && Math.abs(r.claimed - v) / v <= 0.05) last = q.timestamp;
    }
    r.last_true = last ? last.slice(0, 10) : null;
    r.last_true_text = last ? `last true ${new Date(last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : 'not true at any point in the past 12 months';
    r.last_true_source = '/v2/cryptocurrency/quotes/historical';
    // Weekly points for the chart: the coin's real curve vs the AI's number.
    r.history = qs.filter((_, i) => i % 7 === 0 || i === qs.length - 1).map(q => [q.timestamp.slice(0, 10), q.quote.USD[field]]);
  }
  const lastDates = dated.map(r => r.last_true).filter(Boolean).sort();
  const median = lastDates.length ? lastDates[Math.floor((lastDates.length - 1) / 2)] : null;
  const age = median ? {
    median_last_true: median,
    days_ago: Math.round((Date.now() - Date.parse(median)) / 86400e3),
    dated_claims: lastDates.length,
    never_true_in_12m: dated.filter(r => r.last_true === null).length,
  } : null;

  const counted = results.filter(r => r.verdict !== 'unverifiable');
  const wrong = counted.filter(r => r.verdict === 'wrong');
  // The answer rewritten with every wrong number replaced by CMC's, and any old "As of <date>," dropped from
  // in front of numbers that are now current. `claims` keep their offsets in the original text.
  let corrected = '', at = 0;
  const fixed = [];
  for (const r of results) {
    corrected += text.slice(at, r.start);
    const start = corrected.length;
    corrected += r.verdict === 'wrong' ? r.actual_text : text.slice(r.start, r.end);
    fixed.push({ start, end: corrected.length, verdict: r.verdict === 'wrong' ? 'correct' : r.verdict });
    at = r.end;
  }
  corrected = dropOldDates(corrected + text.slice(at), fixed, new Date().toISOString().slice(0, 10));

  return {
    checked_at: new Date().toISOString(),
    corrected_text: corrected,
    summary: {
      claims: results.length,
      checked: counted.length,
      correct: counted.length - wrong.length,
      wrong: wrong.length,
      unverifiable: results.length - counted.length,
      answer_age: age,
      worst: wrong.sort((a, b) => (b.off || 0) - (a.off || 0))[0] || null,
    },
    coins_found: [...new Map(mentions.map(m => [m.coin.id, { id: m.coin.id, name: m.coin.name, symbol: m.coin.symbol }])).values()],
    claims: results,
    calls: [...Object.values(calls), ...histCalls].filter(Boolean).map(c => ({ endpoint: c.endpoint, request: c.request, status: c.status, cmc_timestamp: c.cmc_timestamp, credit_count: c.credit_count, ms: c.ms, cached: c.cached })),
  };
}

module.exports = { check, judge, fmt, TOLERANCE };

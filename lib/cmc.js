// Thin CoinMarketCap Pro API client with a call log, so every number
// Stale shows can be traced to the request that produced it.
const BASE = 'https://pro-api.coinmarketcap.com';

const cache = new Map(); // path -> { at, body }
const TTL_MS = Number(process.env.CMC_CACHE_MS || 10 * 60 * 1000);

// Daily cap on real CMC Pro API calls (UTC day); cache hits don't count.
const DAILY_CAP = Number(process.env.CMC_DAILY_CAP || 300);
let day = '', used = 0;

function spend() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = 0; }
  if (used >= DAILY_CAP) return false;
  used++;
  return true;
}

async function cmc(path, { ttl = TTL_MS } = {}) {
  const key = process.env.CMC_API_KEY;
  if (!key) throw new Error('CMC_API_KEY is not set');
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return { ...hit.entry, cached: true };
  if (!spend()) {
    if (hit) return { ...hit.entry, cached: true };
    const err = new Error(`Daily CoinMarketCap call limit reached (${DAILY_CAP}); try again tomorrow (UTC).`);
    err.status = 503;
    throw err;
  }
  const started = Date.now();
  const res = await fetch(BASE + path, {
    headers: { 'X-CMC_PRO_API_KEY': key, Accept: 'application/json' },
  });
  const body = await res.json();
  if (!res.ok || (body.status && Number(body.status.error_code) !== 0)) {
    const msg = body.status ? body.status.error_message : res.statusText;
    throw new Error(`CMC ${path} failed: ${res.status} ${msg}`);
  }
  const entry = {
    endpoint: path.split('?')[0],
    request: path,
    status: res.status,
    cmc_timestamp: body.status && body.status.timestamp,
    credit_count: body.status && body.status.credit_count,
    ms: Date.now() - started,
    body,
  };
  cache.set(path, { at: Date.now(), entry });
  return { ...entry, cached: false };
}

// Top coins by market cap with live quotes: one call gives price, market cap,
// rank and supply for every coin we can match a claim against.
async function listings(limit = 1000) {
  return cmc(`/v1/cryptocurrency/listings/latest?start=1&limit=${limit}&convert=USD`);
}

// Full id map, used to warn when a ticker is shared by several coins.
async function idMap() {
  return cmc('/v1/cryptocurrency/map?listing_status=active', { ttl: 6 * 60 * 60 * 1000 });
}

async function globalMetrics() {
  return cmc('/v1/global-metrics/quotes/latest');
}

async function fearGreed() {
  return cmc('/v3/fear-and-greed/latest');
}

// Daily price and market cap for the past year (Startup tier and up allow 12 months).
async function history(id) {
  const start = new Date(Date.now() - 364 * 86400e3).toISOString().slice(0, 10);
  return cmc(`/v2/cryptocurrency/quotes/historical?id=${id}&time_start=${start}&interval=daily&count=400&convert=USD`, { ttl: 6 * 60 * 60 * 1000 });
}

module.exports = { cmc, listings, idMap, globalMetrics, fearGreed, history };

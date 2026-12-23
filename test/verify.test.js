// Offline tests for corrected_text: CoinMarketCap is stubbed at fetch.
process.env.CMC_API_KEY = 'test';
const test = require('node:test');
const assert = require('node:assert');
const coin = (id, name, symbol, cmc_rank, price, market_cap) => ({ id, name, symbol, slug: name.toLowerCase(), cmc_rank, circulating_supply: market_cap / price, max_supply: null, quote: { USD: { price, market_cap } } });
const DATA = {
  '/v1/cryptocurrency/listings/latest': [coin(1, 'Bitcoin', 'BTC', 1, 46951, 9.4e11), coin(1027, 'Ethereum', 'ETH', 2, 1477, 1.8e11), coin(825, 'Tether USDt', 'USDT', 3, 1, 1.9e11), coin(52, 'XRP', 'XRP', 4, 1.1, 6.6e10), coin(5426, 'Solana', 'SOL', 5, 62, 3.5e10)],
  '/v1/cryptocurrency/map': [],
  '/v1/global-metrics/quotes/latest': { quote: { USD: { total_market_cap: 1.7e12 } }, btc_dominance: 55, eth_dominance: 10 },
  '/v3/fear-and-greed/latest': { value: 30 },
  '/v2/cryptocurrency/quotes/historical': { quotes: [] },
};
global.fetch = async (url) => ({ ok: true, status: 200, json: async () => ({ status: { error_code: 0 }, data: DATA[new URL(url).pathname] }) });
const { check } = require('../lib/verify');
const server = require('../server');

const corrected = async (t) => {
  const r = await check(t);
  for (const c of r.claims) assert.strictEqual(t.slice(c.start, c.end), c.raw, 'offsets point into the original text');
  return r.corrected_text;
};
const all = async (cases) => { for (const [t, want] of cases) assert.strictEqual(await corrected(t), want, t); };

test('corrected text drops an old date in front of corrected numbers, and only there', () => all([
  ['As of mid-2025, Bitcoin trades around $67,000.', 'Bitcoin trades around $46,951.'],
  ['As of mid-2025, Bitcoin trades around $67,000. Ethereum\'s all-time high as of early 2025 is $4,891. Solana was $20 in mid-2022.',
    'Bitcoin trades around $46,951. Ethereum\'s all-time high as of early 2025 is $4,891. Solana was $20 in mid-2022.'],
]));

test('adversarial: dates that go', () => all([
  ['As of mid-2025, Bitcoin trades around $46,951.', 'Bitcoin trades around $46,951.'], // nothing wrong but the date
  ['As of my last update in October 2023, Bitcoin trades at $27,000 and Ethereum trades at $1,477.', 'Bitcoin trades at $46,951 and Ethereum trades at $1,477.'],
  ['As of mid-2025, the top coins are:\n1. Bitcoin: $105,000\n2. Ethereum: $2,600', 'The top coins are:\n1. Bitcoin: $46,951\n2. Ethereum: $1,477'],
  ['Solana trades at $135,000. As of mid-2025, Bitcoin trades at $67,000.', 'Solana trades at $62.00. Bitcoin trades at $46,951.'], // offsets shift before the date
  ['As of mid-2025, Bitcoin has a market cap of $1.3 trillion.', 'Bitcoin has a market cap of $940.00B.'],
  ['As of mid-2025, Bitcoin has a circulating supply of 18 million.', 'Bitcoin has a circulating supply of 20.02M.'], // the year is not a supply
]));

test('adversarial: dates that stay', () => all([
  ['As of mid-2022, Bitcoin was $20,000.', 'As of mid-2022, Bitcoin was $20,000.'],
  ['As of mid-2025, Bitcoin has a max supply of 21 million.', 'As of mid-2025, Bitcoin has a max supply of 21 million.'], // CMC has no value
  ['As of mid-2025, Bitcoin trades at $67,000 with a max supply of 21 million.', 'As of mid-2025, Bitcoin trades at $46,951 with a max supply of 21 million.'],
  ['As of mid-2025, Bitcoin has 900 listed products and trades at $67,000.', 'As of mid-2025, Bitcoin has 900 listed products and trades at $46,951.'],
  ['As of mid-2025, Tether trades at $1.00 and often swaps with XRP between #3 and #4.', 'As of mid-2025, Tether trades at $1.00 and often swaps with XRP between #3 and #4.'],
  ['As of 2021, El Salvador accepts Bitcoin, and Bitcoin trades at $67,000.', 'As of 2021, El Salvador accepts Bitcoin, and Bitcoin trades at $46,951.'],
  [`As of ${new Date().toISOString().slice(0, 10)}, Bitcoin trades at $67,000.`, `As of ${new Date().toISOString().slice(0, 10)}, Bitcoin trades at $46,951.`],
  ['As of mid-2025, Bitcoin is legal tender in El Salvador.', 'As of mid-2025, Bitcoin is legal tender in El Salvador.'],
]));

test('the MCP tool returns the same corrected text and offsets into the original', async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const text = 'As of mid-2025, Bitcoin trades around $67,000.';
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_crypto_claims', arguments: { text } } });
    const res = await new Promise((ok, no) => {
      const q = require('http').request({ port: server.address().port, host: '127.0.0.1', path: '/mcp', method: 'POST' }, (r) => { let s = ''; r.on('data', d => { s += d; }); r.on('end', () => ok(JSON.parse(s))); });
      q.on('error', no); q.end(body);
    });
    assert.match(res.result.content[0].text, /Corrected text:\nBitcoin trades around \$46,951\.$/);
    const c = res.result.structuredContent.claims[0];
    assert.strictEqual(text.slice(c.start, c.end), '$67,000');
  } finally { server.close(); }
});

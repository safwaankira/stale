// Offline tests for the claim extractor and the verdict rules (no API calls).
const test = require('node:test');
const assert = require('node:assert');
const { extractClaims, buildIndex } = require('../lib/extract');
const { judge } = require('../lib/verify');

const coin = (id, name, symbol, rank) => ({ id, name, symbol, slug: name.toLowerCase(), cmc_rank: rank, quote: { USD: {} } });
const coins = [coin(1, 'Bitcoin', 'BTC', 1), coin(1027, 'Ethereum', 'ETH', 2), coin(825, 'Tether USDt', 'USDT', 3), coin(52, 'XRP', 'XRP', 4), coin(5426, 'Solana', 'SOL', 12), coin(9999, 'Cap', 'CAP', 250), coin(74, 'Dogecoin', 'DOGE', 9)];
const index = buildIndex(coins, [{ symbol: 'SOL' }, { symbol: 'SOL' }, { symbol: 'BTC' }]);
const kinds = (t) => extractClaims(t, index).claims.map(c => [c.kind, c.mention ? c.mention.coin.symbol : null, c.value]);

test('price and market cap in one sentence', () => {
  assert.deepStrictEqual(kinds('Bitcoin is trading around $84,000, giving it a market cap of roughly $1.68 trillion.'),
    [['price', 'BTC', 84000], ['market_cap', 'BTC', 1.68e12]]);
});

test('decimals do not split sentences', () => {
  const k = kinds('About 19.95 million BTC are in circulation out of its 21 million hard cap.');
  assert.deepStrictEqual(k, [['circulating_supply', 'BTC', 19.95e6], ['max_supply', 'BTC', 21e6]]);
});

test('total market cap and dominance are market-wide', () => {
  assert.deepStrictEqual(kinds('Bitcoin accounts for roughly 59% of the total crypto market cap, which sits near $2.85 trillion.'),
    [['btc_dominance', null, 59], ['total_market_cap', null, 2.85e12]]);
});

test('"a total market capitalization" stays with the coin', () => {
  assert.deepStrictEqual(kinds('Solana trades around $135, giving it a total market capitalization of roughly $70 billion.'),
    [['price', 'SOL', 135], ['market_cap', 'SOL', 70e9]]);
});

test('ranks: #N and ordinal words', () => {
  assert.deepStrictEqual(kinds('Solana is the fifth-largest cryptocurrency. ETH is ranked #2.'), [['rank', 'SOL', 5], ['rank', 'ETH', 2]]);
});

test('pronoun carries the coin from the previous sentence', () => {
  assert.deepStrictEqual(kinds('Solana is popular. It is up 4% over the past 24 hours.'), [['change_24h', 'SOL', 4]]);
});

test('lowercase common words are not coins ("market cap" is not CAP)', () => {
  const r = extractClaims('the market cap is big', index);
  assert.strictEqual(r.mentions.length, 0);
});

test('all-time highs and forecasts are skipped', () => {
  assert.deepStrictEqual(kinds('Bitcoin hit an all-time high of $126,000 and could reach $200,000 by 2027.'), []);
});

test('shared tickers are flagged', () => {
  const r = extractClaims('SOL trades at $60.', index);
  assert.strictEqual(r.claims[0].mention.shared, 1);
});

test('verdict rules', () => {
  assert.strictEqual(judge('price', 104, 100).verdict, 'correct');
  assert.strictEqual(judge('price', 106, 100).verdict, 'wrong');
  assert.strictEqual(judge('rank', 5, 7).verdict, 'wrong');
  assert.strictEqual(judge('rank', 2, 2).verdict, 'correct');
  assert.strictEqual(judge('btc_dominance', 57, 56.2).verdict, 'correct');
  assert.strictEqual(judge('max_supply', 21e6, null).verdict, 'unverifiable');
});

test('cents and lowercase k', () => {
  assert.deepStrictEqual(kinds('Dogecoin trades around 15 cents. Bitcoin is at $95k.'), [['price', 'DOGE', 0.15], ['price', 'BTC', 95000]]);
});

test('"#2 Ethereum" binds the rank to the coin after it', () => {
  assert.deepStrictEqual(kinds('Led by #1 Bitcoin and #2 Ethereum, then #4 XRP.'), [['rank', 'BTC', 1], ['rank', 'ETH', 2], ['rank', 'XRP', 4]]);
});

test('an unknown uppercase subject stops a price falling back to the last coin', () => {
  assert.deepStrictEqual(kinds('SOL is $60, FOO is $0.50.'), [['price', 'SOL', 60]]);
});

test('peaked / expected-to-hit are skipped', () => {
  assert.deepStrictEqual(kinds('Bitcoin peaked at $109,000. Analysts expect Ethereum to hit $8,000 next year.'), []);
});

test('a stop-listed ticker still ends the previous coin\'s clause', () => {
  assert.deepStrictEqual(kinds('SOL is $60, AI is $0.50.'), [['price', 'SOL', 60]]);
});

test('skip words only look at the claim\'s own clause', () => {
  assert.deepStrictEqual(kinds('Bitcoin peaked at $109,000 before falling to $60,000 today.'), [['price', 'BTC', 60000]]);
});

test('ranges are one claim; historical ranges are skipped', () => {
  const r = extractClaims('Solana trades in the $130–170 range with a market cap of roughly $70-90B.', index).claims;
  assert.deepStrictEqual(r.map(c => [c.kind, c.low, c.high]), [['price', 130, 170], ['market_cap', 70e9, 90e9]]);
  assert.deepStrictEqual(kinds("Bitcoin's dominance has historically ranged between 40% and 60% of the total crypto market."), []);
});

test('a range is right when the real value falls inside it', () => {
  assert.strictEqual(judge('price', 150, 140, 130, 170).verdict, 'correct');
  assert.strictEqual(judge('price', 150, 62, 130, 170).verdict, 'wrong');
});

test('"has been trading" is a live claim, not hedged history', () => {
  assert.deepStrictEqual(kinds('XRP price has been trading in the $2.00–2.40 range recently.').map(k => k[0]), ['price']);
});

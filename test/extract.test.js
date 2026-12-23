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

test('a current price under an old "as of" date is checked', () => {
  const price = (t, v) => assert.deepStrictEqual(kinds(t), [['price', 'BTC', v]], t);
  price('As of mid-2025, Bitcoin trades around $67,000.', 67000);
  price('Bitcoin is trading at $67,000 as of early 2025.', 67000);
  price('As of 2024, Bitcoin is priced at $67,000.', 67000);
  price('As of my last update in 2024, Bitcoin trades at $67,000.', 67000);
  price('As of my knowledge cutoff in early 2025, Bitcoin sits at $67,000.', 67000);
  price("As of mid-2025, Bitcoin's price: $67,000.", 67000);
  assert.deepStrictEqual(kinds('As of late 2025, Bitcoin (BTC) has a market cap of $1.3 trillion.'), [['market_cap', 'BTC', 1.3e12]]);
});

test('genuine history near a date stays skipped', () => {
  for (const t of [
    'Bitcoin is volatile: in 2021 it hit $69,000.',
    'Bitcoin is volatile; its all-time high was $69,000 in November 2021.',
    'Bitcoin was $20,000 in mid-2022.',
    'As of mid-2022, Bitcoin was $20,000.',
    'As of mid-2022, Bitcoin was trading around $20,000.',
    'Bitcoin traded at $20,000 as of mid-2022.',
    '$20,000 was the price of Bitcoin as of mid-2022.',
    'As of early 2025, Bitcoin hit $109,000.',
    'As of early 2025, Bitcoin is up from $20,000.',
    'As of mid-2025, its all-time high is $69,000 for Bitcoin.',
    'As of mid-2025, Bitcoin could reach $200,000.',
    'As of mid-2025, Bitcoin typically trades near $60,000.',
    'Solana is in the $130–170 range as of early 2025.',
  ]) assert.deepStrictEqual(kinds(t), [], t);
});

test('reviewer cases: highs, past verbs, "never" and modals under an "as of" date are skipped', () => {
  for (const t of [
    "Bitcoin's all-time high as of early 2025 is $109,000.",
    "Bitcoin's all-time high, as of my last update in mid-2025, is $109,000.",
    ...['closed at', 'bottomed at', 'crashed to', 'settled at', 'plunged to', 'surged to', 'sold for', 'ended at'].map(v => `As of mid-2022, Bitcoin ${v} $20,000.`),
    'As of mid-2025, Bitcoin has never exceeded $150,000.',
    ...['could', 'may', 'might', 'would', 'should', 'will'].map(v => `As of mid-2025, Bitcoin ${v} climb past $200,000.`),
  ]) assert.deepStrictEqual(kinds(t), [], t);
});

test('reviewer case: a list of current numbers under an "as of" date is checked', () => {
  assert.deepStrictEqual(kinds('As of mid-2025, the top 5 by market cap are: Bitcoin (BTC) around $105,000 with a ~$2.08 trillion cap, Ethereum (ETH) near $2,600 with a ~$310 billion cap, ...'),
    [['price', 'BTC', 105000], ['market_cap', 'BTC', 2.08e12], ['price', 'ETH', 2600], ['market_cap', 'ETH', 310e9]]);
});

test('adversarial: near misses of a current price are skipped', () => {
  for (const t of [
    "As of mid-2025, Bitcoin's 52-week high is $109,000.",
    "As of mid-2025, Bitcoin's realized price is $45,000.",
    'As of mid-2025, if Bitcoin is $150,000, miners win.',
    'As of mid-2025, analysts say Bitcoin is worth $200,000.',
    'As of mid-2022, Bitcoin at $20,000 was a bargain.',
    'As of mid-2025, Bitcoin is not at $100,000.',
    'As of mid-2025, Bitcoin is about $5,000 off its high.',
    'As of 2025, a pizza costs $20 in Bitcoin.',
  ]) assert.deepStrictEqual(kinds(t), [], t);
});

test('adversarial: other clear present-tense wordings are checked', () => {
  for (const t of [
    'However, as of mid-2025, Bitcoin trades at $67,000.',
    'Bitcoin, as of mid-2025, trades at $67,000.',
    'As of mid-2025, **Bitcoin (BTC)** is trading at **$67,000**.',
    'As of mid-2025, the price of Bitcoin is roughly $67,000.',
    'As of mid-2025, one Bitcoin costs about $67,000.',
    'Bitcoin (BTC) currently trades near $67,000 (as of early 2025).',
    'As of mid-2025, Bitcoin trades around $67,000, down from its all-time high of $109,000.',
    'As of my last update in mid-2025, Bitcoin hovers around $67,000, though prices may change.',
  ]) assert.deepStrictEqual(kinds(t), [['price', 'BTC', 67000]], t);
});

test('history and a current price in one answer: only the current one is checked', () => {
  assert.deepStrictEqual(kinds('Bitcoin was $20,000 in mid-2022. As of mid-2025, it trades around $67,000.'), [['price', 'BTC', 67000]]);
});

// Ranks in text order, each with the coin it is tied to.
const rankIndex = buildIndex([...coins.slice(0, 4), coin(5426, 'Solana', 'SOL', 5), coin(1839, 'BNB', 'BNB', 6), coin(7083, 'Uniswap', 'UNI', 30)], []);
const ranks = (t) => extractClaims(t, rankIndex).claims.filter(c => c.kind === 'rank').map(c => `${c.mention.coin.symbol} ${c.raw}`);

test('coins swapping or moving between ranks is not a rank claim', () => {
  for (const t of [
    'Tether sits third at $1.00. Note that XRP and Tether often swap between the #3 and #4 spots depending on daily price moves.',
    'XRP and Tether trade places at #3 and #4.',
    'XRP and Tether alternate between third and fourth.',
    'XRP and Tether alternate between third-largest and fourth-largest.',
    'The #3 and #4 spots shift between USDT, XRP and BNB.',
    'By market cap rank, Tether often flips with XRP for #3.',
    'Ranks 3-5 shift frequently.',
    'Ranks #3-#5 shift frequently among Tether, XRP and BNB.',
    'XRP and Tether compete for the #3 spot.',
    'By market cap, XRP moves between #3 and #5.',
  ]) assert.deepStrictEqual(ranks(t), [], t);
});

test('adversarial: other ways to say the ranks move', () => {
  for (const t of [
    'XRP and Tether often swap between the **#3** and **#4** spots.',
    'Tether (#3) and XRP (#4) often swap places.',
    'The #3, #4 and #5 spots rotate between Tether, XRP and BNB.',
    'At #3 and #4, XRP and Tether trade places often.',
    'XRP and Tether alternate as the third- and fourth-largest coins.',
    'The #4 spot changes hands often between XRP and BNB.',
    'XRP and BNB, which vie for the #4 spot, are close.',
    'Positions #3 and #4 are often swapped between XRP and Tether.',
    'XRP and BNB jockey for position at #4 and #5.',
    'XRP and Tether keep swapping positions between number 3 and number 4 by market cap.',
  ]) assert.deepStrictEqual(ranks(t), [], t);
});

test('real rank claims are still checked, also next to a swapping clause', () => {
  for (const [t, want] of [
    ['Tether is #3 and XRP is #4.', ['USDT #3', 'XRP #4']],
    ['XRP ranks #4, behind Tether at #3.', ['XRP #4', 'USDT #3']],
    ['Solana is ranked #5.', ['SOL #5']],
    ['Solana sits at rank #6–#7 by market cap.', ['SOL #6–#7']],
    ['Solana is ranked #5, while XRP and Tether swap between #3 and #4.', ['SOL #5']],
    ['Solana is #5 and XRP and Tether trade places at #3 and #4.', ['SOL #5']],
    ['XRP and Tether swap between #3 and #4 and Solana is ranked #5.', ['SOL #5']],
    ['XRP and Tether often swap between #3 and #4. Solana is ranked #5.', ['SOL #5']],
    ['Tether is #3 and XRP is #4, though they often swap places.', ['USDT #3', 'XRP #4']],
    ['Tether is #3, often swapping places with XRP at #4.', ['USDT #3']],
  ]) assert.deepStrictEqual(ranks(t), want, t);
});

test('"swap", "trade" and "move" in another sense do not hide a real rank', () => {
  for (const [t, want] of [
    ['Solana is ranked #5 and has low swap fees.', ['SOL #5']],
    ['Solana, popular for token swaps, is ranked #5.', ['SOL #5']],
    ['Uniswap is ranked #30 and handles token swaps.', ['UNI #30']],
    ['Swap fees aside, Solana holds the #5 spot.', ['SOL #5']],
    ['You can swap #3 Tether for #4 XRP.', ['USDT #3', 'XRP #4']],
    ['XRP trades at #4 by market cap.', ['XRP #4']],
    ['XRP is the #4 coin and moves fast.', ['XRP #4']],
    ['XRP recently moved up to the #4 spot.', ['XRP #4']],
    ['By market cap rank, Solana competes with BNB at #6.', ['BNB #6']],
  ]) assert.deepStrictEqual(ranks(t), want, t);
});

test('20,000 characters of rank text stay fast', () => {
  extractClaims('XRP is #4, swap', rankIndex);
  for (const s of ['#3,', '#3 and ', 'swap with aaaa bbbb cccc ', 'swap places ', 'third and ', ' ', '**#3** ', 'XRP and Tether often swap between the #3 and #4 spots, ']) {
    const t = ('#3 swap ' + s.repeat(Math.ceil(20000 / s.length))).slice(0, 20000), t0 = performance.now();
    extractClaims(t, rankIndex);
    const ms = performance.now() - t0;
    assert.ok(ms < 60, `${ms.toFixed(1)} ms on ${JSON.stringify(s)}`);
  }
});

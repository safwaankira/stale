// Offline tests for the self-repair agent: model and CoinMarketCap are stubbed.
const test = require('node:test');
const assert = require('node:assert');
const llm = require('../lib/llm');
const verify = require('../lib/verify');
const { extractClaims, buildIndex } = require('../lib/extract');

const coin = (id, name, symbol, rank, price) => ({ id, name, symbol, slug: name.toLowerCase(), cmc_rank: rank, price });
const index = buildIndex([coin(1, 'Bitcoin', 'BTC', 1, 88000), coin(1027, 'Ethereum', 'ETH', 2, 3000)], []);
const claimsOf = (text) => extractClaims(text, index).claims.map(c => {
  const actual = c.kind === 'price' ? c.mention.coin.price : c.kind === 'rank' ? c.mention.coin.cmc_rank : null;
  return { ...c, coin: c.mention && c.mention.coin, label: c.kind, claimed_text: String(c.value), actual_text: String(actual), verdict: verify.judge(c.kind, c.value, actual).verdict };
});
verify.check = async (text) => {
  const claims = claimsOf(text), counted = claims.filter(c => c.verdict !== 'unverifiable');
  return { claims, checked_at: new Date().toISOString(), summary: { checked: counted.length, wrong: counted.filter(c => c.verdict === 'wrong').length, answer_age: null } };
};
let replies = [], calls = [];
llm.chat = async (body) => { calls.push(body); return { message: { content: replies.shift() }, model: 'stub' }; };
const { selfRepair, dropOldDates } = require('../lib/agent');
const drop = (t) => dropOldDates(t, claimsOf(t), '2026-12-23');

test('the rewrite call carries today\'s UTC date and the old-date rule', async () => {
  calls = []; replies = ['Bitcoin trades at $67,000.', 'Bitcoin trades at $88,000.'];
  const before = new Date().toISOString().slice(0, 10);
  await selfRepair('date in the prompt?');
  const after = new Date().toISOString().slice(0, 10);
  const system = calls[1].messages[0].content;
  assert.ok(system.includes(before) || system.includes(after), system);
  assert.match(system, /as of my last update/);
});

test('an old "as of" the model leaves on corrected prices is removed, and the result re-checked', async () => {
  replies = ['As of mid-2025, the top coins are:\n1. Bitcoin: $67,000\n2. Ethereum: $2,000', 'As of mid-2025, the top coins are:\n1. Bitcoin: $88,000\n2. Ethereum: $3,000'];
  const f = (await selfRepair('top coins?')).steps[2];
  assert.strictEqual(f.text, 'The top coins are:\n1. Bitcoin: $88,000\n2. Ethereum: $3,000');
  assert.deepStrictEqual([f.wrong, f.checked], [0, 2]);
  assert.deepStrictEqual(f.claims.map(c => f.text.slice(c.start, c.end)), ['$88,000', '$3,000']);
});

test('old date framing that opens a sentence is dropped', () => {
  for (const [t, want] of [
    ['As of mid-2025, Bitcoin trades around $88,000.', 'Bitcoin trades around $88,000.'],
    ['As of mid-2025, the top 2 are: 1. Bitcoin ($88,000), 2. Ethereum ($3,000).', 'The top 2 are: 1. Bitcoin ($88,000), 2. Ethereum ($3,000).'],
    ['As of my last update, Bitcoin trades at $88,000.', 'Bitcoin trades at $88,000.'],
    ['As of my last update in October 2023, Bitcoin trades at $88,000.', 'Bitcoin trades at $88,000.'],
    ['As of June 5, 2025, Bitcoin is $88,000.', 'Bitcoin is $88,000.'],
    ['As of mid-2025, Bitcoin is priced at $88,000.', 'Bitcoin is priced at $88,000.'],
    ['Bitcoin is popular. As of mid-2025, it trades at $88,000.', 'Bitcoin is popular. It trades at $88,000.'],
  ]) assert.strictEqual(drop(t), want);
});

test('history, unchecked or wrong numbers and today\'s date are left alone', () => {
  for (const t of [
    'As of mid-2022, Bitcoin was $20,000.',
    'As of mid-2022, Bitcoin was $20,000. It now trades at $88,000.',
    'As of 2021, Bitcoin had an all-time high of $69,000; it now trades at $88,000.',
    'As of mid-2025, the all-time high is $112,000 and Bitcoin trades at $88,000.',
    'As of mid-2025, Bitcoin trades at $67,000.',
    'As of mid-2025, Bitcoin has 900 listed products and trades at $88,000.',
    'Bitcoin became legal tender in El Salvador, as of 2021, and trades at $88,000.',
    'Bitcoin reached $69,000 in November 2021.',
    'As of December 23, 2026, Bitcoin trades at $88,000.',
    'As of mid-2025, Bitcoin is legal tender in El Salvador.',
  ]) assert.strictEqual(drop(t), t);
});

test('reviewer cases: bullets, colons, semicolons and "However," keep their punctuation', () => {
  for (const [t, want] of [
    ['- As of mid-2025, Bitcoin trades at $88,000.', '- Bitcoin trades at $88,000.'],
    ['Bitcoin: as of mid-2025, it trades at $88,000.', 'Bitcoin: it trades at $88,000.'],
    ['Bitcoin is $88,000; as of mid-2025, Ethereum is $3,000.', 'Bitcoin is $88,000; Ethereum is $3,000.'],
    ['However, as of mid-2025, Bitcoin trades at $88,000.', 'However, Bitcoin trades at $88,000.'],
  ]) assert.strictEqual(drop(t), want);
});

test('today\'s and this month\'s date stay in any common format', () => {
  for (const d of ['Dec 23, 2026', 'Dec. 23rd, 2026', 'December 23, 2026', '23 December 2026', '23 Dec 2026', '2026-12-23', '12/23/2026', 'December 2026', 'Dec 2026', '2026-12', 'late 2026', '2026']) {
    const t = `As of ${d}, Bitcoin trades at $88,000.`;
    assert.strictEqual(drop(t), t);
  }
});

test('a phrase anywhere but the start of a sentence, item or clause is left alone', () => {
  for (const t of [
    'Bitcoin is legal tender in El Salvador (as of 2021) and trades at $88,000.',
    'Bitcoin is $88,000 as of June 5, 2025.',
    'Bitcoin is $88,000 (as of early 2025).',
    'Bitcoin, as of mid-2025, trades at $88,000.',
  ]) assert.strictEqual(drop(t), t);
});

test('adversarial positions and dates', () => {
  for (const [t, want] of [
    ['1. As of mid-2025, Bitcoin trades at $88,000.\n2. As of mid-2025, Ethereum trades at $3,000.', '1. Bitcoin trades at $88,000.\n2. Ethereum trades at $3,000.'],
    ['Bitcoin is popular.\n\nHowever, as of mid-2025, it trades at $88,000.', 'Bitcoin is popular.\n\nHowever, it trades at $88,000.'],
    ['As of 2026-11-30, the price of Bitcoin is $88,000.', 'The price of Bitcoin is $88,000.'],
    ['As of Dec 23, 2025, Bitcoin trades at $88,000.', 'Bitcoin trades at $88,000.'],
    ['Bitcoin is great! As of mid-2025, it trades at $88,000. As of mid-2025, Ethereum trades at $3,000.', 'Bitcoin is great! It trades at $88,000. Ethereum trades at $3,000.'],
    // Left alone: a true date, a second number that is wrong, an aside, an abbreviation.
    ...['As of 2021, El Salvador accepts Bitcoin, and Bitcoin trades at $88,000.',
      'As of mid-2025, Bitcoin trades at $88,000 and Ethereum trades at $2,000.',
      'Bitcoin is, however, as of mid-2025, trading at $88,000.',
      'Compare it vs. as of mid-2025, Bitcoin trades at $88,000.'].map(t => [t, t]),
  ]) assert.strictEqual(drop(t), want);
});

test('20,000 spaces cost next to nothing', () => {
  const s = ' '.repeat(20000), claims = claimsOf('Bitcoin is $88,000');
  for (const t of ['Bitcoin is $88,000' + s + 'x', s + 'x', '- ' + s + 'x', 'However,' + s + 'as of mid-2025, x', 'As of' + s + 'mid-2025, x', 'As of mid-2025,' + s + 'x',
    'As of mid-2025, x' + s + '$88,000', 'As of mid-2025, x:' + s + '\n- x', '. ' + s + 'As of mid-2025, x', '\n'.repeat(20000) + 'As of mid-2025, x']) {
    const t0 = performance.now();
    dropOldDates(t, claims, '2026-12-23');
    const ms = performance.now() - t0;
    assert.ok(ms < 20, `${ms.toFixed(1)} ms on ${JSON.stringify(t.trim().slice(0, 30))}`);
  }
});

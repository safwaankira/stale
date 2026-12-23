// "Watch an agent fix itself": the model (NEAR AI Cloud, DeepSeek fallback) drafts an answer with no web access,
// calls Stale's check on its own draft, and rewrites it. Caps live here, in
// code: one question at a time per visitor, a daily ceiling, short answers.
const { check } = require('./verify');
const { chat } = require('./llm');
const { dropOldDates } = require('./dates');

const MAX_TOKENS = 350;
const DAILY_CAP = Number(process.env.AGENT_DAILY_CAP || 300);
let day = '', used = 0;
const cache = new Map(); // question -> { at, result }

const SYSTEM_DRAFT = 'You answer crypto questions for regular users from your own knowledge. 2-4 sentences with specific numbers (prices, market caps, ranks, supply). No disclaimers.';
const systemFix = (today) => `Today is ${today} (UTC). You are revising your own draft. A fact-checker compared every number in it with live CoinMarketCap data. Rewrite the draft so every number marked WRONG uses the CoinMarketCap value given. Keep numbers marked OK. Keep the same length and tone. The numbers you put in are current, so remove any old date framing around them, such as "as of mid-2025", "as of <old date>" or "as of my last update". Drop the phrase; do not put another date in its place. Leave genuine history alone (past events, all-time highs and past prices, with their dates). Output only the revised answer.`;

async function ask(messages, ctx) {
  const r = await chat({ messages, temperature: 0.3, max_tokens: MAX_TOKENS });
  ctx.model = r.model;
  return (r.message.content || '').trim();
}

function report(r) {
  const lines = r.claims.map(c => `${c.verdict === 'wrong' ? 'WRONG' : c.verdict === 'correct' ? 'OK' : 'UNVERIFIABLE'} | ${c.coin ? c.coin.symbol + ' ' : ''}${c.label}: said ${c.claimed_text}, CoinMarketCap now ${c.actual_text}`);
  return [`${r.summary.wrong} of ${r.summary.checked} numbers are wrong.`, ...lines].join('\n');
}

async function selfRepair(question) {
  if (typeof question !== 'string' || !question.trim()) throw new Error('Ask a crypto question');
  question = question.trim().slice(0, 300);
  const hit = cache.get(question.toLowerCase());
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return { ...hit.result, cached: true };
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = 0; }
  if (used >= DAILY_CAP) throw new Error('The live agent hit its daily limit. The recorded runs below still show it working.');
  used++;

  const t0 = Date.now();
  const ctx = { model: '' };
  const draft = await ask([{ role: 'system', content: SYSTEM_DRAFT }, { role: 'user', content: question }], ctx);
  const first = await check(draft);
  const tool = report(first);
  let final = draft, second = first;
  if (first.summary.wrong > 0) {
    final = await ask([
      { role: 'system', content: systemFix(today) },
      { role: 'user', content: `Question: ${question}\n\nYour draft:\n${draft}\n\nFact-check (check_crypto_claims):\n${tool}` },
    ], ctx);
    second = await check(final);
  }
  const undated = dropOldDates(final, second.claims, today);
  if (undated !== final) { final = undated; second = await check(final); }
  const result = {
    model: ctx.model,
    question,
    steps: [
      { step: 'draft', text: draft, wrong: first.summary.wrong, checked: first.summary.checked, claims: first.claims },
      { step: 'tool_call', tool: 'check_crypto_claims', text: tool, answer_age: first.summary.answer_age },
      { step: 'final', text: final, wrong: second.summary.wrong, checked: second.summary.checked, claims: second.claims },
    ],
    ms: Date.now() - t0,
    checked_at: second.checked_at,
  };
  cache.set(question.toLowerCase(), { at: Date.now(), result });
  return result;
}

module.exports = { selfRepair, dropOldDates };

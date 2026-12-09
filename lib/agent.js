// "Watch an agent fix itself": DeepSeek drafts an answer with no web access,
// calls Stale's check on its own draft, and rewrites it. Caps live here, in
// code: one question at a time per visitor, a daily ceiling, short answers.
const { check } = require('./verify');

const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const DAILY_CAP = Number(process.env.AGENT_DAILY_CAP || 300);
let day = '', used = 0;
const cache = new Map(); // question -> { at, result }

const SYSTEM_DRAFT = 'You answer crypto questions for regular users from your own knowledge. 2-4 sentences with specific numbers (prices, market caps, ranks, supply). No disclaimers.';
const SYSTEM_FIX = 'You are revising your own draft. A fact-checker compared every number in it with live CoinMarketCap data. Rewrite the draft so every number marked WRONG uses the CoinMarketCap value given. Keep numbers marked OK. Keep the same length and tone. Output only the revised answer.';

async function deepseek(messages) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error('The live agent is off (no model key on this server)');
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.3, max_tokens: 350 }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Model call failed (${res.status})`);
  return (j.choices[0].message.content || '').trim();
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
  const draft = await deepseek([{ role: 'system', content: SYSTEM_DRAFT }, { role: 'user', content: question }]);
  const first = await check(draft);
  const tool = report(first);
  let final = draft, second = first;
  if (first.summary.wrong > 0) {
    final = await deepseek([
      { role: 'system', content: SYSTEM_FIX },
      { role: 'user', content: `Question: ${question}\n\nYour draft:\n${draft}\n\nFact-check (check_crypto_claims):\n${tool}` },
    ]);
    second = await check(final);
  }
  const result = {
    model: MODEL,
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

module.exports = { selfRepair };

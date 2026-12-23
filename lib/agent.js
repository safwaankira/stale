// "Watch an agent fix itself": the model (NEAR AI Cloud, DeepSeek fallback) drafts an answer with no web access,
// calls Stale's check on its own draft, and rewrites it. Caps live here, in
// code: one question at a time per visitor, a daily ceiling, short answers.
const { check } = require('./verify');
const { chat } = require('./llm');
const { PAST } = require('./extract');

const MAX_TOKENS = 350;
const DAILY_CAP = Number(process.env.AGENT_DAILY_CAP || 300);
let day = '', used = 0;
const cache = new Map(); // question -> { at, result }

const SYSTEM_DRAFT = 'You answer crypto questions for regular users from your own knowledge. 2-4 sentences with specific numbers (prices, market caps, ranks, supply). No disclaimers.';
const systemFix = (today) => `Today is ${today} (UTC). You are revising your own draft. A fact-checker compared every number in it with live CoinMarketCap data. Rewrite the draft so every number marked WRONG uses the CoinMarketCap value given. Keep numbers marked OK. Keep the same length and tone. The numbers you put in are current, so remove any old date framing around them, such as "as of mid-2025", "as of <old date>" or "as of my last update". Drop the phrase; do not put another date in its place. Leave genuine history alone (past events, all-time highs and past prices, with their dates). Output only the revised answer.`;

// Safety net for the prompt: drop an "As of <old date>," that opens a sentence, list item or clause
// when every number it frames was just re-checked as current. Any other position, or any doubt
// (past tense, a number that is wrong or was not checked), leaves the text alone.
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const WHEN = `(?:(?:early|mid|late|to)[- ])*(?:(?:${DAY} )?${MONTH}(?: ${DAY})?,? )?20\\d\\d(?:-\\d\\d){0,2}`;
const MINE = 'my (?:last|latest|most recent|knowledge|training)(?: (?:knowledge|training|data|update|cut-?off))*';
const AS_OF = `\\bas of (?:${MINE}(?:,? (?:in |from |on )?\\(?${WHEN}\\)?)?|${WHEN})`;
const FRAMING = new RegExp(`${AS_OF},[ \\t]{1,3}(\\S)`, 'gi');
// What may stand right before the phrase, read from a short slice so long whitespace costs nothing.
const OPENS_LINE = /(?:^|\n)[ \t]*(?:(?:[-*•>]|#{1,6}|\d{1,2}[.)])[ \t]+)?$/;
const OPENS_SENTENCE = /[.!?]["')\]]?[ \t]+$/;
const OPENS_CLAUSE = /[:;][ \t]+$/;
const PAST_RE = new RegExp(`\\b(?:${PAST})\\b`, 'i');

// Is the date in the phrase before this month? No date at all ("as of my last update") counts as old.
function isOld(phrase, today) {
  const y = /20\d\d/.exec(phrase);
  if (!y) return true;
  const iso = /20\d\d-(\d\d)/.exec(phrase), name = new RegExp(`\\b${MONTH}(?= )`, 'i').exec(phrase);
  const month = iso ? Number(iso[1]) : name ? MONTHS.indexOf(name[0].slice(0, 3).toLowerCase()) + 1
    : /late/i.test(phrase) ? 12 : /mid/i.test(phrase) ? 8 : /early/i.test(phrase) ? 4 : 12; // last month it covers
  return `${y[0]}-${String(month).padStart(2, '0')}` < today.slice(0, 7);
}

function dropOldDates(text, claims, today) {
  return text.replace(FRAMING, (m, next, at) => {
    const lead = (at > 40 ? '\u0001' : '') + text.slice(Math.max(0, at - 40), at), upper = m[0] === 'A';
    const opener = lead.replace(/however,[ \t]{1,3}$/i, '');
    const opens = OPENS_LINE.test(opener) || OPENS_CLAUSE.test(opener) || (OPENS_SENTENCE.test(opener) && (upper || opener !== lead));
    if (!opens || !isOld(m, today)) return m;
    // What the phrase frames: the rest of its sentence (a list marker's "1." does not end one), plus the list it introduces.
    const from = at + m.length - 1;
    const stop = /(?<![\s:]\d{1,2})[.!?](?=\s+["'(\[*]*[A-Z0-9$#])|\n/.exec(text.slice(from));
    let end = stop ? from + stop.index + 1 : text.length;
    if (/:[\s*]*$/.test(text.slice(from, end))) end += /^(?:\s*(?:[-*•#]|\d+[.)]).*(?:\n|$))*/.exec(text.slice(end))[0].length;
    const framed = claims.filter(c => c.start >= from && c.end <= end);
    if (!framed.length || framed.some(c => c.verdict !== 'correct')) return m;
    // A fact between the date and the first number may be what the date is about ("As of 2021, El Salvador accepts Bitcoin, and...").
    if (/;|\b(?:and|but|while|where|which|so)\b/i.test(text.slice(from, framed[0].start).replace(/^[^]*:/, ''))) return m;
    let rest = '', pos = from;
    for (const c of framed) { rest += text.slice(pos, c.start) + ' '; pos = c.end; }
    rest = (rest + text.slice(pos, end)).replace(/\btop \d+|(?:^|[\s:])\d{1,2}[.)](?=\s)|\b24[- ]?h(?:ours?)?\b/gim, ' ');
    if (PAST_RE.test(rest) || /\d/.test(rest)) return m;
    return opener === lead && (upper || OPENS_LINE.test(lead)) ? next.toUpperCase() : next;
  });
}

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

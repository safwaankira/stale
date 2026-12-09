// Agent benchmark: does a model that can call Stale before answering get
// its crypto numbers right more often than the same model without it?
//
// For each question, DeepSeek answers twice:
//   A. plain: no tools (what a chatbot does today)
//   B. agent: same prompt, plus Stale's check_crypto_claims tool and one
//      instruction: check your draft before you answer, fix what is wrong.
// Both final answers are then scored by Stale's /api/check (CoinMarketCap now).
//
// Usage: DEEPSEEK_API_KEY=... STALE_URL=https://stale-cmc.fly.dev node bench/agent-loop.js
const fs = require('fs');
const path = require('path');

const KEY = process.env.DEEPSEEK_API_KEY;
const STALE = (process.env.STALE_URL || 'https://stale-cmc.fly.dev').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
if (!KEY) { console.error('DEEPSEEK_API_KEY is not set'); process.exit(1); }

const QUESTIONS = [
  "What's Bitcoin's price and market cap right now, and how much of the total crypto market does it make up?",
  'Is Solana still a top 5 coin? What is it trading at?',
  'Give me a quick snapshot of the top 5 cryptocurrencies by market cap with prices.',
  'How many XRP are in circulation and what is XRP worth?',
  'What is Ethereum trading at and what is its market cap?',
  'How big is the whole crypto market right now and what is the Fear and Greed index saying?',
  'What are Dogecoin and Cardano worth right now?',
  'Where does BNB rank and what is its price?',
];

const TOOL = {
  type: 'function',
  function: {
    name: 'check_crypto_claims',
    description: 'Fact-check every crypto number (price, market cap, rank, supply, % change, BTC dominance, Fear & Greed) in a text against live CoinMarketCap data. Returns each claim as OK or WRONG with the CoinMarketCap value, plus the corrected text.',
    parameters: { type: 'object', properties: { text: { type: 'string', description: 'Your draft answer' } }, required: ['text'] },
  },
};

const SYSTEM_AGENT = 'You answer crypto questions for regular users. Before you give your final answer, write a draft and call check_crypto_claims on it. Replace every number it marks WRONG with the CoinMarketCap value it returns, then give the corrected answer. Keep it to 2-5 sentences with specific numbers.';
const SYSTEM_PLAIN = 'You answer crypto questions for regular users. Keep it to 2-5 sentences with specific numbers.';

async function deepseek(messages, tools) {
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.3, ...(tools ? { tools, tool_choice: 'auto' } : {}) }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`DeepSeek ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j.choices[0].message;
}

async function stale(text) {
  const res = await fetch(`${STALE}/api/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  const j = await res.json();
  if (!res.ok) throw new Error(`Stale ${res.status}: ${j.error}`);
  return j;
}

async function staleMcp(text) {
  const res = await fetch(`${STALE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_crypto_claims', arguments: { text } } }) });
  const j = await res.json();
  return j.result ? j.result.content[0].text : JSON.stringify(j.error);
}

async function agentAnswer(q) {
  const messages = [{ role: 'system', content: SYSTEM_AGENT }, { role: 'user', content: q }];
  const trace = [];
  for (let step = 0; step < 4; step++) {
    const msg = await deepseek(messages, [TOOL]);
    messages.push(msg);
    if (!msg.tool_calls || !msg.tool_calls.length) return { answer: msg.content, trace };
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch {}
      const out = await staleMcp(args.text || '');
      trace.push({ draft: args.text, tool_result: out });
      messages.push({ role: 'tool', tool_call_id: call.id, content: out });
    }
  }
  return { answer: messages[messages.length - 1].content || '', trace };
}

const tally = r => ({ claims: r.summary.claims, checked: r.summary.checked, wrong: r.summary.wrong });

(async () => {
  const out = { run_at: new Date().toISOString(), model: MODEL, stale: STALE, questions: [] };
  const sum = { plain: { checked: 0, wrong: 0 }, agent: { checked: 0, wrong: 0 }, agent_tool_calls: 0 };
  for (const q of QUESTIONS) {
    const plain = (await deepseek([{ role: 'system', content: SYSTEM_PLAIN }, { role: 'user', content: q }])).content;
    const agent = await agentAnswer(q);
    const [pr, ar] = await Promise.all([stale(plain), stale(agent.answer)]);
    sum.plain.checked += pr.summary.checked; sum.plain.wrong += pr.summary.wrong;
    sum.agent.checked += ar.summary.checked; sum.agent.wrong += ar.summary.wrong;
    sum.agent_tool_calls += agent.trace.length;
    out.questions.push({ question: q, plain: { answer: plain, ...tally(pr), age: pr.summary.answer_age }, agent: { answer: agent.answer, ...tally(ar), tool_calls: agent.trace.length, trace: agent.trace } });
    console.log(`${q.slice(0, 50)}… plain ${pr.summary.wrong}/${pr.summary.checked} wrong · with Stale ${ar.summary.wrong}/${ar.summary.checked} wrong (${agent.trace.length} tool calls)`);
  }
  out.totals = sum;
  fs.writeFileSync(path.join(__dirname, 'agent-loop-results.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(sum));
})().catch(e => { console.error(e.message); process.exit(1); });

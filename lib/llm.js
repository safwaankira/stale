// Chat completions: NEAR AI Cloud first (OpenAI-compatible), DeepSeek as the
// automatic fallback. Falls back on network error, timeout, HTTP 402/429/5xx,
// or an empty answer from NEAR. The DeepSeek call is unchanged.
const NEAR_TIMEOUT_MS = Number(process.env.NEARAI_TIMEOUT_MS || 30000);

const nearConfig = () => ({
  key: process.env.NEARAI_API_KEY,
  base: (process.env.NEARAI_BASE_URL || 'https://cloud-api.near.ai/v1').replace(/\/$/, ''),
  // Goes with `reasoning: { enabled: false }` in callNear: this model ID ignores chat_template_kwargs.
  // Draft + rewrite took 2.1 s vs 5.5 s on deepseek-ai/DeepSeek-V4.1-Flash-1017 (24 Dec 2026, 5 rounds).
  model: process.env.NEARAI_MODEL || 'deepseek/deepseek-v4.1-flash-1017',
});
const deepseekModel = () => process.env.DEEPSEEK_MODEL || 'deepseek-chat';

function hasProvider() { return !!(process.env.NEARAI_API_KEY || process.env.DEEPSEEK_API_KEY); }

async function callNear(body, tools) {
  const { key, base, model } = nearConfig();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ ...body, model, reasoning: { enabled: false }, ...(tools ? { tools, tool_choice: 'auto' } : {}) }),
    signal: AbortSignal.timeout(NEAR_TIMEOUT_MS),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`NEAR AI ${res.status}`);
  const choice = j.choices && j.choices[0];
  const msg = choice && choice.message;
  if (choice && choice.finish_reason === 'length') throw new Error('NEAR AI answer was cut off');
  if (!msg || (!(msg.content || '').trim() && !(msg.tool_calls && msg.tool_calls.length))) throw new Error('NEAR AI returned an empty answer');
  return { message: msg, model };
}

async function callDeepseek(body, tools) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error('The live agent is off (no model key on this server)');
  const model = deepseekModel();
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ ...body, model, ...(tools ? { tools, tool_choice: 'auto' } : {}) }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Model call failed (${res.status})`);
  return { message: j.choices[0].message, model };
}

// body: { messages, temperature, max_tokens }. Returns { message, model, provider }.
async function chat(body, tools) {
  if (process.env.NEARAI_API_KEY) {
    try {
      return { ...(await callNear(body, tools)), provider: 'near' };
    } catch (e) {
      if (!process.env.DEEPSEEK_API_KEY) throw e;
      console.warn(`[llm] NEAR AI failed (${e.name === 'TimeoutError' ? 'timeout' : e.message}); falling back to DeepSeek`);
    }
  }
  return { ...(await callDeepseek(body, tools)), provider: 'deepseek' };
}

module.exports = { chat, hasProvider };

// Stale: paste an AI chatbot's crypto answer, get every number checked
// against live CoinMarketCap data. Zero dependencies (Node 18+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { check } = require('./lib/verify');
const { selfRepair } = require('./lib/agent');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(__dirname, 'public');
const presets = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'presets.json'), 'utf8'));

// Simple per-IP limit so a crawler can't burn the API credits.
const hits = new Map();
function limited(ip, max = 30, bucket = '') {
  const now = Date.now(), k = bucket + ip;
  const list = (hits.get(k) || []).filter(t => now - t < 60_000);
  list.push(now);
  hits.set(k, list);
  return list.length > max;
}

function send(res, code, body, type = 'application/json') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type',
    'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 100_000) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

// MCP (Streamable HTTP, JSON responses): lets any agent fact-check its own
// draft before it answers a user.
const MCP_TOOL = {
  name: 'check_crypto_claims',
  description: 'Fact-check every crypto number (price, market cap, rank, supply, % change, BTC dominance, Fear & Greed) in a piece of text against live CoinMarketCap data. Call it on your draft answer before replying; fix every claim marked "wrong".',
  inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'The answer or draft to check' } }, required: ['text'] },
};
async function mcp(msg) {
  const { id, method, params } = msg;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stale', version: '1.0.0' } });
  if (method === 'notifications/initialized') return null;
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: [MCP_TOOL] });
  if (method === 'tools/call') {
    if (!params || params.name !== MCP_TOOL.name) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } };
    try {
      const r = await check(params.arguments && params.arguments.text);
      const lines = r.claims.map(c => `${c.verdict === 'wrong' ? 'WRONG' : c.verdict === 'correct' ? 'OK' : 'UNVERIFIABLE'} | ${c.coin ? c.coin.symbol + ' ' : ''}${c.label}: said ${c.claimed_text}, CMC now ${c.actual_text} (${c.off_text}${c.last_true_text ? '; ' + c.last_true_text : ''})`);
      const head = `${r.summary.wrong} of ${r.summary.checked} checkable claims are wrong (CoinMarketCap, ${r.checked_at}).`;
      return ok({ content: [{ type: 'text', text: [head, ...lines, '', 'Corrected text:', r.corrected_text].join('\n') }], structuredContent: r });
    } catch (e) {
      return ok({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Fly sets fly-client-ip itself; never trust x-forwarded-for, clients can spoof it.
  const ip = (req.headers['fly-client-ip'] || req.socket.remoteAddress || '').toString().trim();
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname === '/api/presets') return send(res, 200, presets);
    if (url.pathname === '/api/check' && req.method === 'POST') {
      if (limited(ip)) return send(res, 429, { error: 'Slow down: 30 checks a minute per visitor' });
      const body = await readBody(req);
      const r = await check(body.text);
      console.log(JSON.stringify({ at: r.checked_at, claims: r.summary.claims, wrong: r.summary.wrong }));
      return send(res, 200, r);
    }
    if (url.pathname === '/api/agent' && req.method === 'POST') {
      if (limited(ip, 4, 'agent:')) return send(res, 429, { error: 'One agent run at a time, please: 4 a minute per visitor' });
      const body = await readBody(req);
      const r = await selfRepair(body.question);
      console.log(JSON.stringify({ agent: true, draft_wrong: r.steps[0].wrong, final_wrong: r.steps[2].wrong, ms: r.ms }));
      return send(res, 200, r);
    }
    if (url.pathname === '/mcp') {
      if (req.method === 'GET') return send(res, 405, { error: 'POST JSON-RPC here' });
      if (limited(ip)) return send(res, 429, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Rate limited' } });
      const body = await readBody(req);
      if (Array.isArray(body)) { const out = (await Promise.all(body.map(mcp))).filter(Boolean); return out.length ? send(res, 200, out) : send(res, 202, ''); }
      const out = await mcp(body);
      return out ? send(res, 200, out) : send(res, 202, '');
    }
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    p = path.normalize(p).replace(/^(\.\.[/\\])+/, '');
    const file = path.join(PUBLIC, p);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    return send(res, e.status || 400, { error: e.message });
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`stale on :${PORT}`));
module.exports = server;

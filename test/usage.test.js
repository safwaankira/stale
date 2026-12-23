const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { createUsage, network } = require('../lib/usage');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
const T = Date.parse('2026-12-24T06:00:00Z');

test('one person counts once a day, and again the next day', () => {
  let t = T; const u = createUsage({ now: () => t });
  for (let i = 0; i < 5; i++) u.count('page', '1.2.3.4', 'checks');
  u.count('seen', '1.2.3.4'); u.count('seen', '5.6.7.8');
  let d = u.report().days[0];
  assert.deepStrictEqual([d.visitors, d.users, d.checks], [2, 1, 5]);
  t += 24 * 3600_000; u.count('seen', '1.2.3.4');
  assert.deepStrictEqual(u.report().days.map(x => [x.day, x.visitors]), [['2026-12-25', 1], ['2026-12-24', 2]]);
});
test('the day turns at midnight in India', () => {
  let t = Date.parse('2026-12-24T18:29:59Z'); const u = createUsage({ now: () => t });
  assert.strictEqual(u.report().today, '2026-12-24'); t += 1000;
  assert.strictEqual(u.report().today, '2026-12-25');
});
test('addresses in one IPv6 /64 are one visitor; mapped IPv4 matches plain IPv4', () => {
  assert.strictEqual(network('2401:4900:0001:2::1'), network('2401:4900:1:2:aaaa:bbbb:cccc:dddd'));
  assert.notStrictEqual(network('2401:4900:1:2::1'), network('2401:4900:1:3::1'));
  assert.strictEqual(network('::ffff:1.2.3.4'), '1.2.3.4');
});
test('the saved file holds only daily numbers', () => {
  const file = path.join(tmp(), 'usage.json'), u = createUsage({ file, now: () => T });
  u.count('page', '203.0.113.77', 'checks'); u.count('vote', '203.0.113.77', true); u.flush();
  const { days } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(Object.keys(days), ['2026-12-24']);
  for (const v of Object.values(days['2026-12-24'])) assert.strictEqual(typeof v, 'number');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('203.0'));
});
test('totals survive a restart, and that day is flagged', () => {
  const file = path.join(tmp(), 'usage.json'), a = createUsage({ file, now: () => T });
  a.count('seen', '1.1.1.1'); a.flush();
  const b = createUsage({ file, now: () => T }); b.count('seen', '2.2.2.2');
  const d = b.report().days[0]; assert.deepStrictEqual([d.visitors, d.restarts], [2, 1]);
});
test('a broken file is set aside, not overwritten', () => {
  const dir = tmp(), file = path.join(dir, 'usage.json'); fs.writeFileSync(file, '{oops');
  const u = createUsage({ file, now: () => T }); u.count('seen', '1.1.1.1'); u.flush();
  assert.strictEqual(fs.readFileSync(path.join(dir, `usage.json.bad-${T}`), 'utf8'), '{oops');
  assert.strictEqual(u.report().saved, true);
});
test('an unwritable disk is reported, never thrown', () => {
  const blocker = path.join(tmp(), 'file'); fs.writeFileSync(blocker, '');
  const u = createUsage({ file: path.join(blocker, 'usage.json'), now: () => T });
  u.count('seen', '1.1.1.1'); u.flush();
  assert.strictEqual(u.report().saved, false); assert.strictEqual(u.report().days[0].visitors, 1);
});

// The real server, with only the CoinMarketCap and model calls stubbed.
const stub = (p, exports) => { const id = require.resolve(p); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const fine = { checked_at: 'now', summary: { claims: 1, wrong: 0, checked: 1 }, claims: [], corrected_text: '' };
stub('../lib/verify', { check: async t => { if (!t) throw new Error('Nothing to check'); return fine; } });
stub('../lib/agent', { selfRepair: async () => ({ steps: [{ wrong: 1 }, {}, { wrong: 0 }], ms: 1 }) });
process.env.STATS_KEY = 'k'.repeat(24);
const server = require('../server');

test('the server counts the right things', async t => {
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: { 'fly-client-ip': '9.9.9.9', ...h } });
  const stats = async () => (await (await fetch(base + '/api/stats', { headers: { 'x-stats-key': process.env.STATS_KEY } })).json()).days[0] || {};
  const call = text => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_crypto_claims', arguments: { text } } });

  // None of these is a person using Stale.
  await fetch(base + '/'); await fetch(base + '/health');
  await post('/api/check', { text: 'x' }, { 'x-stale-from': 'sample' });
  await post('/api/check', { text: '' }, { 'x-stale-from': 'paste' });
  await post('/api/check', { text: 'x' }, { 'x-stale-from': 'paste', 'x-stale-mine': '1' });
  await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  await post('/mcp', call('')); await post('/mcp', call('x'), { 'x-stale-from': 'page' });
  assert.deepStrictEqual(await stats(), {});

  await post('/api/seen', {});
  assert.strictEqual((await post('/api/check', { text: 'x' }, { 'x-stale-from': 'paste' })).status, 200);
  await post('/api/agent', { question: 'q' }, { 'x-stale-from': 'page' });
  await post('/api/check', { text: 'x' }, { 'fly-client-ip': '8.8.8.8' });
  await post('/mcp', call('x'), { 'fly-client-ip': '7.7.7.7' });
  await post('/api/vote', { useful: true }); await post('/api/vote', { useful: false });
  assert.strictEqual((await post('/api/vote', { useful: 'yes' })).status, 400);
  const { day, ...n } = await stats();
  assert.deepStrictEqual(n, { visitors: 1, users: 1, checks: 1, agent_runs: 1, api_callers: 1, api_checks: 1, mcp_callers: 1, mcp_checks: 1, useful: 1, not_useful: 0, restarts: 0 });

  assert.strictEqual((await fetch(base + '/api/stats')).status, 401);
  assert.strictEqual((await fetch(base + '/api/stats', { headers: { 'x-stats-key': 'nope' } })).status, 401);
  const key = process.env.STATS_KEY; delete process.env.STATS_KEY;
  for (const p of ['/stats', '/stats.html', '/api/stats']) assert.strictEqual((await fetch(base + p)).status, 404);
  process.env.STATS_KEY = key;
});

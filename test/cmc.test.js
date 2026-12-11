process.env.CMC_API_KEY = 'test';
process.env.CMC_DAILY_CAP = '2';
const test = require('node:test');
const assert = require('node:assert');
const { cmc } = require('../lib/cmc');

test('daily cap: serves stale cache, else 503', async () => {
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ status: { error_code: 0 } }) }; };
  await cmc('/a', { ttl: 0 });
  await cmc('/b');
  assert.equal(calls, 2);
  const stale = await cmc('/a', { ttl: 0 }); // cap hit, cached copy exists
  assert.equal(stale.cached, true);
  assert.equal(calls, 2);
  await assert.rejects(cmc('/c'), e => e.status === 503 && /limit/.test(e.message));
  assert.equal(calls, 2);
});

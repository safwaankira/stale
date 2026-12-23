// Private usage counter: daily totals only.
// A visitor is recognised for one day by a hash of their network address with a
// random salt. Salt and hashes live in memory only, so the file on disk holds
// nothing but numbers and yesterday's visitors can't be linked to today's.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FIELDS = ['visitors', 'users', 'checks', 'agent_runs', 'api_callers', 'api_checks', 'mcp_callers', 'mcp_checks', 'useful', 'not_useful', 'restarts'];
const MAX_IDS = 50_000; // memory guard; past this, unique counts stop growing for the day
const istDay = now => new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);

// One IPv6 customer usually holds a whole /64, so count that as one visitor.
function network(ip) {
  ip = String(ip || '').toLowerCase().split('%')[0];
  const v4 = ip.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':');
}

function createUsage({ file = '', now = Date.now, delay = 2000 } = {}) {
  let days = {}, saved = Boolean(file), day = '', salt, ids, timer = null;
  if (file) {
    try { days = JSON.parse(fs.readFileSync(file, 'utf8')).days || {}; }
    catch (e) {
      if (e.code !== 'ENOENT') { // unreadable file: keep it for inspection, never overwrite it
        console.warn(`usage: could not read counts (${e.code || 'bad JSON'})`);
        try { fs.renameSync(file, `${file}.bad-${now()}`); } catch { saved = false; }
      }
    }
  }
  const row = () => (days[day] ||= Object.fromEntries(FIELDS.map(f => [f, 0])));
  function roll() {
    const d = istDay(now());
    if (d === day) return;
    day = d; salt = crypto.randomBytes(32); ids = new Set();
  }
  roll();
  // Someone seen before a restart gets a new hash after it: flag that day.
  if (days[day]) { row().restarts = (row().restarts || 0) + 1; later(); }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ days }));
      fs.renameSync(file + '.tmp', file);
      saved = true;
    } catch (e) { if (saved) console.warn(`usage: counts not saved (${e.code})`); saved = false; }
  }
  function later() { if (file && !timer) { timer = setTimeout(flush, delay); timer.unref(); } }
  // True the first time this network does this kind of thing today.
  function first(kind, ip) {
    if (ids.size >= MAX_IDS) return false;
    const id = crypto.createHmac('sha256', salt).update(`${kind}|${network(ip)}`).digest('base64');
    if (ids.has(id)) return false;
    ids.add(id); return true;
  }
  const add = f => { row()[f] = (row()[f] || 0) + 1; };

  const events = {
    seen(ip) { if (first('visitor', ip)) add('visitors'); },
    page(ip, what) { events.seen(ip); if (first('user', ip)) add('users'); add(what); },
    api(ip) { if (first('api', ip)) add('api_callers'); add('api_checks'); },
    mcp(ip) { if (first('mcp', ip)) add('mcp_callers'); add('mcp_checks'); },
    vote(ip, useful) { if (first('vote', ip)) add(useful ? 'useful' : 'not_useful'); },
  };
  // Counting must never break a fact-check.
  function count(event, ...args) { try { roll(); events[event](...args); later(); } catch (e) { console.warn(`usage: ${e.message}`); } }
  function report() { roll(); return { today: day, saved, days: Object.entries(days).sort((a, b) => b[0].localeCompare(a[0])).map(([d, r]) => ({ day: d, ...r })) }; }
  return { count, report, flush };
}
module.exports = { createUsage, network, istDay };

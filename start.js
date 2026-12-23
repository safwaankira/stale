// Fly mounts volumes owned by root. Hand the folder to the unprivileged user,
// drop root for good, then start the server.
const fs = require('fs');
const NODE = 1000;
if (process.getuid && process.getuid() === 0) {
  const dir = process.env.USAGE_DIR;
  if (dir) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.chownSync(dir, NODE, NODE); }
    catch (e) { console.warn(`usage: can't prepare ${dir} (${e.code})`); }
  }
  process.setgroups([]); process.setgid(NODE); process.setuid(NODE);
}
require('./server').start();

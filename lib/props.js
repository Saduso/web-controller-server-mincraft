const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const file = () => path.join(cfg.serverDir, 'server.properties');

function read() {
  const text = fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8') : '';
  const out = {};
  text.split(/\r?\n/).forEach((l) => {
    if (!l || l.startsWith('#')) return;
    const i = l.indexOf('=');
    if (i > 0) out[l.slice(0, i)] = l.slice(i + 1);
  });
  return out;
}

// Met à jour uniquement les clés données, en gardant le reste du fichier tel quel
function write(updates) {
  const lines = fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8').split(/\r?\n/) : [];
  for (const [k, raw] of Object.entries(updates)) {
    const v = String(raw).replace(/[\r\n]/g, ' ');
    const idx = lines.findIndex((l) => l.startsWith(k + '='));
    if (idx >= 0) lines[idx] = `${k}=${v}`; else lines.push(`${k}=${v}`);
  }
  fs.mkdirSync(cfg.serverDir, { recursive: true });
  fs.writeFileSync(file(), lines.join('\n').replace(/\n*$/, '\n'));
}

module.exports = { read, write };

// panel.json (dans le dossier du serveur) : ce que le panel sait de l'installation
// { type: 'vanilla'|'paper'|'fabric'|'forge'|'neoforge', version, loader, java, mods: { 'fichier.jar': {title, projectId, ...} } }
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const file = () => path.join(cfg.serverDir, 'panel.json');

function read() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; }
}

function write(patch) {
  const next = { ...read(), ...patch };
  fs.mkdirSync(cfg.serverDir, { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file());
  return next;
}

function setMod(fileName, meta) {
  const s = read();
  write({ mods: { ...(s.mods || {}), [fileName]: meta } });
}

function removeMod(fileName) {
  const s = read();
  if (s.mods && s.mods[fileName]) {
    const mods = { ...s.mods };
    delete mods[fileName];
    write({ mods });
  }
}

module.exports = { read, write, setMod, removeMod };

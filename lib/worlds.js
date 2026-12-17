// Mondes et sauvegardes
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const archiver = require('archiver');
const cfg = require('./config');
const props = require('./props');
const {
  HttpError, safeName, safeFile, exists, sleep, dirSize, listZip, extractZip,
} = require('./util');

// Dossiers du serveur qui ne sont jamais des mondes
const RESERVED = new Set([
  'mods', 'plugins', 'config', 'libraries', 'logs', 'versions', 'crash-reports', 'cache',
  'defaultconfigs', 'datapacks', 'resourcepacks', 'world_backups', 'kubejs', 'scripts',
]);
const BACKUP_RE = /^(.+)_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-\d+)?)\.zip$/;

module.exports = (ctx) => {
  const { driver } = ctx;

  const worldName = () => props.read()['level-name'] || 'world';
  const dirOf = (name) => path.join(cfg.serverDir, name);

  function assertOffline() {
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant de faire ça', 409);
  }
  function checkWorldName(name) {
    safeName(name, 'Nom de monde');
    if (RESERVED.has(name.toLowerCase()) || name.startsWith('.')) throw new HttpError('Ce nom est réservé');
    return name;
  }

  // Un « monde » = son dossier + ses dimensions séparées (Paper : _nether, _the_end)
  async function groupDirs(name) {
    const out = [];
    for (const d of [name, `${name}_nether`, `${name}_the_end`]) {
      if (await exists(dirOf(d))) out.push(d);
    }
    return out;
  }

  async function list() {
    const entries = await fsp.readdir(cfg.serverDir, { withFileTypes: true }).catch(() => []);
    const dirs = entries.filter((e) => e.isDirectory() && !RESERVED.has(e.name.toLowerCase()) && !e.name.startsWith('.')).map((e) => e.name);
    const withLevel = [];
    for (const d of dirs) if (await exists(path.join(dirOf(d), 'level.dat'))) withLevel.push(d);

    const isDimension = (n) => /_(nether|the_end)$/.test(n) && withLevel.includes(n.replace(/_(nether|the_end)$/, ''));
    const active = worldName();
    const worlds = [];
    for (const name of withLevel.filter((n) => !isDimension(n))) {
      const group = await groupDirs(name);
      let size = 0;
      for (const g of group) size += await dirSize(dirOf(g));
      const st = await fsp.stat(path.join(dirOf(name), 'level.dat')).catch(() => null);
      worlds.push({ name, active: name === active, exists: true, size, modified: st ? st.mtimeMs : null, dimensions: group.length });
    }
    if (!worlds.some((w) => w.active)) {
      worlds.unshift({ name: active, active: true, exists: false, size: 0, modified: null, dimensions: 0 });
    }
    worlds.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    return { worlds, active, seed: props.read()['level-seed'] || '' };
  }

  async function activate(name, { create = false, seed } = {}) {
    assertOffline();
    checkWorldName(name);
    if (!create && !(await exists(path.join(dirOf(name), 'level.dat')))) throw new HttpError('Ce monde n\'existe pas');
    if (create && (await groupDirs(name)).length) throw new HttpError('Un monde porte déjà ce nom');
    const upd = { 'level-name': name };
    if (create) upd['level-seed'] = seed === undefined ? '' : String(seed);
    props.write(upd);
  }

  async function createBackup(world, report = () => {}) {
    checkWorldName(world);
    if (driver.status === 'starting' || driver.status === 'stopping') throw new HttpError('Attends que le serveur ait fini de démarrer / s\'arrêter', 409);
    const dirs = await groupDirs(world);
    if (!dirs.length) throw new HttpError('Ce monde n\'existe pas encore (lance le serveur une première fois)');

    await fsp.mkdir(cfg.backupDir, { recursive: true });
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
    // Deux sauvegardes dans la même seconde ne doivent jamais s'écraser : on ajoute un suffixe -2, -3...
    let file = `${world}_${stamp}.zip`;
    for (let n = 2; await exists(path.join(cfg.backupDir, file)); n += 1) file = `${world}_${stamp}-${n}.zip`;
    const dest = path.join(cfg.backupDir, file);

    // Serveur allumé : on fige les écritures le temps de la copie pour avoir une sauvegarde cohérente
    const live = driver.status === 'online';
    if (live) {
      try { driver.sendCommand('save-off'); driver.sendCommand('save-all flush'); } catch { /* ignoré */ }
      report(0, 'Sauvegarde du monde en cours…');
      await sleep(4000);
    }
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(dest);
        const zip = archiver('zip', { zlib: { level: 6 } });
        out.on('close', resolve);
        out.on('error', reject);
        zip.on('error', reject);
        zip.on('progress', (p) => { if (p.fs && p.fs.totalBytes) report(p.fs.processedBytes / p.fs.totalBytes, 'Compression…'); });
        zip.pipe(out);
        for (const dir of dirs) {
          zip.directory(dirOf(dir), dir, (entry) => (entry.name.endsWith('session.lock') ? false : entry));
        }
        zip.finalize();
      });
    } catch (e) {
      await fsp.rm(dest, { force: true });
      throw e;
    } finally {
      if (live) { try { driver.sendCommand('save-on'); } catch { /* ignoré */ } }
    }
    return file;
  }

  async function reset(name, { seed, backupFirst = true } = {}, report = () => {}) {
    assertOffline();
    checkWorldName(name);
    const dirs = await groupDirs(name);
    if (backupFirst && dirs.length) { report(0, 'Sauvegarde avant réinitialisation…'); await createBackup(name, (p) => report(p * 0.8)); }
    report(0.85, 'Suppression du monde…');
    for (const d of dirs) await fsp.rm(dirOf(d), { recursive: true, force: true });
    if (name === worldName() && seed !== undefined) props.write({ 'level-seed': String(seed) });
    return { message: `Monde « ${name} » réinitialisé : un nouveau monde sera généré au prochain démarrage` };
  }

  async function remove(name) {
    assertOffline();
    checkWorldName(name);
    if (name === worldName()) throw new HttpError('C\'est le monde actif : active un autre monde, ou utilise « Réinitialiser »');
    const dirs = await groupDirs(name);
    if (!dirs.length) throw new HttpError('Ce monde n\'existe pas');
    for (const d of dirs) await fsp.rm(dirOf(d), { recursive: true, force: true });
  }

  // Importe un zip de monde (level.dat à la racine du zip ou dans un seul dossier)
  async function importWorld(zipPath, name, report = () => {}) {
    assertOffline();
    checkWorldName(name);
    if ((await groupDirs(name)).length) throw new HttpError('Un monde porte déjà ce nom');
    const entries = await listZip(zipPath);
    const levels = entries.map((e) => e.name).filter((n) => /(^|\/)level\.dat$/.test(n));
    if (!levels.length) throw new HttpError('Ce zip ne contient pas de monde Minecraft (level.dat introuvable)');
    levels.sort((a, b) => a.split('/').length - b.split('/').length);
    const prefix = levels[0].slice(0, levels[0].length - 'level.dat'.length);
    if (prefix.split('/').filter(Boolean).length > 1) throw new HttpError('Le monde est trop profond dans le zip : mets le dossier du monde à la racine');
    report(0.1, 'Décompression…');
    const dest = dirOf(name);
    try {
      await extractZip(zipPath, dest, { map: (n) => (n.startsWith(prefix) ? n.slice(prefix.length) : null) });
    } catch (e) {
      await fsp.rm(dest, { recursive: true, force: true });
      throw e;
    }
    return { message: `Monde « ${name} » importé. Utilise « Activer » pour jouer dessus.` };
  }

  // ---------- Sauvegardes ----------
  async function listBackups() {
    const files = await fsp.readdir(cfg.backupDir).catch(() => []);
    const out = [];
    for (const f of files.filter((x) => x.endsWith('.zip'))) {
      const st = await fsp.stat(path.join(cfg.backupDir, f)).catch(() => null);
      if (!st) continue;
      const m = f.match(BACKUP_RE);
      out.push({ file: f, world: m ? m[1] : f.replace(/\.zip$/, ''), size: st.size, date: st.mtimeMs });
    }
    return out.sort((a, b) => b.date - a.date);
  }
  const backupPath = (file) => path.join(cfg.backupDir, safeFile(file, 'Nom de sauvegarde'));

  async function deleteBackup(file) {
    const p = backupPath(file);
    if (!(await exists(p))) throw new HttpError('Sauvegarde introuvable', 404);
    await fsp.rm(p);
  }

  async function restoreBackup(file, { backupFirst = true } = {}, report = () => {}) {
    assertOffline();
    const p = backupPath(file);
    if (!(await exists(p))) throw new HttpError('Sauvegarde introuvable', 404);
    const entries = await listZip(p);
    const tops = new Set();
    for (const e of entries) {
      const parts = e.name.split('/');
      if (parts.length < 2) throw new HttpError('Sauvegarde invalide (fichiers à la racine)');
      tops.add(parts[0]);
    }
    if (!tops.size) throw new HttpError('Sauvegarde vide');
    for (const t of tops) checkWorldName(t);

    const bases = [...tops].filter((t) => !/_(nether|the_end)$/.test(t) || !tops.has(t.replace(/_(nether|the_end)$/, '')));
    if (backupFirst) {
      for (const b of bases) {
        if ((await groupDirs(b)).length) { report(0.05, 'Sauvegarde de sécurité avant restauration…'); await createBackup(b, (x) => report(0.05 + x * 0.4)); }
      }
    }
    report(0.5, 'Suppression de l\'ancienne version du monde…');
    for (const t of tops) await fsp.rm(dirOf(t), { recursive: true, force: true });
    report(0.6, 'Restauration…');
    await extractZip(p, cfg.serverDir);
    return { message: `Sauvegarde restaurée (${[...tops].join(', ')})` };
  }

  return {
    worldName, assertOffline, checkWorldName, groupDirs, list, activate, createBackup, reset, remove,
    importWorld, listBackups, backupPath, deleteBackup, restoreBackup,
  };
};

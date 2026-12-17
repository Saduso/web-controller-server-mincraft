// Routes de l'API (toutes protégées par le login : voir server.js)
const crypto = require('crypto');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const cfg = require('./config');
const props = require('./props');
const tasks = require('./tasks');
const { HttpError, receiveUpload } = require('./util');

const EDITABLE = [
  'motd', 'max-players', 'difficulty', 'gamemode', 'pvp', 'white-list', 'online-mode', 'view-distance',
  'simulation-distance', 'spawn-protection', 'allow-flight', 'hardcore', 'force-gamemode',
  'enable-command-block', 'allow-nether', 'spawn-monsters', 'spawn-animals', 'level-seed',
];

module.exports = (app, ctx, wrap) => {
  const { driver, worlds, versions, mods, players } = ctx;
  const flag = (v) => v === true || v === '1' || v === 'true';

  // Les dépôts de simulation restent dans le dossier temporaire système, jamais dans le serveur.
  async function receive(req) {
    const dir = driver.dryRun ? os.tmpdir() : mods.tmpDir();
    const tmp = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.upload`);
    await receiveUpload(req, tmp, cfg.maxUploadBytes);
    return tmp;
  }
  const cleanup = (p) => fsp.rm(p, { force: true }).catch(() => {});

  // ----- Résumé (page d'accueil) -----
  app.get('/api/summary', wrap(async (req) => {
    const p = props.read();
    const s = versions.current();
    const w = await worlds.list();
    const active = w.worlds.find((x) => x.active);
    const backups = await worlds.listBackups();
    const m = await mods.list();
    const port = p['server-port'] || '25565';
    const host = cfg.publicAddress || req.hostname;
    return {
      state: driver.getState(),
      address: port === '25565' ? host : `${host}:${port}`,
      motd: p.motd || '',
      maxPlayers: parseInt(p['max-players'] || '20', 10),
      install: { type: s.type || null, version: s.version || null, loader: s.loader || null, modpack: s.modpack || null },
      world: active ? { name: active.name, size: active.size, exists: active.exists } : null,
      content: m.target ? { kind: m.target.kind, total: m.installed.length, enabled: m.installed.filter((x) => x.enabled).length } : null,
      backups: { count: backups.length, last: backups[0] ? backups[0].date : null },
    };
  }));

  // ----- Options -----
  app.get('/api/properties', wrap(() => ({ editable: EDITABLE, values: props.read() })));
  app.put('/api/properties', wrap((req) => {
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant de modifier les options', 409);
    const updates = (req.body || {}).values || {};
    const clean = {};
    for (const k of Object.keys(updates)) if (EDITABLE.includes(k)) clean[k] = updates[k];
    props.write(clean);
  }));

  // ----- Mondes -----
  app.get('/api/worlds', wrap(() => worlds.list()));
  app.post('/api/worlds/activate', wrap(async (req) => {
    const { name, create, seed } = req.body || {};
    await worlds.activate(name, { create: !!create, seed });
  }));
  app.post('/api/worlds/reset', wrap((req) => {
    const { name, seed, backupFirst } = req.body || {};
    worlds.assertOffline();
    worlds.checkWorldName(name);
    const id = tasks.start(`Réinitialisation de « ${name} »`, (report) => worlds.reset(name, { seed, backupFirst: backupFirst !== false }, report));
    return { taskId: id };
  }));
  app.post('/api/worlds/backup', wrap((req) => {
    const { name } = req.body || {};
    worlds.checkWorldName(name);
    const id = tasks.start(`Sauvegarde de « ${name} »`, async (report) => {
      const file = await worlds.createBackup(name, report);
      return { message: `Sauvegarde créée : ${file}` };
    });
    return { taskId: id };
  }));
  app.delete('/api/worlds/:name', wrap(async (req) => { await worlds.remove(req.params.name); }));
  app.put('/api/worlds/import', wrap(async (req) => {
    const name = String(req.query.name || '');
    worlds.assertOffline();
    worlds.checkWorldName(name);
    const tmp = await receive(req);
    try {
      const id = tasks.start(`Import du monde « ${name} »`, async (report) => {
        try { return await worlds.importWorld(tmp, name, report); } finally { await cleanup(tmp); }
      });
      return { taskId: id };
    } catch (e) { await cleanup(tmp); throw e; }
  }));

  // ----- Sauvegardes -----
  app.get('/api/backups', wrap(async () => ({ backups: await worlds.listBackups() })));
  app.get('/api/backups/:file/download', async (req, res) => {
    try {
      const p = worlds.backupPath(req.params.file);
      await fsp.access(p);
      res.download(p, req.params.file);
    } catch (e) { res.status(e.status || 404).json({ error: e.message || 'Introuvable' }); }
  });
  app.post('/api/backups/:file/restore', wrap((req) => {
    const file = req.params.file;
    worlds.backupPath(file);
    worlds.assertOffline();
    const backupFirst = (req.body || {}).backupFirst !== false;
    return { taskId: tasks.start(`Restauration de ${file}`, (report) => worlds.restoreBackup(file, { backupFirst }, report)) };
  }));
  app.delete('/api/backups/:file', wrap(async (req) => { await worlds.deleteBackup(req.params.file); }));

  // ----- Versions -----
  app.get('/api/install', wrap(async () => {
    const s = versions.current();
    return {
      current: { type: s.type || null, version: s.version || null, loader: s.loader || null, java: s.java || null, modpack: s.modpack || null },
      java: await versions.javaInfo(),
      types: versions.TYPES,
    };
  }));
  app.get('/api/versions/:type', wrap(async (req) => ({ versions: await versions.list(req.params.type, { snapshots: flag(req.query.snapshots) }) })));
  app.get('/api/versions/:type/:version/loaders', wrap(async (req) => ({
    loaders: await versions.loaders(req.params.type, req.params.version, { snapshots: flag(req.query.snapshots) }),
  })));
  app.post('/api/versions/install', wrap((req) => {
    const { type, version, loaderVersion, eula, backupFirst } = req.body || {};
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant de changer de version', 409);
    const label = `Installation de ${versions.TYPES[type] || type} ${version}`;
    return { taskId: tasks.start(label, (report) => versions.install(type, version, { eula: eula === true, backupFirst: !!backupFirst, loaderVersion }, report)) };
  }));

  // ----- Joueurs / whitelist / opérateurs -----
  app.get('/api/players', wrap(() => players.list()));
  app.put('/api/players/whitelist', wrap((req) => players.setWhitelistEnabled((req.body || {}).enabled)));
  app.post('/api/players/whitelist', wrap((req) => players.addWhitelist((req.body || {}).name)));
  app.delete('/api/players/whitelist/:name', wrap((req) => players.removeWhitelist(req.params.name)));
  app.post('/api/players/operators', wrap((req) => players.addOperator((req.body || {}).name)));
  app.delete('/api/players/operators/:name', wrap((req) => players.removeOperator(req.params.name)));

  // ----- Mods / plugins / modpacks -----
  app.get('/api/mods', wrap(() => mods.list()));
  app.get('/api/mods/search', wrap((req) => mods.search({
    q: req.query.q, kind: req.query.kind === 'modpack' ? 'modpack' : 'mod', index: req.query.index, offset: req.query.offset,
  })));
  app.post('/api/mods/install', wrap((req) => {
    const { projectId, kind, versionId, eula, clean } = req.body || {};
    if (kind === 'modpack') {
      if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant d\'installer un modpack', 409);
      return { taskId: tasks.start('Installation du modpack', (report) => mods.installModpack(projectId, { versionId, eula: eula === true, clean: clean !== false }, report)) };
    }
    return { taskId: tasks.start('Installation du mod', (report) => mods.installProject(projectId, { versionId }, report)) };
  }));
  app.post('/api/mods/toggle', wrap(async (req) => { await mods.toggle((req.body || {}).file); }));
  app.delete('/api/mods/:file', wrap(async (req) => { await mods.remove(req.params.file); }));
  app.put('/api/mods/upload', wrap(async (req) => {
    const filename = String(req.query.filename || '');
    if (!/\.(jar|zip|mrpack)$/i.test(filename)) throw new HttpError('Envoie un .jar, un .zip de mods ou un .mrpack');
    const opts = { eula: flag(req.query.eula), clean: req.query.clean !== '0' };
    if (/\.mrpack$/i.test(filename) && driver.status !== 'offline') throw new HttpError('Arrête le serveur avant d\'installer un modpack', 409);
    if (!/\.mrpack$/i.test(filename)) mods.needTarget(); // vérifie qu'un loader est installé avant de recevoir un gros fichier
    const tmp = await receive(req);
    try {
      const id = tasks.start(`Import de ${path.basename(filename)}`, async (report) => {
        try { return await mods.installUploaded(tmp, filename, opts, report); } finally { await cleanup(tmp); }
      });
      return { taskId: id };
    } catch (e) { await cleanup(tmp); throw e; }
  }));
};

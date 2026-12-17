// Tests d'intégration : lance le panel (mode simulation) contre un faux upstream.
// Usage : node test/run.js [dossier-temporaire]
const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const mock = require('./mock-upstream');
const { listZip } = require('../lib/util');

const PORT = 3222;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); pass += 1; console.log('  ✓', name); } catch (e) { fail += 1; console.log('  ✗', name, '\n      ', e.message.split('\n')[0]); }
}
const section = (s) => console.log(`\n${s}`);

(async () => {
  const root = fs.mkdtempSync(path.join(process.argv[2] || os.tmpdir(), 'mcpanel-test-'));
  const SERVER_DIR = path.join(root, 'mc');
  const BACKUP_DIR = path.join(root, 'bk');
  const fakeJava = path.join(root, 'java');
  fs.writeFileSync(fakeJava, `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
if (process.argv[2] === '-version') { process.stderr.write('openjdk version "21.0.1"\\n'); process.exit(0); }
if (process.argv.includes('--installServer')) {
  fs.writeFileSync(path.join(process.cwd(), 'run.sh'), '#!/bin/sh\\n');
  fs.writeFileSync(path.join(process.cwd(), 'run.bat'), '@echo off\\r\\n');
  process.exit(0);
}
process.exit(1);
`);
  fs.chmodSync(fakeJava, 0o755);
  const up = await mock.start(4100);
  const U = up.BASE;

  const child = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, SIMULATE: '1', ADMIN_PASSWORD: 'pw', PORT: String(PORT), SERVER_DIR, BACKUP_DIR,
      SIMULATE_INSTALLS: '0',
      JAVA_BIN: fakeJava,
      MOJANG_MANIFEST_URL: `${U}/mojang/manifest.json`, PAPER_API: `${U}/paper`, FABRIC_META: `${U}/fabric`,
      MOJANG_PROFILES_API: `${U}/profiles`,
      FORGE_PROMOTIONS_URL: `${U}/forge/promotions.json`, FORGE_MAVEN: U,
      NEOFORGE_METADATA_URL: `${U}/neoforge/maven-metadata.xml`, NEOFORGE_MAVEN: U,
      MODRINTH_API: `${U}/modrinth`, DOWNLOAD_HOSTS: '127.0.0.1',
    },
  });
  let panelLog = '';
  child.stdout.on('data', (d) => { panelLog += d; });
  child.stderr.on('data', (d) => { panelLog += d; });
  for (let i = 0; i < 50 && !panelLog.includes('Panel Minecraft'); i += 1) await sleep(100);

  // ---------- helpers ----------
  let cookie = '';
  async function api(method, p, body, raw) {
    const res = await fetch(BASE + p, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(raw ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    let json; try { json = JSON.parse(buf.toString()); } catch { /* pas du JSON */ }
    return { status: res.status, json, buf, headers: res.headers };
  }
  const tasks = new Map();
  let ws;
  async function waitTask(id, ms = 30000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const tk = tasks.get(id);
      if (tk && tk.status !== 'running') return tk;
      await sleep(80);
    }
    throw new Error(`timeout de la tâche ${id}`);
  }
  async function run(method, p, body, raw) {
    const r = await api(method, p, body, raw);
    assert.equal(r.status, 200, `HTTP ${r.status} ${r.buf.toString().slice(0, 200)}`);
    assert.ok(r.json && r.json.taskId, 'pas de taskId');
    return waitTask(r.json.taskId);
  }
  const ok = (tk) => assert.equal(tk.status, 'done', `tâche en échec : ${tk.error}`);
  const failed = (tk, re) => { assert.equal(tk.status, 'error', 'la tâche aurait dû échouer'); assert.match(tk.error, re); };
  const f = (...p) => path.join(SERVER_DIR, ...p);
  const ctrl = (q) => fetch(`${U}/__control?${q}`).then((r) => r.json());
  const last = () => fetch(`${U}/__last`).then((r) => r.json());
  const zip = (e) => mock.makeZip(e);
  const props = () => Object.fromEntries(fs.readFileSync(f('server.properties'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const state = () => JSON.parse(fs.readFileSync(f('panel.json'), 'utf8'));
  const waitStatus = async (s) => { for (let i = 0; i < 100; i += 1) { if ((await api('GET', '/api/status')).json.status === s) return; await sleep(100); } throw new Error(`statut ${s} jamais atteint`); };

  try {
    section('Connexion');
    await t('API refusée sans login', async () => assert.equal((await api('GET', '/api/summary')).status, 401));
    await t('login OK', async () => {
      const r = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
      assert.equal(r.status, 200);
      cookie = r.headers.get('set-cookie').split(';')[0];
    });
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: cookie } });
    ws.on('message', (m) => { const o = JSON.parse(m); if (o.task) tasks.set(o.task.id, o.task); });
    await new Promise((r) => ws.on('open', r));
    await t('résumé initial (rien installé)', async () => {
      const r = await api('GET', '/api/summary');
      assert.equal(r.status, 200);
      assert.equal(r.json.install.type, null);
      assert.equal(r.json.content, null);
      assert.equal(r.json.world.exists, false);
    });

    section('Versions');
    await t('liste Vanilla (releases seulement)', async () => {
      const r = await api('GET', '/api/versions/vanilla');
      assert.deepEqual(r.json.versions.map((v) => v.id), ['1.21.1', '1.20.4']);
    });
    await t('liste Vanilla avec snapshots', async () => {
      const r = await api('GET', '/api/versions/vanilla?snapshots=1');
      assert.deepEqual(r.json.versions.map((v) => v.id), ['24w40a', '1.21.1', '1.20.4']);
    });
    await t('liste Paper triée (sans pré-versions)', async () => {
      const r = await api('GET', '/api/versions/paper');
      assert.deepEqual(r.json.versions.map((v) => v.id), ['1.21.1', '1.21', '1.20.6', '1.20.4']);
    });
    await t('liste Paper avec pré-versions', async () => {
      const r = await api('GET', '/api/versions/paper?snapshots=1');
      assert.deepEqual(r.json.versions.map((v) => v.id).slice(0, 3), ['1.21.1', '1.21.1-rc1', '1.21']);
    });
    await t('liste Fabric (stables)', async () => {
      assert.deepEqual((await api('GET', '/api/versions/fabric')).json.versions.map((v) => v.id), ['1.21.1']);
    });
    await t('versions des loaders disponibles pour chaque version Minecraft', async () => {
      assert.deepEqual((await api('GET', '/api/versions/fabric/1.21.1/loaders')).json.loaders.map((v) => v.id), ['0.16.5', '0.16.0']);
      assert.deepEqual((await api('GET', '/api/versions/forge/1.21.1/loaders')).json.loaders, [
        { id: '52.0.0', label: '52.0.0 (recommandée)' },
        { id: '52.1.0', label: '52.1.0 (dernière)' },
      ]);
      assert.deepEqual((await api('GET', '/api/versions/neoforge/1.21.1/loaders')).json.loaders.map((v) => v.id), ['21.1.80', '21.1.79']);
    });
    await t('type inconnu refusé', async () => assert.equal((await api('GET', '/api/versions/unknown')).status, 400));
    await t('installation refusée sans EULA', async () => failed(await run('POST', '/api/versions/install', { type: 'vanilla', version: '1.21.1' }), /EULA/));
    await t('Vanilla 1.20.4 : pas de jar → erreur claire', async () => failed(await run('POST', '/api/versions/install', { type: 'vanilla', version: '1.20.4', eula: true }), /téléchargeable/));
    await t('Vanilla 1.21.1 : installé, SHA-1 vérifié, eula.txt écrit', async () => {
      ok(await run('POST', '/api/versions/install', { type: 'vanilla', version: '1.21.1', eula: true }));
      assert.ok(fs.readFileSync(f('server.jar')).toString().startsWith('VANILLA-1.21.1-'));
      assert.match(fs.readFileSync(f('eula.txt'), 'utf8'), /eula=true/);
      assert.equal(state().type, 'vanilla');
      assert.equal(state().java, 21);
    });
    await t('Vanilla : pas de mods possibles (message clair)', async () => {
      const r = await api('GET', '/api/mods/search?q=x');
      assert.equal(r.status, 400);
      assert.match(r.json.error, /Fabric/);
    });
    await t('version invalide refusée', async () => failed(await run('POST', '/api/versions/install', { type: 'fabric', version: '../../x', eula: true }), /invalide/));
    await t('Fabric 1.21.1 : loader stable le plus récent', async () => {
      ok(await run('POST', '/api/versions/install', { type: 'fabric', version: '1.21.1', eula: true }));
      assert.ok(fs.readFileSync(f('server.jar')).toString().startsWith('FABRIC-0.16.5-'));
      assert.equal(state().type, 'fabric');
      assert.equal(state().loader, '0.16.5');
    });

    section('Mods (Modrinth)');
    await t('cible = mods/ pour Fabric', async () => {
      const r = await api('GET', '/api/mods');
      assert.equal(r.json.target.kind, 'mods');
      assert.equal(r.json.target.mc, '1.21.1');
    });
    await t('recherche : bons filtres (loader, version, côté serveur)', async () => {
      const r = await api('GET', '/api/mods/search?q=lith');
      assert.equal(r.json.hits.length, 2);
      assert.equal(r.json.hits[0].title, 'Lithium');
      const l = await last();
      assert.equal(l.query, 'lith');
      assert.deepEqual(l.facets.slice(0, 3), [['project_type:mod'], ['categories:fabric'], ['versions:1.21.1']]);
      assert.deepEqual(l.facets[3], ['server_side:required', 'server_side:optional']);
    });
    await t('recherche : repli si l\'API refuse le filtre côté serveur', async () => {
      await ctrl('rejectServerSide=1');
      const r = await api('GET', '/api/mods/search?q=lith');
      assert.equal(r.status, 200);
      assert.equal(r.json.hits.length, 2);
      assert.ok(!JSON.stringify((await last()).facets).includes('server_side'));
      await ctrl('rejectServerSide=0');
    });
    await t('installation + dépendance requise (pas l\'optionnelle)', async () => {
      ok(await run('POST', '/api/mods/install', { projectId: 'LITHIUM1', kind: 'mod' }));
      assert.ok(fs.existsSync(f('mods', 'lithium-fabric-0.13.0+mc1.21.1.jar')));
      assert.ok(fs.existsSync(f('mods', 'fabric-api-0.100.jar')));
      const l = (await api('GET', '/api/mods')).json.installed;
      assert.deepEqual(l.map((x) => x.title), ['Fabric API', 'Lithium']);
    });
    await t('mise à jour : l\'ancienne version est remplacée', async () => {
      await ctrl('lithiumNew=1');
      ok(await run('POST', '/api/mods/install', { projectId: 'LITHIUM1', kind: 'mod' }));
      await ctrl('lithiumNew=0');
      assert.ok(fs.existsSync(f('mods', 'lithium-fabric-0.14.0.jar')));
      assert.ok(!fs.existsSync(f('mods', 'lithium-fabric-0.13.0+mc1.21.1.jar')));
      assert.equal((await api('GET', '/api/mods')).json.installed.length, 2);
    });
    await t('désactiver / réactiver un mod', async () => {
      assert.equal((await api('POST', '/api/mods/toggle', { file: 'fabric-api-0.100.jar' })).status, 200);
      assert.ok(fs.existsSync(f('mods', 'fabric-api-0.100.jar.disabled')));
      assert.equal((await api('GET', '/api/mods')).json.installed.find((x) => x.title === 'Fabric API').enabled, false);
      await api('POST', '/api/mods/toggle', { file: 'fabric-api-0.100.jar.disabled' });
      assert.ok(fs.existsSync(f('mods', 'fabric-api-0.100.jar')));
    });
    await t('suppression d\'un mod', async () => {
      assert.equal((await api('DELETE', '/api/mods/fabric-api-0.100.jar')).status, 200);
      assert.ok(!fs.existsSync(f('mods', 'fabric-api-0.100.jar')));
      assert.ok(!state().mods['fabric-api-0.100.jar']);
    });
    await t('chemin dangereux refusé (suppression / bascule)', async () => {
      assert.equal((await api('DELETE', '/api/mods/..%2Fpanel.json')).status, 400);
      assert.equal((await api('POST', '/api/mods/toggle', { file: '../panel.jar' })).status, 400);
      assert.ok(fs.existsSync(f('panel.json')));
    });
    await t('dépôt d\'un zip de mods : jars aplatis, le reste ignoré', async () => {
      const z = await zip({ 'mods/a-mod.jar': 'PKa', 'sub/dir/b-mod.jar': 'PKb', 'readme.txt': 'x', 'config/c.toml': 'x' });
      ok(await run('PUT', '/api/mods/upload?filename=pack.zip', null, z));
      assert.ok(fs.existsSync(f('mods', 'a-mod.jar')) && fs.existsSync(f('mods', 'b-mod.jar')));
      assert.ok(!fs.existsSync(f('mods', 'readme.txt')) && !fs.existsSync(f('mods', 'config')));
    });
    await t('dépôt d\'un .jar seul', async () => {
      ok(await run('PUT', '/api/mods/upload?filename=solo-mod.jar', null, Buffer.from('PKsolo')));
      assert.ok(fs.existsSync(f('mods', 'solo-mod.jar')));
    });
    await t('faux .jar (pas un zip) rejeté', async () => failed(await run('PUT', '/api/mods/upload?filename=fake.jar', null, Buffer.from('hello world')), /valide/));
    await t('zip sans jar rejeté', async () => failed(await run('PUT', '/api/mods/upload?filename=nothing.zip', null, await zip({ 'a.txt': 'x' })), /Aucun fichier \.jar/));
    await t('extension non gérée refusée tout de suite', async () => assert.equal((await api('PUT', '/api/mods/upload?filename=virus.exe', null, Buffer.from('x'))).status, 400));
    await t('aucun fichier temporaire ne traîne', async () => {
      const left = fs.existsSync(f('.panel-tmp')) ? fs.readdirSync(f('.panel-tmp')) : [];
      assert.deepEqual(left, []);
    });

    section('Modpacks (.mrpack)');
    fs.writeFileSync(f('server.properties'), 'motd=orig\nlevel-name=world\n');
    await t('recherche de modpacks', async () => {
      const r = await api('GET', '/api/mods/search?kind=modpack&q=pack');
      assert.equal(r.json.hits[0].title, 'My Pack');
      assert.deepEqual((await last()).facets[0], ['project_type:modpack']);
    });
    await t('modpack refusé sans EULA', async () => failed(await run('POST', '/api/mods/install', { projectId: 'PACK0001', kind: 'modpack' }), /EULA/));
    await t('installation d\'un modpack depuis Modrinth', async () => {
      ok(await run('POST', '/api/mods/install', { projectId: 'PACK0001', kind: 'modpack', eula: true, clean: true }));
      assert.deepEqual(fs.readdirSync(f('mods')).sort(), ['lithium-pack.jar']); // anciens mods nettoyés, mod « client uniquement » ignoré
      assert.ok(fs.existsSync(f('config', 'pack.toml')));
      assert.ok(fs.existsSync(f('config', 'server-only.txt')));
      assert.ok(!fs.existsSync(f('options.txt')), 'client-overrides ne doit pas être copié');
      assert.equal(props().motd, 'orig', 'server.properties du pack ne doit pas écraser le tien');
      assert.equal(state().loader, '0.16.0');
      assert.ok(fs.readFileSync(f('server.jar')).toString().startsWith('FABRIC-0.16.0-'));
      assert.equal(state().modpack.name, 'My Pack');
    });
    const evil = async (filesEntry) => {
      const idx = { ...up.index, files: [filesEntry] };
      const z = await zip({ 'modrinth.index.json': JSON.stringify(idx) });
      return run('PUT', '/api/mods/upload?filename=evil.mrpack&eula=1', null, z);
    };
    const goodHash = up.index.files[0].hashes;
    await t('modpack malveillant : chemin ../ refusé', async () => {
      failed(await evil({ path: '../evil.txt', hashes: goodHash, downloads: [`${U}/cdn/lithium-0.13.0.jar`] }), /Chemin invalide/);
      assert.ok(!fs.existsSync(path.join(root, 'evil.txt')));
    });
    await t('modpack malveillant : écrasement de server.properties refusé', async () => {
      failed(await evil({ path: 'server.properties', hashes: goodHash, downloads: [`${U}/cdn/lithium-0.13.0.jar`] }), /protégé/);
      assert.equal(props().motd, 'orig');
    });
    await t('modpack malveillant : hôte non autorisé refusé', async () => failed(await evil({ path: 'mods/x.jar', hashes: goodHash, downloads: ['https://evil.example.com/x.jar'] }), /autorisé/));
    await t('modpack malveillant : mauvaise somme de contrôle refusée', async () => {
      failed(await evil({ path: 'mods/bad.jar', hashes: { sha1: 'aa', sha512: 'bb' }, downloads: [`${U}/cdn/lithium-0.13.0.jar`] }), /contrôle/);
      assert.ok(!fs.existsSync(f('mods', 'bad.jar')) && !fs.existsSync(f('mods', 'bad.jar.part')));
    });
    await t('installation d\'un modpack Forge', async () => {
      const idx = { ...up.index, dependencies: { minecraft: '1.21.1', forge: '52.0.0' } };
      ok(await run('PUT', '/api/mods/upload?filename=forge.mrpack&eula=1', null, await zip({ 'modrinth.index.json': JSON.stringify(idx) })));
      assert.equal(state().type, 'forge');
      assert.equal(state().loader, '52.0.0');
      assert.equal((await api('GET', '/api/mods')).json.target.type, 'forge');
    });
    await t('installation Forge avec le loader explicitement choisi', async () => {
      ok(await run('POST', '/api/versions/install', { type: 'forge', version: '1.21.1', loaderVersion: '52.1.0', eula: true }));
      assert.equal(state().loader, '52.1.0');
      failed(await run('POST', '/api/versions/install', { type: 'forge', version: '1.21.1', loaderVersion: '52.9.9', eula: true }), /indisponible/);
    });
    await t('versions Forge et NeoForge + installation NeoForge', async () => {
      assert.deepEqual((await api('GET', '/api/versions/forge')).json.versions.map((v) => v.id), ['1.21.1', '1.20.1']);
      assert.deepEqual((await api('GET', '/api/versions/neoforge')).json.versions.map((v) => v.id), ['26.1', '1.21.1', '1.21', '1.20.4', '1.20.1']);
      ok(await run('POST', '/api/versions/install', { type: 'neoforge', version: '1.21.1', loaderVersion: '21.1.79', eula: true }));
      assert.equal(state().type, 'neoforge');
      assert.equal(state().loader, '21.1.79');
      assert.equal((await api('GET', '/api/mods')).json.target.type, 'neoforge');
      await api('GET', '/api/mods/search?q=lith');
      assert.deepEqual((await last()).facets[1], ['categories:neoforge']);
    });

    section('Mondes et sauvegardes');
    fs.mkdirSync(f('world', 'region'), { recursive: true });
    fs.mkdirSync(f('world_nether', 'DIM-1'), { recursive: true });
    fs.writeFileSync(f('world', 'level.dat'), 'LEVEL');
    fs.writeFileSync(f('world', 'region', 'r.0.0.mca'), Buffer.alloc(50000, 7));
    fs.writeFileSync(f('world', 'session.lock'), 'lock');
    fs.writeFileSync(f('world_nether', 'DIM-1', 'data.dat'), 'N');
    await t('liste : le monde actif avec ses dimensions', async () => {
      const r = (await api('GET', '/api/worlds')).json;
      assert.equal(r.active, 'world');
      assert.equal(r.worlds.length, 1);
      assert.equal(r.worlds[0].dimensions, 2);
      assert.ok(r.worlds[0].size >= 50000);
    });
    await t('sauvegarde : zip cohérent (sans session.lock)', async () => {
      ok(await run('POST', '/api/worlds/backup', { name: 'world' }));
      const b = (await api('GET', '/api/backups')).json.backups;
      assert.equal(b.length, 1);
      assert.equal(b[0].world, 'world');
      const names = (await listZip(path.join(BACKUP_DIR, b[0].file))).map((e) => e.name);
      assert.ok(names.includes('world/level.dat') && names.includes('world/region/r.0.0.mca'));
      assert.ok(names.some((n) => n.startsWith('world_nether/')));
      assert.ok(!names.some((n) => n.endsWith('session.lock')));
    });
    await t('téléchargement d\'une sauvegarde', async () => {
      const b = (await api('GET', '/api/backups')).json.backups[0];
      const r = await api('GET', `/api/backups/${encodeURIComponent(b.file)}/download`);
      assert.equal(r.status, 200);
      assert.equal(r.buf.subarray(0, 2).toString(), 'PK');
    });
    await t('nom de monde dangereux refusé', async () => {
      assert.equal((await api('POST', '/api/worlds/backup', { name: '../etc' })).status, 400);
      assert.equal((await api('POST', '/api/worlds/reset', { name: 'mods' })).status, 400);
    });
    await t('réinitialisation avec seed : sauvegarde auto + monde supprimé', async () => {
      ok(await run('POST', '/api/worlds/reset', { name: 'world', seed: '12345' }));
      assert.ok(!fs.existsSync(f('world')) && !fs.existsSync(f('world_nether')));
      assert.equal(props()['level-seed'], '12345');
      assert.equal((await api('GET', '/api/backups')).json.backups.length, 2);
      assert.equal((await api('GET', '/api/worlds')).json.worlds[0].exists, false);
    });
    await t('restauration d\'une sauvegarde', async () => {
      const b = (await api('GET', '/api/backups')).json.backups.at(-1);
      ok(await run('POST', `/api/backups/${encodeURIComponent(b.file)}/restore`, {}));
      assert.equal(fs.statSync(f('world', 'region', 'r.0.0.mca')).size, 50000);
      assert.ok(fs.existsSync(f('world_nether', 'DIM-1', 'data.dat')));
    });
    await t('créer un nouveau monde actif (avec seed)', async () => {
      assert.equal((await api('POST', '/api/worlds/activate', { name: 'Nouveau', create: true, seed: 'abc' })).status, 200);
      assert.equal(props()['level-name'], 'Nouveau');
      assert.equal(props()['level-seed'], 'abc');
    });
    await t('activer un monde inexistant refusé', async () => assert.equal((await api('POST', '/api/worlds/activate', { name: 'Fantome' })).status, 400));
    await t('suppression : monde inactif OK, monde actif refusé', async () => {
      assert.equal((await api('DELETE', '/api/worlds/world')).status, 200);
      assert.ok(!fs.existsSync(f('world')) && !fs.existsSync(f('world_nether')));
      assert.equal((await api('DELETE', '/api/worlds/Nouveau')).status, 400);
    });
    await t('import d\'un monde zippé (dossier racine retiré)', async () => {
      const z = await zip({ 'MyWorld/level.dat': 'x', 'MyWorld/region/r.0.0.mca': 'y' });
      ok(await run('PUT', '/api/worlds/import?name=Imported', null, z));
      assert.ok(fs.existsSync(f('Imported', 'level.dat')) && fs.existsSync(f('Imported', 'region', 'r.0.0.mca')));
      assert.ok((await api('GET', '/api/worlds')).json.worlds.some((w) => w.name === 'Imported'));
    });
    await t('import sans level.dat refusé', async () => failed(await run('PUT', '/api/worlds/import?name=Broken', null, await zip({ 'a.txt': 'x' })), /level\.dat/));
    await t('import sur un nom existant refusé', async () => failed(await run('PUT', '/api/worlds/import?name=Imported', null, await zip({ 'level.dat': 'x' })), /déjà/));
    await t('suppression de sauvegarde + traversée de chemin refusée', async () => {
      const b = (await api('GET', '/api/backups')).json.backups;
      assert.equal((await api('DELETE', `/api/backups/${encodeURIComponent(b[0].file)}`)).status, 200);
      assert.equal((await api('GET', '/api/backups')).json.backups.length, b.length - 1);
      assert.equal((await api('DELETE', '/api/backups/..%2Fpackage.json')).status, 400);
      assert.notEqual((await api('GET', '/api/backups/..%2F..%2Fetc%2Fpasswd/download')).status, 200);
    });

    section('Options');
    await t('modifier les options (clés non autorisées ignorées)', async () => {
      assert.equal((await api('PUT', '/api/properties', { values: { motd: 'Salut', 'server-port': '1', 'max-players': '8' } })).status, 200);
      assert.equal(props().motd, 'Salut');
      assert.equal(props()['max-players'], '8');
      assert.notEqual(props()['server-port'], '1');
      assert.equal(props()['level-name'], 'Nouveau', 'le reste du fichier est conservé');
    });

    section('Joueurs, whitelist et opérateurs');
    await t('whitelist et admins gérés hors ligne avec UUID Mojang', async () => {
      await api('PUT', '/api/properties', { values: { 'online-mode': 'true' } });
      assert.equal((await api('GET', '/api/players')).status, 200);
      assert.equal((await api('PUT', '/api/players/whitelist', { enabled: true })).status, 200);
      assert.equal(props()['white-list'], 'true');
      assert.equal((await api('POST', '/api/players/whitelist', { name: 'AliceOne' })).status, 200);
      assert.equal((await api('POST', '/api/players/operators', { name: 'AdminOne' })).status, 200);
      const current = (await api('GET', '/api/players')).json;
      assert.equal(current.whitelist.enabled, true);
      assert.match(current.whitelist.entries[0].uuid, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
      assert.equal(current.whitelist.entries[0].name, 'AliceOne');
      assert.equal(current.operators[0].name, 'AdminOne');
      assert.equal(current.operators[0].level, 4);
      assert.equal((await api('DELETE', '/api/players/whitelist/AliceOne')).status, 200);
      assert.equal((await api('DELETE', '/api/players/operators/AdminOne')).status, 200);
      assert.equal((await api('GET', '/api/players')).json.operators.length, 0);
    });
    await t('pseudo invalide refusé et UUID offline-mode généré', async () => {
      assert.equal((await api('POST', '/api/players/operators', { name: 'bad name' })).status, 400);
      await api('PUT', '/api/properties', { values: { 'online-mode': 'false' } });
      assert.equal((await api('POST', '/api/players/whitelist', { name: 'OfflineGuy' })).status, 200);
      const entry = (await api('GET', '/api/players')).json.whitelist.entries[0];
      const bytes = crypto.createHash('md5').update('OfflinePlayer:OfflineGuy').digest();
      bytes[6] = (bytes[6] & 0x0f) | 0x30;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = bytes.toString('hex');
      assert.equal(entry.uuid, `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
    });

    section('Paper (plugins)');
    await t('Paper : seul le build STABLE est utilisé', async () => {
      ok(await run('POST', '/api/versions/install', { type: 'paper', version: '1.21.1', eula: true, backupFirst: true }));
      assert.ok(fs.readFileSync(f('server.jar')).toString().startsWith('PAPER-1.21.1-4-'));
      assert.equal(state().type, 'paper');
    });
    await t('Paper sans build stable : erreur claire', async () => failed(await run('POST', '/api/versions/install', { type: 'paper', version: '1.20.6', eula: true }), /stable/));
    await t('cible = plugins/ et recherche adaptée', async () => {
      assert.equal((await api('GET', '/api/mods')).json.target.kind, 'plugins');
      await api('GET', '/api/mods/search?q=x');
      const l = await last();
      assert.deepEqual(l.facets[1], ['categories:paper', 'categories:spigot', 'categories:bukkit']);
      assert.ok(!JSON.stringify(l.facets).includes('server_side'));
      ok(await run('POST', '/api/mods/install', { projectId: 'LITHIUM1', kind: 'mod' }));
      assert.ok(fs.readdirSync(f('plugins')).some((n) => n.startsWith('lithium')));
    });

    section('Serveur allumé : garde-fous');
    await api('POST', '/api/worlds/activate', { name: 'Imported' });
    await t('démarrage (simulation) et joueurs actifs visibles dans l’API', async () => {
      assert.equal((await api('POST', '/api/start')).status, 200);
      await waitStatus('online');
      assert.deepEqual((await api('GET', '/api/players')).json.online, (await api('GET', '/api/status')).json.players);
    });
    await t('refusé quand le serveur tourne : reset, install, options, import, modpack', async () => {
      assert.equal((await api('POST', '/api/worlds/reset', { name: 'Imported' })).status, 409);
      assert.equal((await api('POST', '/api/versions/install', { type: 'paper', version: '1.21.1', eula: true })).status, 409);
      assert.equal((await api('PUT', '/api/properties', { values: { motd: 'x' } })).status, 409);
      assert.equal((await api('PUT', '/api/worlds/import?name=Autre', null, await zip({ 'level.dat': 'x' }))).status, 409);
      assert.equal((await api('POST', '/api/mods/install', { projectId: 'PACK0001', kind: 'modpack', eula: true })).status, 409);
    });
    await t('sauvegarde à chaud autorisée', async () => {
      ok(await run('POST', '/api/worlds/backup', { name: 'Imported' }));
      assert.ok((await api('GET', '/api/backups')).json.backups.some((b) => b.world === 'Imported'));
    });
    await t('une seule tâche à la fois', async () => {
      const a = await api('POST', '/api/worlds/backup', { name: 'Imported' });
      const b = await api('POST', '/api/worlds/backup', { name: 'Imported' });
      assert.equal(a.status, 200);
      assert.equal(b.status, 409);
      await waitTask(a.json.taskId);
    });
    await t('arrêt', async () => { await api('POST', '/api/stop'); await waitStatus('offline'); });
    await t('résumé final cohérent', async () => {
      const r = (await api('GET', '/api/summary')).json;
      assert.equal(r.install.type, 'paper');
      assert.equal(r.world.name, 'Imported');
      assert.equal(r.content.kind, 'plugins');
      assert.ok(r.backups.count >= 3);
      assert.equal(r.maxPlayers, 8);
    });
    await t('pas d\'erreur inattendue dans les logs du panel', async () => {
      const bad = panelLog.split('\n').filter((l) => /TypeError|ReferenceError|Unhandled|UnhandledPromise/.test(l));
      assert.deepEqual(bad, []);
    });
  } finally {
    if (ws) ws.close();
    child.kill();
    await up.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${pass} réussis, ${fail} en échec`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

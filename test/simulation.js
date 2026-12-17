// Vérifie que le mode simulation ne crée ni serveur, ni mods, ni modpack sur disque.
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mock = require('./mock-upstream');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-sim-'));
  process.env.SIMULATE = '1';
  delete process.env.SIMULATE_INSTALLS;
  process.env.SERVER_DIR = path.join(root, 'server');
  process.env.BACKUP_DIR = path.join(root, 'backups');

  try {
    const cfg = require('../lib/config');
    const Driver = require('../drivers/simulate');
    const driver = new Driver(cfg);
    const ctx = { cfg, driver };
    ctx.versions = require('../lib/versions')(ctx);
    ctx.mods = require('../lib/mods')(ctx);
    assert.equal(driver.dryRun, true);

    const installed = await ctx.versions.install('neoforge', '1.21.1', { eula: true, loaderVersion: '21.1.80' });
    assert.match(installed.message, /installé en simulation/);
    assert.deepEqual(ctx.versions.current(), {
      type: 'neoforge', version: '1.21.1', loader: '21.1.80', java: null,
      installedAt: ctx.versions.current().installedAt, modpack: null,
    });
    assert.equal(fs.existsSync(cfg.serverDir), false);

    const jar = path.join(root, 'demo.jar');
    fs.writeFileSync(jar, 'PKsimulated');
    await ctx.mods.installUploaded(jar, 'demo.jar');
    assert.equal(fs.existsSync(cfg.serverDir), false);
    let listing = await ctx.mods.list();
    assert.equal(listing.target.type, 'neoforge');
    assert.equal(listing.installed[0].file, 'demo.jar');
    assert.equal(listing.installed[0].title, 'demo');

    const pack = path.join(root, 'demo.mrpack');
    const packIndex = {
      game: 'minecraft',
      name: 'Pack démo',
      versionId: 'v1',
      dependencies: { minecraft: '1.21.1', neoforge: '21.1.80' },
      files: [{ path: 'mods/packmod.jar', env: { server: 'required' } }],
    };
    fs.writeFileSync(pack, await mock.makeZip({ 'modrinth.index.json': JSON.stringify(packIndex) }));
    await ctx.mods.installMrpackFile(pack, { eula: true, clean: true });
    assert.equal(fs.existsSync(cfg.serverDir), false);
    listing = await ctx.mods.list();
    assert.equal(ctx.versions.current().modpack.name, 'Pack démo');
    assert.deepEqual(listing.installed.map((item) => item.file), ['packmod.jar']);

    await ctx.mods.toggle('packmod.jar');
    assert.equal((await ctx.mods.list()).installed[0].enabled, false);
    await ctx.mods.remove('packmod.jar.disabled');
    assert.equal((await ctx.mods.list()).installed.length, 0);
    assert.equal(fs.existsSync(cfg.serverDir), false);
    console.log('Simulation : installations validées sans fichiers créés.');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });

// Test navigateur (Playwright) : parcourt les pages contre le panel en simulation + faux upstream.
// Usage : node test/ui.js [dossier-captures]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const mock = require('./mock-upstream');

const PORT = 3223;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv[2] || os.tmpdir();
let fails = 0;
const check = (name, cond, extra = '') => { if (cond) console.log('  ✓', name); else { fails += 1; console.log('  ✗', name, extra); } };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcui-'));
  const up = await mock.start(4101);
  const U = up.BASE;
  const child = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, SIMULATE: '1', ADMIN_PASSWORD: 'pw', PORT: String(PORT), SERVER_DIR: path.join(root, 'mc'), BACKUP_DIR: path.join(root, 'bk'),
      MOJANG_MANIFEST_URL: `${U}/mojang/manifest.json`, PAPER_API: `${U}/paper`, FABRIC_META: `${U}/fabric`, MODRINTH_API: `${U}/modrinth`, DOWNLOAD_HOSTS: '127.0.0.1' },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 50 && !log.includes('Panel Minecraft'); i += 1) await sleep(100);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/mc-heads|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  const shot = (n) => page.screenshot({ path: path.join(shots, `ui-${n}.png`) });
  const taskDone = async () => { await page.waitForSelector('#taskbar.done, #taskbar.error', { timeout: 20000 }); const cls = await page.getAttribute('#taskbar', 'class'); await page.click('#tbClose'); return cls.includes('done'); };

  try {
    console.log('Connexion');
    await page.goto(BASE);
    await page.fill('#pw', 'mauvais'); await page.click('#loginForm button');
    await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
    check('mauvais mot de passe affiché', /incorrect/.test(await page.textContent('#loginErr')));
    await page.fill('#pw', 'pw'); await page.click('#loginForm button');
    await page.waitForSelector('#app:not(.hidden)');
    await page.waitForSelector('#badge');
    check('accueil affiché avec la console', await page.isVisible('#console'));
    check('Démarrer désactivé : aucune version installée', await page.isDisabled('#btnStart'));
    check('avertissement « aucune version » + lien', /Aucune version/.test(await page.textContent('#warn')));
    await shot('home-empty');

    console.log('Versions');
    await page.click('#nav a[data-page=versions]');
    await page.waitForSelector('.vlist .item');
    check('liste Vanilla chargée', (await page.$$('.vlist .item')).length === 2);
    await page.click('[data-type=fabric]');
    await page.waitForFunction(() => document.querySelectorAll('.vlist .item').length === 1);
    await page.click('.vlist .item [data-install]');
    await page.waitForSelector('#dlg[open]');
    check('installer bloqué tant que l\'EULA n\'est pas cochée', await page.isDisabled('#dlgOk'));
    await page.check('#dlg input[name=eula]');
    check('EULA cochée : bouton actif', !(await page.isDisabled('#dlgOk')));
    await shot('versions-dialog');
    await page.uncheck('#dlg input[name=backupFirst]');
    await page.click('#dlgOk');
    check('installation Fabric réussie', await taskDone());
    await page.waitForSelector('#current .big-line');
    check('version actuelle mise à jour sans recharger', /Fabric 1\.21\.1/.test(await page.textContent('#current')));
    await shot('versions');

    console.log('Mods');
    await page.click('#nav a[data-page=mods]');
    await page.waitForSelector('#tabs');
    check('liste vide au départ', /Rien d'installé/.test(await page.textContent('#body')));
    await page.click('[data-tab=search]');
    await page.waitForSelector('#results .item');
    check('résultats de recherche affichés', (await page.$$('#results .item')).length === 2);
    await page.fill('#sform input[name=q]', 'lith'); await page.click('#sform button[type=submit]');
    await page.waitForSelector('#results .item');
    await page.click('#results .item[data-title=Lithium] [data-act=install]');
    check('installation du mod + dépendance', await taskDone());
    await page.click('[data-tab=installed]');
    await page.waitForSelector('.item[data-file]');
    check('2 mods installés (Lithium + Fabric API)', (await page.$$('.item[data-file]')).length === 2);
    await shot('mods-installed');
    await page.click('.item[data-file] [data-act=toggle]');
    await page.waitForSelector('.item.off');
    check('désactivation visible', (await page.$$('.item.off')).length === 1);
    await page.click('[data-tab=import]');
    const jar = path.join(root, 'custom-mod.jar'); fs.writeFileSync(jar, 'PKcustom');
    await page.setInputFiles('#uform input[type=file]', jar);
    await page.click('#uform button[type=submit]');
    check('dépôt d\'un .jar', await taskDone());
    await page.setInputFiles('#uform input[type=file]', path.join(root, 'custom-mod.jar'));
    const pack = path.join(root, 'p.mrpack'); fs.writeFileSync(pack, await mock.makeZip({ x: '1' }));
    await page.setInputFiles('#uform input[type=file]', pack);
    check('options EULA/clean affichées pour un .mrpack', await page.isVisible('#packOpts'));
    await page.click('[data-tab=modpack]');
    await page.waitForSelector('#results .item');
    check('recherche de modpacks', /My Pack/.test(await page.textContent('#results')));
    await shot('mods-modpacks');

    console.log('Mondes');
    const mc = path.join(root, 'mc');
    fs.mkdirSync(path.join(mc, 'world', 'region'), { recursive: true });
    fs.writeFileSync(path.join(mc, 'world', 'level.dat'), 'L');
    fs.writeFileSync(path.join(mc, 'world', 'region', 'r.mca'), Buffer.alloc(20000, 1));
    await page.click('#nav a[data-page=worlds]');
    await page.waitForSelector('#worlds .item');
    check('monde actif listé', /Actif/.test(await page.textContent('#worlds')));
    await page.click('#worlds [data-act=backup]');
    check('sauvegarde créée', await taskDone());
    await page.waitForSelector('#backups .item');
    check('sauvegarde listée automatiquement', (await page.$$('#backups .item')).length === 1);
    await page.click('#worlds [data-act=reset]');
    await page.waitForSelector('#dlg[open]');
    await shot('worlds-reset-dialog');
    await page.click('#dlgOk');
    check('réinitialisation (avec sauvegarde auto)', await taskDone());
    await page.waitForFunction(() => document.querySelectorAll('#backups .item').length === 2);
    check('monde supprimé du disque', !fs.existsSync(path.join(mc, 'world', 'level.dat')));
    await page.click('#backups .item >> nth=1 >> [data-act=restore]');
    await page.waitForSelector('#dlg[open]'); await page.click('#dlgOk');
    check('restauration', await taskDone());
    check('monde restauré sur le disque', fs.existsSync(path.join(mc, 'world', 'level.dat')));
    await shot('worlds');

    console.log('Options');
    await page.click('#nav a[data-page=options]');
    await page.waitForSelector('#opt-motd');
    await page.fill('#opt-motd', 'Salut <b>moi</b>');
    await page.selectOption('#opt-gamemode', 'creative');
    await page.click('#save');
    await page.waitForSelector('.toast.ok');
    check('options enregistrées', /motd=Salut <b>moi<\/b>/.test(fs.readFileSync(path.join(mc, 'server.properties'), 'utf8')));
    await shot('options');

    console.log('Accueil + serveur');
    await page.click('#nav a[data-page=home]');
    await page.waitForSelector('#stats .stat');
    check('résumé : version et monde', /Fabric 1\.21\.1/.test(await page.textContent('#stats')) && /world/.test(await page.textContent('#stats')));
    check('MOTD échappé (pas de HTML injecté)', (await page.$$('#summary b')).length === 0);
    await page.click('#btnStart');
    await page.waitForFunction(() => document.querySelector('#badge').textContent === 'En ligne', null, { timeout: 15000 });
    check('statut En ligne', true);
    await page.fill('#cmd', 'list'); await page.press('#cmd', 'Enter');
    await page.waitForFunction(() => /commande : list/.test(document.querySelector('#console').textContent));
    check('commande envoyée et visible dans la console', true);
    // la console survit à la navigation
    await page.click('#nav a[data-page=options]');
    check('options verrouillées serveur allumé', await page.isDisabled('#opt-motd'));
    await page.click('#nav a[data-page=home]');
    check('historique de la console conservé', /Starting minecraft server/.test(await page.textContent('#console')));
    await shot('home-online');
    await page.click('#btnStop');
    await page.waitForFunction(() => document.querySelector('#badge').textContent === 'Hors ligne', null, { timeout: 15000 });

    console.log('Mobile');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await page.waitForSelector('#badge');
    check('pas de défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await shot('mobile-home');
    await page.goto(`${BASE}/#/mods`);
    await page.waitForSelector('#tabs');
    check('pas de défilement horizontal (mods)', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await shot('mobile-mods');

    check('aucune erreur JS dans le navigateur', errors.length === 0, errors.join(' | '));
    check('aucune exception côté panel', !/TypeError|ReferenceError|Unhandled/.test(log), log.split('\n').filter((l) => /Error/.test(l)).join(' | '));
  } catch (e) {
    fails += 1;
    console.log('  ✗ ÉCHEC INATTENDU :', e.message.split('\n')[0]);
    await shot('failure').catch(() => {});
    console.log('  erreurs navigateur :', errors);
  } finally {
    await browser.close(); child.kill(); await up.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(fails ? `\n${fails} échec(s)` : '\nTout est OK');
  process.exit(fails ? 1 : 0);
})();

// Mods / plugins / modpacks : recherche et installation via Modrinth, ou dépôt de fichiers (.jar, .zip de mods, .mrpack)
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const cfg = require('./config');
const state = require('./state');
const {
  HttpError, safeFile, resolveInside, exists, fetchJson, download, readZipText, listZip, extractZip, pool,
} = require('./util');

const enc = encodeURIComponent;
const ID_RE = /^[A-Za-z0-9_\-]{2,64}$/;
const PROTECTED_ROOT = new Set(['server.properties', 'eula.txt', 'panel.json']);

module.exports = (ctx) => {
  const { driver } = ctx;
  const api = () => cfg.api.modrinth;

  // Dossier et loaders selon la version installée
  function target() {
    const s = ctx.versions.current();
    if (['fabric', 'forge', 'neoforge'].includes(s.type)) return { kind: 'mods', dir: 'mods', loaders: [s.type], mc: s.version };
    if (s.type === 'paper') return { kind: 'plugins', dir: 'plugins', loaders: ['paper', 'spigot', 'bukkit'], mc: s.version };
    return null;
  }
  const needTarget = () => {
    const t = target();
    if (!t) throw new HttpError('Installe d\'abord Fabric, Forge ou NeoForge (mods), ou Paper (plugins) dans la page Versions : le serveur Vanilla ne gère pas les mods');
    return t;
  };
  const baseName = (f) => f.replace(/\.disabled$/, '');
  const tmpDir = () => path.join(cfg.serverDir, '.panel-tmp');

  // ---------- Fichiers installés ----------
  async function list() {
    const t = target();
    if (!t) return { target: null, installed: [] };
    if (driver.dryRun) {
      const installed = driver.getSimulatedMods().sort((a, b) => a.title.localeCompare(b.title));
      return { target: { kind: t.kind, mc: t.mc, type: ctx.versions.current().type }, installed };
    }
    const dir = path.join(cfg.serverDir, t.dir);
    const files = await fsp.readdir(dir).catch(() => []);
    const meta = state.read().mods || {};
    const installed = [];
    for (const f of files) {
      const enabled = f.endsWith('.jar');
      if (!enabled && !f.endsWith('.jar.disabled')) continue;
      const st = await fsp.stat(path.join(dir, f)).catch(() => null);
      if (!st) continue;
      const base = baseName(f);
      const m = meta[base] || {};
      installed.push({
        file: f, enabled, size: st.size, title: m.title || base.replace(/\.jar$/, ''),
        icon: m.icon || null, version: m.version || null, projectId: m.projectId || null,
      });
    }
    installed.sort((a, b) => a.title.localeCompare(b.title));
    return { target: { kind: t.kind, mc: t.mc, type: state.read().type }, installed };
  }

  function checkFile(file) {
    safeFile(file);
    if (!/\.jar(\.disabled)?$/.test(file)) throw new HttpError('Fichier invalide');
    return file;
  }

  async function toggle(file) {
    const t = needTarget();
    checkFile(file);
    if (driver.dryRun) return driver.toggleSimulatedMod(file);
    const dir = path.join(cfg.serverDir, t.dir);
    const from = path.join(dir, file);
    if (!(await exists(from))) throw new HttpError('Fichier introuvable', 404);
    const to = file.endsWith('.disabled') ? from.slice(0, -'.disabled'.length) : `${from}.disabled`;
    await fsp.rename(from, to);
  }

  async function remove(file) {
    const t = needTarget();
    checkFile(file);
    if (driver.dryRun) return driver.removeSimulatedMod(file);
    await fsp.rm(path.join(cfg.serverDir, t.dir, file), { force: true });
    state.removeMod(baseName(file));
  }

  // ---------- Recherche Modrinth ----------
  async function runSearch(q, facets, index, offset) {
    const url = `${api()}/search?query=${enc(q)}&facets=${enc(JSON.stringify(facets))}&index=${enc(index)}&limit=20&offset=${offset}`;
    return fetchJson(url);
  }

  async function search({ q = '', kind = 'mod', index = 'relevance', offset = 0 } = {}) {
    if (!['relevance', 'downloads', 'follows', 'newest', 'updated'].includes(index)) index = 'relevance';
    offset = Math.max(0, parseInt(offset, 10) || 0);
    q = String(q).slice(0, 100);
    let facets;
    let serverFacet = null;
    if (kind === 'modpack') {
      facets = [['project_type:modpack'], ['categories:fabric', 'categories:forge', 'categories:neoforge']];
      serverFacet = ['server_side:required', 'server_side:optional'];
    } else {
      const t = needTarget();
      facets = [['project_type:mod'], t.loaders.map((l) => `categories:${l}`), [`versions:${t.mc}`]];
      if (t.kind === 'mods') serverFacet = ['server_side:required', 'server_side:optional']; // on masque les mods « client uniquement »
    }
    let data;
    try {
      data = await runSearch(q, serverFacet ? [...facets, serverFacet] : facets, index, offset);
    } catch (e) {
      if (!serverFacet) throw e;
      data = await runSearch(q, facets, index, offset); // au cas où le filtre serveur serait refusé par l'API
    }
    return {
      total: data.total_hits || 0,
      offset,
      hits: (data.hits || []).map((h) => ({
        id: h.project_id, slug: h.slug, title: h.title, description: h.description,
        icon: h.icon_url || null, downloads: h.downloads || 0, author: h.author || '',
        categories: h.display_categories || h.categories || [],
      })),
    };
  }

  // ---------- Installation depuis Modrinth ----------
  async function resolveVersion(projectId, { loaders, mc } = {}) {
    const params = [];
    if (loaders) params.push(`loaders=${enc(JSON.stringify(loaders))}`);
    if (mc) params.push(`game_versions=${enc(JSON.stringify([mc]))}`);
    const versions = await fetchJson(`${api()}/project/${enc(projectId)}/version${params.length ? `?${params.join('&')}` : ''}`);
    const v = versions.find((x) => x.version_type === 'release') || versions[0];
    if (!v) throw new HttpError('Aucune version compatible avec ton serveur');
    return v;
  }
  const pickFile = (v, ext) => {
    const files = (v.files || []).filter((f) => f.filename && f.filename.toLowerCase().endsWith(ext));
    return files.find((f) => f.primary) || files[0];
  };

  function isInstalled(projectId) {
    if (driver.dryRun) return driver.getSimulatedMods().some((mod) => mod.projectId === projectId);
    const mods = state.read().mods || {};
    return Object.values(mods).some((m) => m.projectId === projectId);
  }

  async function installOne(projectId, t, seen, depth, versionId) {
    if (seen.has(projectId)) return [];
    seen.add(projectId);
    const v = versionId ? await fetchJson(`${api()}/version/${enc(versionId)}`) : await resolveVersion(projectId, { loaders: t.loaders, mc: t.mc });
    const file = pickFile(v, '.jar');
    if (!file) throw new HttpError('Cette version ne contient pas de fichier .jar');
    const filename = safeFile(file.filename);
    const dir = path.join(cfg.serverDir, t.dir);

    // Mise à jour : on retire l'ancienne version du même mod
    const meta = driver.dryRun
      ? Object.fromEntries(driver.getSimulatedMods().map((mod) => [mod.file, mod]))
      : state.read().mods || {};
    for (const [f, m] of Object.entries(meta)) {
      if (m.projectId === v.project_id && f !== filename) {
        if (driver.dryRun) driver.removeSimulatedMod(f);
        else {
          await fsp.rm(path.join(dir, f), { force: true });
          await fsp.rm(path.join(dir, `${f}.disabled`), { force: true });
          state.removeMod(f);
        }
      }
    }
    if (!driver.dryRun) {
      await download(file.url, path.join(dir, filename), {
        hosts: cfg.downloadHosts, sha512: file.hashes && file.hashes.sha512, sha1: file.hashes && file.hashes.sha1,
      });
    }
    const proj = await fetchJson(`${api()}/project/${enc(v.project_id)}`).catch(() => ({}));
    const title = proj.title || filename.replace(/\.jar$/, '');
    const metadata = { projectId: v.project_id, versionId: v.id, title, icon: proj.icon_url || null, version: v.version_number };
    if (driver.dryRun) driver.addSimulatedMod({ file: filename, ...metadata });
    else state.setMod(filename, metadata);
    const installed = [{ title, file: filename }];

    if (depth < 3) {
      for (const d of v.dependencies || []) {
        if (d.dependency_type !== 'required') continue;
        let pid = d.project_id;
        if (!pid && d.version_id) pid = (await fetchJson(`${api()}/version/${enc(d.version_id)}`).catch(() => ({}))).project_id;
        if (!pid || isInstalled(pid)) continue;
        try {
          installed.push(...(await installOne(pid, t, seen, depth + 1, d.version_id)));
        } catch (e) {
          installed.push({ title: pid, error: e.message });
        }
      }
    }
    return installed;
  }

  async function installProject(projectId, { versionId } = {}, report = () => {}) {
    if (!ID_RE.test(String(projectId))) throw new HttpError('Identifiant de projet invalide');
    const t = needTarget();
    report(0.1, 'Recherche de la version compatible…');
    const installed = await installOne(projectId, t, new Set(), 0, versionId);
    const ok = installed.filter((i) => !i.error);
    const ko = installed.filter((i) => i.error);
    let message = `${ok.map((i) => i.title).join(', ')} installé${ok.length > 1 ? 's' : ''}`;
    if (ko.length) message += ` (échec : ${ko.map((i) => `${i.title} - ${i.error}`).join(' ; ')})`;
    return { message: driver.dryRun
      ? `${message} en simulation (aucun fichier téléchargé ou modifié).`
      : `${message}. Redémarre le serveur pour l'appliquer.` };
  }

  // ---------- Modpacks (.mrpack) ----------
  function safeRel(p) {
    if (typeof p !== 'string' || p.includes('\\') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new HttpError(`Chemin invalide dans le modpack : ${p}`);
    const norm = path.posix.normalize(p);
    if (norm === '.' || norm.startsWith('..')) throw new HttpError(`Chemin invalide dans le modpack : ${p}`);
    return norm;
  }

  async function installMrpackFile(file, { eula, clean = true } = {}, report = () => {}) {
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant d\'installer un modpack', 409);
    if (eula !== true) throw new HttpError('Tu dois accepter l\'EULA de Minecraft pour installer un modpack (il installe aussi le serveur)');
    report(0.02, 'Lecture du modpack…');
    const txt = await readZipText(file, 'modrinth.index.json');
    if (!txt) throw new HttpError('Ce n\'est pas un modpack Modrinth (.mrpack) : modrinth.index.json est introuvable');
    let index;
    try { index = JSON.parse(txt); } catch { throw new HttpError('modrinth.index.json est illisible'); }
    if (index.game !== 'minecraft' || !Array.isArray(index.files) || !index.dependencies || !index.dependencies.minecraft) {
      throw new HttpError('Modpack invalide ou non Minecraft');
    }
    const deps = index.dependencies;
    const loaderKeys = { 'fabric-loader': 'fabric', forge: 'forge', neoforge: 'neoforge' };
    const loaderKey = Object.keys(loaderKeys).find((key) => deps[key]);
    const loaderType = loaderKey && loaderKeys[loaderKey];
    if (!loaderType) {
      const otherLoader = Object.keys(deps).find((key) => key !== 'minecraft');
      throw new HttpError(otherLoader
        ? `Ce modpack utilise ${otherLoader} : ce chargeur n'est pas encore géré.`
        : 'Ce modpack n\'a pas de chargeur de mods : rien à installer');
    }

    if (driver.dryRun) {
      if (clean) driver.clearSimulatedMods();
      await ctx.versions.install(loaderType, deps.minecraft, { eula: true, loaderVersion: deps[loaderKey] }, report);
      const current = ctx.versions.current();
      driver.setInstallation({ ...current, modpack: { name: index.name || 'Modpack', version: index.versionId || null } });
      for (const f of index.files.filter((item) => !(item.env && item.env.server === 'unsupported'))) {
        const rel = safeRel(f.path);
        if (PROTECTED_ROOT.has(rel) || rel === cfg.jar) throw new HttpError(`Le modpack essaie d'écraser un fichier protégé : ${rel}`);
        const mod = rel.match(/^mods\/([^/]+\.jar)$/);
        if (mod) driver.addSimulatedMod({ file: mod[1], title: mod[1].replace(/\.jar$/, ''), modpack: index.name || true });
      }
      return { message: `Modpack « ${index.name || 'sans nom'} » simulé (${index.files.length} fichiers, aucun téléchargement ou fichier modifié).` };
    }

    if (clean) {
      const dir = path.join(cfg.serverDir, 'mods');
      for (const f of await fsp.readdir(dir).catch(() => [])) {
        if (/\.jar(\.disabled)?$/.test(f)) await fsp.rm(path.join(dir, f), { force: true });
      }
      state.write({ mods: {} });
    }

    const loaderName = loaderType === 'neoforge' ? 'NeoForge' : loaderType[0].toUpperCase() + loaderType.slice(1);
    report(0.05, `Installation de ${loaderName} pour Minecraft ${deps.minecraft}…`);
    await ctx.versions.install(loaderType, deps.minecraft, { eula: true, loaderVersion: deps[loaderKey] }, (p, m) => report(0.05 + p * 0.2, m));

    const files = index.files.filter((f) => !(f.env && f.env.server === 'unsupported'));
    let done = 0;
    await pool(files, 4, async (f) => {
      const rel = safeRel(f.path);
      if (PROTECTED_ROOT.has(rel) || rel === cfg.jar) throw new HttpError(`Le modpack essaie d'écraser un fichier protégé : ${rel}`);
      const dest = resolveInside(cfg.serverDir, rel);
      const url = (f.downloads || []).find((u) => { try { return cfg.downloadHosts.includes(new URL(u).hostname); } catch { return false; } });
      if (!url) throw new HttpError(`Aucun lien de téléchargement autorisé pour ${rel}`);
      const h = f.hashes || {};
      if (!h.sha512 && !h.sha1) throw new HttpError(`Pas de somme de contrôle pour ${rel} : refusé`);
      await download(url, dest, { hosts: cfg.downloadHosts, sha512: h.sha512, sha1: h.sha1 });
      const m = rel.match(/^mods\/([^/]+\.jar)$/);
      if (m) state.setMod(m[1], { title: m[1].replace(/\.jar$/, ''), modpack: index.name || true });
      done += 1;
      report(0.25 + 0.65 * (done / files.length), `Téléchargement des mods : ${done}/${files.length}`);
    });

    report(0.92, 'Copie de la configuration du modpack…');
    for (const pre of ['overrides/', 'server-overrides/']) {
      await extractZip(file, cfg.serverDir, {
        map: (n) => {
          if (!n.startsWith(pre)) return null;
          const rel = n.slice(pre.length);
          return !rel || PROTECTED_ROOT.has(rel) || rel === cfg.jar ? null : rel;
        },
      });
    }
    state.write({ modpack: { name: index.name || 'Modpack', version: index.versionId || null } });
    return { message: `Modpack « ${index.name || 'sans nom'} » installé (${files.length} fichiers). Tu peux démarrer le serveur.` };
  }

  async function installModpack(projectId, { versionId, eula, clean = true } = {}, report = () => {}) {
    if (!ID_RE.test(String(projectId))) throw new HttpError('Identifiant de projet invalide');
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant d\'installer un modpack', 409);
    if (eula !== true) throw new HttpError('Tu dois accepter l\'EULA de Minecraft pour installer un modpack (il installe aussi le serveur)');
    if (driver.dryRun) {
      const current = ctx.versions.current();
      const type = ['fabric', 'forge', 'neoforge'].includes(current.type) ? current.type : 'fabric';
      driver.setInstallation({
        type,
        version: current.version || 'simulation',
        loader: current.loader || 'simulation',
        java: null,
        installedAt: Date.now(),
        modpack: { name: projectId, version: versionId || null },
      });
      if (clean) driver.clearSimulatedMods();
      return { message: `Modpack ${projectId} simulé (aucun téléchargement ou fichier modifié).` };
    }
    report(0.01, 'Recherche de la version du modpack…');
    const v = versionId ? await fetchJson(`${api()}/version/${enc(versionId)}`) : await resolveVersion(projectId, { loaders: ['fabric', 'forge', 'neoforge'] });
    const file = pickFile(v, '.mrpack');
    if (!file) throw new HttpError('Fichier .mrpack introuvable pour cette version');
    const tmp = path.join(tmpDir(), `modpack-${Date.now()}.mrpack`);
    try {
      await download(file.url, tmp, {
        hosts: cfg.downloadHosts, sha512: file.hashes && file.hashes.sha512, sha1: file.hashes && file.hashes.sha1,
        onProgress: (p) => report(0.01 + p * 0.09, 'Téléchargement du modpack…'),
      });
      return await installMrpackFile(tmp, { eula, clean }, (p, m) => report(0.1 + p * 0.9, m));
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  // ---------- Dépôt de fichiers ----------
  async function installUploaded(tmpPath, filename, { eula, clean } = {}, report = () => {}) {
    const lower = String(filename).toLowerCase();
    if (lower.endsWith('.mrpack')) return installMrpackFile(tmpPath, { eula, clean }, report);

    const head = Buffer.alloc(2);
    const fd = await fsp.open(tmpPath, 'r');
    try { await fd.read(head, 0, 2, 0); } finally { await fd.close(); }
    if (head.toString() !== 'PK') throw new HttpError('Ce fichier n\'est pas un .jar / .zip valide');

    if (lower.endsWith('.jar')) {
      const t = needTarget();
      const name = safeFile(path.basename(filename));
      if (driver.dryRun) {
        driver.addSimulatedMod({ file: name, title: name.replace(/\.jar$/i, '') });
        return { message: `${name} ajouté en simulation (aucun fichier modifié).` };
      }
      await fsp.mkdir(path.join(cfg.serverDir, t.dir), { recursive: true });
      await fsp.rename(tmpPath, path.join(cfg.serverDir, t.dir, name));
      return { message: `${name} ajouté. Redémarre le serveur pour l'appliquer.` };
    }
    if (lower.endsWith('.zip')) {
      const t = needTarget();
      const entries = await listZip(tmpPath);
      if (entries.some((e) => e.name === 'modrinth.index.json')) return installMrpackFile(tmpPath, { eula, clean }, report);
      const jars = entries.filter((e) => /\.jar$/i.test(e.name) && !e.name.endsWith('/'));
      if (!jars.length) throw new HttpError('Aucun fichier .jar dans ce zip');
      if (driver.dryRun) {
        const names = new Set();
        for (const entry of jars) {
          const base = path.basename(entry.name);
          if (/^[A-Za-z0-9][A-Za-z0-9 _.+()\[\]~\-]{0,150}$/.test(base) && !base.includes('..')) {
            names.add(base);
            driver.addSimulatedMod({ file: base, title: base.replace(/\.jar$/i, '') });
          }
        }
        return { message: `${names.size} fichier${names.size > 1 ? 's' : ''} simulé${names.size > 1 ? 's' : ''} (aucun fichier modifié).` };
      }
      report(0.2, 'Décompression des mods…');
      const dir = path.join(cfg.serverDir, t.dir);
      const n = await extractZip(tmpPath, dir, {
        map: (name) => {
          if (!/\.jar$/i.test(name)) return null;
          const b = path.basename(name);
          return /^[A-Za-z0-9][A-Za-z0-9 _.+()\[\]~\-]{0,150}$/.test(b) && !b.includes('..') ? b : null;
        },
      });
      return { message: `${n} fichier${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''} dans ${t.dir}/. Redémarre le serveur pour l'appliquer.` };
    }
    throw new HttpError('Format non géré : envoie un .jar, un .zip de mods ou un .mrpack');
  }

  return { target, needTarget, list, toggle, remove, search, installProject, installModpack, installMrpackFile, installUploaded, tmpDir };
};

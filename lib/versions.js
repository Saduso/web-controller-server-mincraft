// Versions disponibles et installation des serveurs : Vanilla, Paper, Fabric, Forge et NeoForge
const fsp = require('fs').promises;
const path = require('path');
const { execFile } = require('child_process');
const cfg = require('./config');
const state = require('./state');
const { HttpError, fetchJson, fetchText, download } = require('./util');

const TYPES = {
  vanilla: 'Vanilla',
  paper: 'Paper',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
};
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._\-+ ]{0,40}$/;
const enc = encodeURIComponent;
const mavenHost = (base) => new URL(base).hostname;

const cache = new Map();
async function cached(key, fn, ttl = 5 * 60 * 1000) {
  const c = cache.get(key);
  if (c && c.t > Date.now()) return c.v;
  const v = await fn();
  cache.set(key, { v, t: Date.now() + ttl });
  return v;
}

// Tri décroissant : 1.21.10 > 1.21.9, et une release passe avant ses pré-versions (1.21-rc1)
function cmpVersion(a, b) {
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = parseInt(pa[i] ?? '0', 10) || 0;
    const y = parseInt(pb[i] ?? '0', 10) || 0;
    if (x !== y) return y - x;
  }
  const sa = a.includes('-');
  const sb = b.includes('-');
  if (sa !== sb) return sa ? 1 : -1;
  return a < b ? 1 : -1;
}

module.exports = (ctx) => {
  const { driver } = ctx;

  async function list(type, { snapshots = false } = {}) {
    if (type === 'vanilla') {
      const m = await cached('mojang', () => fetchJson(cfg.api.mojang));
      return m.versions
        .filter((v) => v.type === 'release' || (snapshots && v.type === 'snapshot'))
        .map((v) => ({ id: v.id, type: v.type, date: v.releaseTime }));
    }
    if (type === 'paper') {
      const p = await cached('paper', () => fetchJson(`${cfg.api.paper}/projects/paper`));
      const raw = Array.isArray(p.versions) ? p.versions : Object.values(p.versions || {}).flat();
      return [...new Set(raw)]
        .filter((v) => snapshots || !v.includes('-'))
        .sort(cmpVersion)
        .map((id) => ({ id, type: id.includes('-') ? 'snapshot' : 'release' }));
    }
    if (type === 'fabric') {
      const g = await cached('fabric-game', () => fetchJson(`${cfg.api.fabric}/versions/game`));
      return g.filter((v) => snapshots || v.stable).map((v) => ({ id: v.version, type: v.stable ? 'release' : 'snapshot' }));
    }
    if (type === 'forge') {
      const data = await cached('forge-promotions', () => fetchJson(cfg.api.forgePromotions));
      const versions = new Set(Object.keys(data.promos || {}).map((key) => key.replace(/-(?:recommended|latest)$/, '')));
      return [...versions].sort(cmpVersion).map((id) => ({ id, type: 'release' }));
    }
    if (type === 'neoforge') {
      const xml = await cached('neoforge-metadata', () => fetchText(cfg.api.neoforgeMetadata));
      const versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
        .map((m) => m[1])
        .filter((id) => snapshots || !/[-+](?:alpha|beta|rc)/i.test(id));
      return [...new Set(versions)]
        .map((id) => neoMinecraftVersion(id))
        .filter(Boolean)
        .filter((id, i, all) => all.indexOf(id) === i)
        .sort(cmpVersion)
        .map((id) => ({ id, type: 'release' }));
    }
    throw new HttpError('Type de serveur inconnu');
  }

  async function loaders(type, version, { snapshots = false } = {}) {
    if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new HttpError('Version Minecraft invalide');
    if (type === 'fabric') {
      const available = await fetchJson(`${cfg.api.fabric}/versions/loader/${enc(version)}`);
      return available
        .filter((item) => snapshots || item.loader.stable)
        .map((item) => ({ id: item.loader.version, label: item.loader.version }));
    }
    if (type === 'forge') {
      const data = await cached('forge-promotions', () => fetchJson(cfg.api.forgePromotions));
      const promos = data.promos || {};
      const recommended = promos[`${version}-recommended`];
      const latest = promos[`${version}-latest`];
      return [...new Set([recommended, latest].filter(Boolean))]
        .map((id) => {
          const tags = [
            ...(id === recommended ? ['recommandée'] : []),
            ...(id === latest ? ['dernière'] : []),
          ];
          return { id, label: `${id} (${tags.join(' / ')})` };
        });
    }
    if (type === 'neoforge') {
      const xml = await cached('neoforge-metadata', () => fetchText(cfg.api.neoforgeMetadata));
      return [...new Set([...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]))]
        .filter((id) => neoMinecraftVersion(id) === version)
        .filter((id) => snapshots || !/[-+](?:alpha|beta|rc)/i.test(id))
        .sort(cmpVersion)
        .map((id) => ({ id, label: id }));
    }
    throw new HttpError('Ce type de serveur n’a pas de versions de loader');
  }

  function neoMinecraftVersion(version) {
    const m = version.match(/^(\d+)\.(\d+)\./);
    if (!m) return null;
    if (m[1] === '47') return '1.20.1';
    const major = Number(m[1]);
    if (major < 20 || major > 99) return null;
    if (major >= 26) return `${major}.${m[2]}`;
    return m[2] === '0' ? `1.${major}` : `1.${major}.${m[2]}`;
  }

  async function resolveInstaller(type, version, loaderVersion) {
    if (type === 'forge') {
      const data = await cached('forge-promotions', () => fetchJson(cfg.api.forgePromotions));
      const promos = data.promos || {};
      const options = [promos[`${version}-recommended`], promos[`${version}-latest`]].filter(Boolean);
      if (loaderVersion && !options.includes(loaderVersion)) {
        throw new HttpError(`Forge ${loaderVersion} indisponible pour Minecraft ${version}`);
      }
      const forgeVersion = loaderVersion || options[0];
      if (!forgeVersion || !VERSION_RE.test(forgeVersion)) throw new HttpError(`Forge ne propose pas de version pour Minecraft ${version}`);
      const artifactVersion = `${version}-${forgeVersion}`;
      return {
        url: `${cfg.api.forgeMaven}/net/minecraftforge/forge/${enc(artifactVersion)}/forge-${artifactVersion}-installer.jar`,
        hosts: [mavenHost(cfg.api.forgeMaven)],
        loader: forgeVersion,
      };
    }

    const xml = await cached('neoforge-metadata', () => fetchText(cfg.api.neoforgeMetadata));
    const available = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);
    const compatible = available.filter((v) => neoMinecraftVersion(v) === version
      && (loaderVersion || !/[-+](?:alpha|beta|rc)/i.test(v)));
    const chosen = loaderVersion
      ? compatible.find((v) => v === loaderVersion)
      : compatible.sort(cmpVersion)[0];
    if (!chosen) throw new HttpError(loaderVersion
      ? `NeoForge ${loaderVersion} indisponible pour Minecraft ${version}`
      : `NeoForge ne gère pas la version Minecraft ${version}`);
    return {
      url: `${cfg.api.neoforgeMaven}/net/neoforged/neoforge/${enc(chosen)}/neoforge-${chosen}-installer.jar`,
      hosts: [mavenHost(cfg.api.neoforgeMaven)],
      loader: chosen,
    };
  }

  // Trouve l'URL du jar pour (type, version)
  async function resolveJar(type, version, loaderVersion) {
    if (type === 'vanilla') {
      const m = await cached('mojang', () => fetchJson(cfg.api.mojang));
      const entry = m.versions.find((v) => v.id === version);
      if (!entry) throw new HttpError('Version inconnue chez Mojang');
      const meta = await fetchJson(entry.url);
      const srv = meta.downloads && meta.downloads.server;
      if (!srv) throw new HttpError('Cette version n\'a pas de serveur téléchargeable');
      return { url: srv.url, sha1: srv.sha1, java: meta.javaVersion ? meta.javaVersion.majorVersion : null };
    }
    if (type === 'paper') {
      const builds = await fetchJson(`${cfg.api.paper}/projects/paper/versions/${enc(version)}/builds`);
      const arr = Array.isArray(builds) ? builds : builds.builds || [];
      const build = arr.find((b) => String(b.channel).toUpperCase() === 'STABLE');
      if (!build) throw new HttpError('Aucun build stable de Paper pour cette version (essaie une autre version)');
      const dl = build.downloads && build.downloads['server:default'];
      if (!dl || !dl.url) throw new HttpError('Téléchargement Paper introuvable pour cette version');
      return { url: dl.url, sha256: dl.checksums && dl.checksums.sha256, java: null };
    }
    if (type === 'fabric') {
      const loaders = await fetchJson(`${cfg.api.fabric}/versions/loader/${enc(version)}`);
      const chosen = loaderVersion
        ? loaders.find((l) => l.loader.version === loaderVersion)
        : loaders.find((l) => l.loader.stable) || loaders[0];
      if (!chosen) throw new HttpError(loaderVersion ? `Fabric loader ${loaderVersion} indisponible pour cette version` : 'Fabric ne gère pas cette version de Minecraft');
      const installers = await cached('fabric-installer', () => fetchJson(`${cfg.api.fabric}/versions/installer`));
      const inst = installers.find((i) => i.stable) || installers[0];
      if (!inst) throw new HttpError('Aucun installateur Fabric disponible');
      return {
        url: `${cfg.api.fabric}/versions/loader/${enc(version)}/${enc(chosen.loader.version)}/${enc(inst.version)}/server/jar`,
        loader: chosen.loader.version,
        java: null,
      };
    }
    if (type === 'forge' || type === 'neoforge') return resolveInstaller(type, version, loaderVersion);
    throw new HttpError('Type de serveur inconnu');
  }

  async function install(type, version, { eula, backupFirst = false, loaderVersion } = {}, report = () => {}) {
    if (!TYPES[type]) throw new HttpError('Type de serveur inconnu');
    if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new HttpError('Version invalide');
    if (eula !== true) throw new HttpError('Tu dois accepter l\'EULA de Minecraft pour installer un serveur');
    if (driver.status !== 'offline') throw new HttpError('Arrête le serveur avant de changer de version', 409);

    if (driver.dryRun) {
      report(0.5, 'Simulation de l’installation… aucun fichier ne sera téléchargé ou modifié.');
      driver.setInstallation({
        type,
        version,
        loader: ['fabric', 'forge', 'neoforge'].includes(type) ? loaderVersion || 'simulation' : null,
        java: null,
        installedAt: Date.now(),
        modpack: null,
      });
      report(1, `${TYPES[type]} ${version} simulé`);
      return { message: `${TYPES[type]} ${version} installé en simulation (aucun fichier modifié).` };
    }

    await fsp.mkdir(cfg.serverDir, { recursive: true });
    if (backupFirst) {
      const active = ctx.worlds.worldName();
      if ((await ctx.worlds.groupDirs(active)).length) {
        report(0, 'Sauvegarde du monde avant changement de version…');
        await ctx.worlds.createBackup(active, (p) => report(p * 0.25));
      }
    }
    report(0.25, 'Recherche du fichier serveur…');
    const info = await resolveJar(type, version, loaderVersion);
    if (type === 'forge' || type === 'neoforge') {
      const tmpDir = path.join(cfg.serverDir, '.panel-tmp');
      const installer = path.join(tmpDir, `${type}-installer-${Date.now()}.jar`);
      await fsp.mkdir(tmpDir, { recursive: true });
      try {
        await download(info.url, installer, {
          hosts: info.hosts,
          onProgress: (p) => report(0.3 + p * 0.3, `Téléchargement de l'installateur ${TYPES[type]}…`),
        });
        report(0.62, `Installation du serveur ${TYPES[type]}…`);
        await new Promise((resolve, reject) => {
          execFile(cfg.javaBin, ['-jar', installer, '--installServer'], {
            cwd: cfg.serverDir, timeout: 15 * 60 * 1000, maxBuffer: 10 * 1024 * 1024,
          }, (err, stdout, stderr) => {
            if (err) {
              const details = String(stderr || stdout || err.message).trim().slice(-600);
              reject(new HttpError(`Échec de l'installateur ${TYPES[type]} : ${details}`, 502));
            } else resolve();
          });
        });
        const launchers = await Promise.all(['run.sh', 'run.bat'].map((f) => fsp.access(path.join(cfg.serverDir, f)).then(() => true, () => false)));
        if (!launchers.some(Boolean)) throw new HttpError(`L'installateur ${TYPES[type]} n'a pas créé run.sh ou run.bat`);
      } finally {
        await fsp.rm(installer, { force: true });
      }
    } else {
      await download(info.url, path.join(cfg.serverDir, cfg.jar), {
        sha1: info.sha1,
        onProgress: (p) => report(0.3 + p * 0.65, 'Téléchargement du serveur…'),
      });
    }
    await fsp.writeFile(path.join(cfg.serverDir, 'eula.txt'), '# EULA Minecraft acceptée via le panel (https://aka.ms/MinecraftEULA)\neula=true\n');
    state.write({ type, version, loader: info.loader || null, java: info.java || null, installedAt: Date.now(), modpack: null });
    return { message: `${TYPES[type]} ${version} installé` };
  }

  // Version de Java installée sur la machine (pour prévenir si elle est trop ancienne)
  function javaInfo() {
    return new Promise((resolve) => {
      execFile(cfg.javaBin, ['-version'], { timeout: 5000 }, (err, stdout, stderr) => {
        const out = `${stderr || ''}${stdout || ''}`;
        const m = out.match(/version "(\d+)(?:\.(\d+))?/);
        if (!m) return resolve({ installed: false });
        let major = parseInt(m[1], 10);
        if (major === 1 && m[2]) major = parseInt(m[2], 10);
        resolve({ installed: true, major, raw: out.split('\n')[0].trim() });
      });
    });
  }

  const current = () => (driver.dryRun ? driver.getInstallation() : state.read());

  return { TYPES, list, loaders, install, javaInfo, current };
};

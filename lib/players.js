const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const cfg = require('./config');
const props = require('./props');
const { HttpError } = require('./util');

const PLAYER_RE = /^[A-Za-z0-9_]{3,16}$/;
const UUID_RE = /^[0-9a-f]{32}$/i;
const isUuid = (value) => UUID_RE.test(value.replace(/-/g, ''));

module.exports = (ctx) => {
  const file = (name) => path.join(cfg.serverDir, name);

  async function readEntries(name) {
    let text;
    try { text = await fsp.readFile(file(name), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    let entries;
    try { entries = JSON.parse(text); } catch {
      throw new HttpError(`${name} est illisible ou corrompu`, 500);
    }
    if (!Array.isArray(entries) || entries.some((entry) => !entry
      || typeof entry.name !== 'string' || !PLAYER_RE.test(entry.name)
      || typeof entry.uuid !== 'string' || !isUuid(entry.uuid))) {
      throw new HttpError(`${name} a un format invalide`, 500);
    }
    return entries;
  }

  async function writeEntries(name, entries) {
    await fsp.mkdir(cfg.serverDir, { recursive: true });
    const target = file(name);
    const tmp = `${target}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(entries, null, 2)}\n`);
    await fsp.rename(tmp, target);
  }

  function offlineUuid(name) {
    const bytes = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function uuidFor(name) {
    if (props.read()['online-mode'] === 'false') return offlineUuid(name);
    let response;
    try {
      response = await fetch(`${cfg.api.mojangProfiles}/${encodeURIComponent(name)}`, {
        headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new HttpError('Impossible de vérifier ce joueur auprès de Mojang', 502);
    }
    if (response.status === 404) throw new HttpError(`Joueur Mojang introuvable : ${name}`);
    if (!response.ok) throw new HttpError(`Mojang a répondu ${response.status}`, 502);
    let profile;
    try { profile = await response.json(); } catch { throw new HttpError('Réponse Mojang invalide', 502); }
    const id = String(profile.id || '').replace(/-/g, '');
    if (!UUID_RE.test(id)) throw new HttpError('UUID invalide reçu de Mojang', 502);
    return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  }

  function validateName(name) {
    if (typeof name !== 'string' || !PLAYER_RE.test(name)) {
      throw new HttpError('Pseudo Minecraft invalide (3 à 16 lettres, chiffres ou _)');
    }
    return name;
  }

  function assertManageable() {
    if (!['offline', 'online'].includes(ctx.driver.status)) {
      throw new HttpError('Attends que le serveur ait fini de démarrer ou de s’arrêter', 409);
    }
  }

  async function list() {
    const serverProps = props.read();
    const [whitelist, operators] = await Promise.all([
      readEntries('whitelist.json'),
      readEntries('ops.json'),
    ]);
    return {
      online: ctx.driver.getState().players,
      whitelist: { enabled: serverProps['white-list'] === 'true', entries: whitelist },
      operators,
    };
  }

  async function setWhitelistEnabled(enabled) {
    assertManageable();
    if (typeof enabled !== 'boolean') throw new HttpError('État de la whitelist invalide');
    if (ctx.driver.status === 'online') ctx.driver.sendCommand(`whitelist ${enabled ? 'on' : 'off'}`);
    props.write({ 'white-list': String(enabled) });
  }

  async function add(name, kind) {
    validateName(name);
    assertManageable();
    if (!['whitelist', 'op'].includes(kind)) throw new HttpError('Type de droit inconnu');
    const filename = kind === 'op' ? 'ops.json' : 'whitelist.json';
    const entries = await readEntries(filename);
    if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) return;
    const uuid = await uuidFor(name);
    assertManageable();
    if (entries.some((entry) => entry.uuid.toLowerCase() === uuid.toLowerCase())) return;
    if (ctx.driver.status === 'online') {
      ctx.driver.sendCommand(kind === 'op' ? `op ${name}` : `whitelist add ${name}`);
    } else {
      entries.push(kind === 'op'
        ? { uuid, name, level: 4, bypassesPlayerLimit: false }
        : { uuid, name });
      await writeEntries(filename, entries);
    }
  }

  async function remove(name, kind) {
    validateName(name);
    assertManageable();
    if (!['whitelist', 'op'].includes(kind)) throw new HttpError('Type de droit inconnu');
    const filename = kind === 'op' ? 'ops.json' : 'whitelist.json';
    const entries = await readEntries(filename);
    assertManageable();
    if (!entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) return;
    if (ctx.driver.status === 'online') {
      ctx.driver.sendCommand(kind === 'op' ? `deop ${name}` : `whitelist remove ${name}`);
    } else {
      await writeEntries(filename, entries.filter((entry) => entry.name.toLowerCase() !== name.toLowerCase()));
    }
  }

  return {
    list,
    setWhitelistEnabled,
    addWhitelist: (name) => add(name, 'whitelist'),
    removeWhitelist: (name) => remove(name, 'whitelist'),
    addOperator: (name) => add(name, 'op'),
    removeOperator: (name) => remove(name, 'op'),
  };
};

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const yauzl = require('yauzl');
const cfg = require('./config');

class HttpError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- Noms et chemins ----------
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,63}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9 _.+()\[\]~\-]{0,150}$/;

function safeName(name, what = 'Nom') {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.includes('..') || name.endsWith('.')) {
    throw new HttpError(`${what} invalide (lettres, chiffres, espaces, _ - . uniquement)`);
  }
  return name;
}
function safeFile(name, what = 'Nom de fichier') {
  if (typeof name !== 'string' || !FILE_RE.test(name) || name.includes('..') || name !== path.basename(name)) {
    throw new HttpError(`${what} invalide`);
  }
  return name;
}
function within(base, target) {
  const b = path.resolve(base);
  const t = path.resolve(target);
  return t === b || t.startsWith(b + path.sep);
}
function resolveInside(base, ...parts) {
  const t = path.resolve(base, ...parts);
  if (!within(base, t) || t === path.resolve(base)) throw new HttpError('Chemin invalide');
  return t;
}
const exists = (p) => fsp.access(p).then(() => true, () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) { try { total += (await fsp.stat(p)).size; } catch { /* fichier disparu */ } }
  }
  return total;
}

// ---------- Réseau ----------
async function fetchJson(url, { timeout = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new HttpError(`Impossible de joindre ${new URL(url).host}`, 502);
  }
  if (!res.ok) throw new HttpError(`${new URL(url).host} a répondu ${res.status}`, 502);
  return res.json();
}

async function fetchText(url, { timeout = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': cfg.userAgent, Accept: 'application/xml, text/plain' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new HttpError(`Impossible de joindre ${new URL(url).host}`, 502);
  }
  if (!res.ok) throw new HttpError(`${new URL(url).host} a répondu ${res.status}`, 502);
  return res.text();
}

function checkUrl(url, hosts) {
  let u;
  try { u = new URL(url); } catch { throw new HttpError('URL de téléchargement invalide'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new HttpError('Téléchargement refusé (HTTPS requis)');
  if (hosts && !hosts.includes(u.hostname)) throw new HttpError(`Hôte de téléchargement non autorisé : ${u.hostname}`);
  return u;
}

async function download(url, dest, { hosts, sha1, sha512, onProgress, maxBytes = 4 * 1024 ** 3 } = {}) {
  checkUrl(url, hosts);
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': cfg.userAgent }, redirect: 'follow', signal: AbortSignal.timeout(15 * 60 * 1000) });
  } catch {
    throw new HttpError(`Téléchargement impossible depuis ${new URL(url).host}`, 502);
  }
  if (!res.ok || !res.body) throw new HttpError(`Téléchargement refusé (${res.status}) : ${new URL(url).host}`, 502);

  const total = Number(res.headers.get('content-length')) || 0;
  const h1 = sha1 ? crypto.createHash('sha1') : null;
  const h512 = sha512 ? crypto.createHash('sha512') : null;
  let got = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      if (got > maxBytes) return cb(new HttpError('Fichier trop volumineux'));
      if (h1) h1.update(chunk);
      if (h512) h512.update(chunk);
      if (onProgress && total) onProgress(got / total);
      cb(null, chunk);
    },
  });
  const part = dest + '.part';
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part));
    if (h1 && h1.digest('hex') !== String(sha1).toLowerCase()) throw new HttpError('Somme de contrôle SHA-1 incorrecte : fichier rejeté');
    if (h512 && h512.digest('hex') !== String(sha512).toLowerCase()) throw new HttpError('Somme de contrôle SHA-512 incorrecte : fichier rejeté');
    await fsp.rename(part, dest);
  } catch (e) {
    await fsp.rm(part, { force: true });
    throw e;
  }
  return got;
}

// Reçoit un fichier envoyé en flux brut (PUT) sans le charger en mémoire
async function receiveUpload(req, dest, maxBytes) {
  let got = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      if (got > maxBytes) return cb(new HttpError('Fichier trop volumineux', 413));
      cb(null, chunk);
    },
  });
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await pipeline(req, counter, fs.createWriteStream(dest));
  } catch (e) {
    await fsp.rm(dest, { force: true });
    throw e;
  }
  return got;
}

// ---------- Zip (yauzl : lecture en flux, faible mémoire) ----------
function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true }, (err, zf) => (err ? reject(new HttpError('Archive zip illisible ou corrompue')) : resolve(zf)));
  });
}

async function listZip(file) {
  const zf = await openZip(file);
  return new Promise((resolve, reject) => {
    const out = [];
    zf.on('entry', (e) => { out.push({ name: e.fileName, size: e.uncompressedSize }); zf.readEntry(); });
    zf.on('end', () => { zf.close(); resolve(out); });
    zf.on('error', reject);
    zf.readEntry();
  });
}

async function readZipText(file, name, max = 5 * 1024 * 1024) {
  const zf = await openZip(file);
  return new Promise((resolve, reject) => {
    zf.on('error', reject);
    zf.on('end', () => resolve(null));
    zf.on('entry', (e) => {
      if (e.fileName !== name) return zf.readEntry();
      if (e.uncompressedSize > max) { zf.close(); return reject(new HttpError(`${name} est trop gros`)); }
      zf.openReadStream(e, (err, rs) => {
        if (err) return reject(err);
        const chunks = [];
        rs.on('data', (c) => chunks.push(c));
        rs.on('end', () => { zf.close(); resolve(Buffer.concat(chunks).toString('utf8')); });
        rs.on('error', reject);
      });
    });
    zf.readEntry();
  });
}

// map(nomDansLeZip) -> chemin relatif de destination, ou null pour ignorer
async function extractZip(file, destDir, { map, maxTotal = cfg.maxExtractBytes } = {}) {
  const zf = await openZip(file);
  const base = path.resolve(destDir);
  await fsp.mkdir(base, { recursive: true });
  let total = 0;
  let count = 0;
  return new Promise((resolve, reject) => {
    const fail = (e) => { try { zf.close(); } catch { /* déjà fermé */ } reject(e); };
    zf.on('error', fail);
    zf.on('end', () => resolve(count));
    zf.on('entry', (entry) => {
      if (((entry.externalFileAttributes >>> 16) & 0xF000) === 0xA000) return zf.readEntry(); // lien symbolique : ignoré
      const rel = map ? map(entry.fileName) : entry.fileName;
      if (!rel) return zf.readEntry();
      const target = path.resolve(base, rel);
      if (target !== base && !target.startsWith(base + path.sep)) return fail(new HttpError('Archive invalide (chemin dangereux)'));
      if (entry.fileName.endsWith('/')) { fsp.mkdir(target, { recursive: true }).then(() => zf.readEntry(), fail); return; }
      total += entry.uncompressedSize;
      if (total > maxTotal) return fail(new HttpError('Archive trop volumineuse une fois décompressée'));
      zf.openReadStream(entry, (err, rs) => {
        if (err) return fail(err);
        fsp.mkdir(path.dirname(target), { recursive: true })
          .then(() => pipeline(rs, fs.createWriteStream(target)))
          .then(() => { count += 1; zf.readEntry(); }, fail);
      });
    });
    zf.readEntry();
  });
}

// Exécute fn sur chaque élément avec au plus `limit` opérations simultanées
async function pool(items, limit, fn) {
  let i = 0;
  let failed = false;
  const worker = async () => {
    while (i < items.length && !failed) {
      const idx = i++;
      try { await fn(items[idx], idx); } catch (e) { failed = true; throw e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

module.exports = {
  HttpError, safeName, safeFile, within, resolveInside, exists, sleep, dirSize,
  fetchJson, fetchText, download, receiveUpload, listZip, readZipText, extractZip, pool,
};

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const cfg = require('./lib/config');
const tasks = require('./lib/tasks');

if (cfg.password === 'changeme' && !cfg.simulate) {
  console.warn('⚠️  ADMIN_PASSWORD non défini : mot de passe par défaut "changeme". Change-le avant d\'exposer le panel.');
}

// ---------- Driver (lancement du serveur Minecraft) ----------
const Driver = cfg.simulate ? require('./drivers/simulate') : require('./drivers/local');
const driver = new Driver(cfg);

const ctx = { cfg, driver, tasks };
ctx.worlds = require('./lib/worlds')(ctx);
ctx.versions = require('./lib/versions')(ctx);
ctx.mods = require('./lib/mods')(ctx);
ctx.players = require('./lib/players')(ctx);

const history = [];
const MAX_HISTORY = 500;
driver.on('log', (line) => {
  history.push(line);
  if (history.length > MAX_HISTORY) history.shift();
  broadcast({ type: 'log', line });
});
driver.on('status', (state) => broadcast({ type: 'status', state }));
tasks.bus.on('update', (task) => broadcast({ type: 'task', task }));

// ---------- Auth (sessions en mémoire) ----------
const sessions = new Map(); // token -> expiration
const SESSION_MS = 12 * 3600 * 1000;

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((c) => c.trim().split('=')).filter((p) => p[0]));
}
function isAuthed(req) {
  const t = parseCookies(req.headers.cookie).session;
  const exp = t && sessions.get(t);
  if (exp && exp > Date.now()) return true;
  if (t) sessions.delete(t);
  return false;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const attempts = new Map(); // ip -> {count, reset}
function rateLimited(ip) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) { attempts.set(ip, { count: 1, reset: now + 15 * 60 * 1000 }); return false; }
  a.count += 1;
  return a.count > 10;
}

// ---------- HTTP ----------
const app = express();
app.use(express.json());

app.post('/api/login', (req, res) => {
  if (rateLimited(req.ip)) return res.status(429).json({ error: 'Trop de tentatives, réessaie plus tard' });
  const { password } = req.body || {};
  if (typeof password !== 'string' || !safeEqual(password, cfg.password)) {
    return res.status(401).json({ error: 'Mot de passe incorrect' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_MS);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const t = parseCookies(req.headers.cookie).session;
  if (t) sessions.delete(t);
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => res.json({ authed: isAuthed(req) }));

// Tout ce qui suit nécessite d'être connecté
app.use('/api', (req, res, next) => (isAuthed(req) ? next() : res.status(401).json({ error: 'Non connecté' })));

const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 400).json({ error: e.message });
  }
};

// Serveur Minecraft
app.get('/api/status', wrap(() => driver.getState()));
app.post('/api/start', wrap(() => driver.start()));
app.post('/api/stop', wrap(() => driver.stop()));
app.post('/api/restart', wrap(() => {
  if (driver.status === 'offline') return driver.start();
  const onStatus = (s) => {
    if (s.status === 'offline') { driver.off('status', onStatus); try { driver.start(); } catch { /* déjà relancé */ } }
  };
  driver.on('status', onStatus);
  try { driver.stop(); } catch (e) { driver.off('status', onStatus); throw e; }
}));
app.post('/api/command', wrap((req) => {
  const cmd = String((req.body || {}).command || '').trim();
  if (!cmd) throw new Error('Commande vide');
  if (cmd.length > 500 || /[\r\n]/.test(cmd)) throw new Error('Commande invalide');
  driver.sendCommand(cmd);
}));

require('./lib/routes')(app, ctx, wrap);

app.use('/api', (req, res) => res.status(404).json({ error: 'Route inconnue' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- WebSocket (console + statut + tâches en direct) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws' || !isAuthed(req)) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.send(JSON.stringify({ type: 'init', history, state: driver.getState(), task: tasks.snapshot() }));
    wss.emit('connection', ws);
  });
});
function broadcast(msg) {
  const data = JSON.stringify(msg);
  wss.clients.forEach((c) => { if (c.readyState === 1) c.send(data); });
}

server.listen(cfg.port, () => {
  console.log(`Panel Minecraft sur http://localhost:${cfg.port}  (${cfg.simulate ? 'MODE SIMULATION' : 'dossier serveur : ' + cfg.serverDir})`);
});

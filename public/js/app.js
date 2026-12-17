import {
  $, $$, esc, api, on, emit, store, toast, ApiError,
} from './core.js';
import home from './pages/home.js';
import players from './pages/players.js';
import options from './pages/options.js';
import worlds from './pages/worlds.js';
import versions from './pages/versions.js';
import mods from './pages/mods.js';

const pages = { home, players, options, worlds, versions, mods };
const LABELS = { offline: 'Hors ligne', starting: 'Démarrage…', online: 'En ligne', stopping: 'Arrêt…' };
let ws = null;
let wsTimer = null;
let cleanup = null;
let routeToken = 0;

// ---------- Connexion ----------
function showLogin() {
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  clearTimeout(wsTimer);
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
}

async function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  connectWs();
  await route();
}

$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('login', 'POST', { password: $('#pw').value });
    $('#pw').value = '';
    showApp();
  } catch (err) { $('#loginErr').textContent = err.message; }
};
$('#logout').onclick = async () => { await api('logout', 'POST').catch(() => {}); showLogin(); };
on('unauthorized', showLogin);

// ---------- WebSocket ----------
function setServer(s) {
  store.server = s;
  const b = $('#sideBadge');
  b.className = `badge small ${s.status}`;
  b.textContent = LABELS[s.status];
  emit('server', s);
}

function setTask(task) {
  const prev = store.task;
  store.task = task;
  renderTaskbar();
  emit('task', task);
  if (prev && task && prev.id === task.id && prev.status === 'running' && task.status !== 'running') emit('taskdone', task);
  if (prev && !task && prev.status === 'running') emit('taskdone', prev);
}

function renderTaskbar() {
  const bar = $('#taskbar');
  const t = store.task;
  if (!t) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  bar.className = `taskbar ${t.status}`;
  const pct = t.progress == null ? null : Math.round(t.progress * 100);
  const icon = t.status === 'running' ? '⏳' : t.status === 'done' ? '✅' : '❌';
  const msg = t.status === 'error' ? t.error : t.message;
  bar.innerHTML = `
    <div class="tb-row"><strong>${icon} ${esc(t.label)}</strong>${pct != null && t.status === 'running' ? `<span class="muted">${pct}%</span>` : ''}
      ${t.status !== 'running' ? '<button class="btn ghost small" id="tbClose">Fermer</button>' : ''}</div>
    ${msg ? `<div class="tb-msg">${esc(msg)}</div>` : ''}
    ${t.status === 'running' ? `<div class="bar ${pct == null ? 'indeterminate' : ''}"><div style="width:${pct ?? 100}%"></div></div>` : ''}`;
  const c = $('#tbClose');
  if (c) c.onclick = () => bar.classList.add('hidden');
}

function connectWs() {
  clearTimeout(wsTimer);
  if (ws) { ws.onclose = null; ws.close(); }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'init') {
      store.logs = msg.history.slice();
      emit('logs-reset');
      setServer(msg.state);
      setTask(msg.task);
    } else if (msg.type === 'log') {
      store.logs.push(msg.line);
      if (store.logs.length > 800) store.logs.shift();
      emit('log', msg.line);
    } else if (msg.type === 'status') setServer(msg.state);
    else if (msg.type === 'task') setTask(msg.task);
  };
  ws.onclose = async () => {
    // session expirée ? sinon on retente
    try {
      const { authed } = await fetch('/api/me').then((r) => r.json());
      if (!authed) return showLogin();
    } catch { /* serveur injoignable : on retente */ }
    wsTimer = setTimeout(connectWs, 2000);
  };
}

// ---------- Routage par hash ----------
async function route() {
  const name = (location.hash.replace(/^#\/?/, '') || 'home').split('?')[0];
  const page = pages[name] || pages.home;
  const key = pages[name] ? name : 'home';
  const token = ++routeToken;
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === key));
  document.title = `${page.title} · Panel Minecraft`;
  const root = $('#page');
  root.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    const c = await page.render(root);
    if (token !== routeToken) { if (c) c(); return; } // l'utilisateur est déjà parti ailleurs
    cleanup = c || null;
  } catch (e) {
    if (token === routeToken && !(e instanceof ApiError && e.message === 'Non connecté')) {
      root.innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p></div>`;
      toast(e.message, 'error');
    }
  }
}
window.addEventListener('hashchange', () => { if (!$('#app').classList.contains('hidden')) route(); });

(async () => {
  const { authed } = await fetch('/api/me').then((r) => r.json()).catch(() => ({ authed: false }));
  if (authed) showApp(); else showLogin();
})();

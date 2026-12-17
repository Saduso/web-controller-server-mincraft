import {
  $, esc, api, on, store, guard, toast, fmtSize, ago,
} from '../core.js';

const LABELS = { offline: 'Hors ligne', starting: 'Démarrage…', online: 'En ligne', stopping: 'Arrêt…' };
const TYPE_NAMES = { vanilla: 'Vanilla', paper: 'Paper', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };

export default {
  title: 'Accueil',
  async render(root) {
    root.innerHTML = `
      <h1 class="page-title">Accueil</h1>
      <section class="card hero">
        <div id="badge" class="badge offline">Hors ligne</div>
        <p id="meta" class="muted"></p>
        <div class="addr-row"><code id="addr"></code><button class="btn small" id="copy">Copier l'adresse</button></div>
        <div class="actions">
          <button id="btnStart" class="btn primary big">Démarrer</button>
          <button id="btnRestart" class="btn">Redémarrer</button>
          <button id="btnStop" class="btn danger">Arrêter</button>
        </div>
        <p id="simBanner" class="sim hidden">Mode simulation : aucun vrai serveur n'est lancé et les installations ne modifient aucun fichier.</p>
        <p id="warn" class="warn hidden"></p>
      </section>

      <div class="stats" id="stats"></div>

      <div class="grid">
        <section class="card">
          <h2>Joueurs connectés <span id="count" class="pill">0</span></h2>
          <ul id="players" class="players"></ul>
        </section>
        <section class="card">
          <h2>Résumé</h2>
          <dl id="summary" class="kv"></dl>
        </section>
      </div>

      <section class="card">
        <h2>Console</h2>
        <pre id="console" class="console"></pre>
        <form id="cmdForm" class="cmd">
          <input id="cmd" placeholder="Commande (ex : say Bonjour, list, op pseudo)" autocomplete="off" spellcheck="false">
          <button class="btn" type="submit">Envoyer</button>
        </form>
      </section>`;

    let summary = null;
    let uptimeTimer = null;

    async function loadSummary() {
      summary = await api('summary');
      renderSummary();
    }

    function renderSummary() {
      if (!summary) return;
      const s = summary;
      $('#addr', root).textContent = s.address;
      const ins = s.install;
      const noInstall = !ins.type;
      const warn = $('#warn', root);
      if (noInstall) {
        warn.classList.remove('hidden');
        warn.innerHTML = 'Aucune version de Minecraft installée. <a href="#/versions">Installe-en une</a> pour pouvoir démarrer.';
      } else warn.classList.add('hidden');

      $('#stats', root).innerHTML = [
        ['🎮', 'Version', noInstall ? '—' : `${TYPE_NAMES[ins.type]} ${ins.version}`],
        ['🌍', 'Monde', s.world ? esc(s.world.name) : '—'],
        ['🧩', s.content ? (s.content.kind === 'plugins' ? 'Plugins' : 'Mods') : 'Mods', s.content ? `${s.content.enabled}${s.content.enabled !== s.content.total ? ` / ${s.content.total}` : ''}` : '—'],
        ['💾', 'Dernière sauvegarde', s.backups.count ? ago(s.backups.last) : 'aucune'],
      ].map(([i, l, v]) => `<a class="stat" href="#/${{ Version: 'versions', Monde: 'worlds' }[l] || (l.startsWith('Dern') ? 'worlds' : 'mods')}"><i>${i}</i><div><small>${l}</small><strong>${v}</strong></div></a>`).join('');

      $('#summary', root).innerHTML = `
        <dt>Description</dt><dd>${esc(s.motd) || '<span class="muted">—</span>'}</dd>
        <dt>Joueurs max</dt><dd>${s.maxPlayers}</dd>
        <dt>Taille du monde</dt><dd>${s.world ? fmtSize(s.world.size) : '—'}</dd>
        <dt>Sauvegardes</dt><dd>${s.backups.count}</dd>
        ${ins.modpack ? `<dt>Modpack</dt><dd>${esc(ins.modpack.name)}</dd>` : ''}`;
      renderServer();
    }

    function renderServer() {
      const sv = store.server;
      const b = $('#badge', root);
      b.className = `badge ${sv.status}`;
      b.textContent = LABELS[sv.status];
      const noInstall = summary && !summary.install.type;
      $('#btnStart', root).disabled = sv.status !== 'offline' || noInstall;
      $('#btnStop', root).disabled = sv.status !== 'online' && sv.status !== 'starting';
      $('#btnRestart', root).disabled = sv.status !== 'online';
      $('#simBanner', root).classList.toggle('hidden', !sv.simulated);
      $('#cmd', root).disabled = sv.status === 'offline';
      $('#count', root).textContent = sv.players.length;
      $('#players', root).innerHTML = sv.players.length
        ? sv.players.map((p) => `<li><img alt="" src="https://mc-heads.net/avatar/${encodeURIComponent(p)}/24" width="24" height="24" onerror="this.remove()"> ${esc(p)}</li>`).join('')
        : '<li class="empty">Personne pour le moment</li>';

      clearInterval(uptimeTimer);
      const meta = $('#meta', root);
      const tick = () => {
        if (!sv.startedAt) { meta.textContent = ''; return; }
        const sec = Math.floor((Date.now() - sv.startedAt) / 1000);
        const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60);
        meta.textContent = `Lancé depuis ${h ? `${h} h ` : ''}${m} min ${sec % 60} s`;
      };
      tick();
      if (sv.startedAt) uptimeTimer = setInterval(tick, 1000);
    }

    // ---------- Console ----------
    const con = $('#console', root);
    const addLine = (line) => {
      const atBottom = con.scrollTop + con.clientHeight >= con.scrollHeight - 24;
      con.appendChild(document.createTextNode(`${line}\n`));
      while (con.childNodes.length > 800) con.removeChild(con.firstChild);
      if (atBottom) con.scrollTop = con.scrollHeight;
    };
    const fillConsole = () => { con.textContent = ''; store.logs.forEach(addLine); con.scrollTop = con.scrollHeight; };
    fillConsole();

    // ---------- Actions ----------
    const act = (path) => guard(() => api(path, 'POST'));
    $('#btnStart', root).onclick = () => act('start');
    $('#btnStop', root).onclick = () => act('stop');
    $('#btnRestart', root).onclick = () => act('restart');
    $('#copy', root).onclick = async () => {
      try { await navigator.clipboard.writeText($('#addr', root).textContent); toast('Adresse copiée', 'ok', 2000); } catch { toast('Copie impossible', 'error'); }
    };
    $('#cmdForm', root).onsubmit = async (e) => {
      e.preventDefault();
      const command = $('#cmd', root).value.trim();
      if (!command) return;
      $('#cmd', root).value = '';
      await guard(() => api('command', 'POST', { command }));
    };

    const offs = [
      on('server', () => { renderServer(); }),
      on('log', addLine),
      on('logs-reset', fillConsole),
      on('taskdone', () => loadSummary().catch(() => {})),
    ];
    // le résumé change quand le serveur démarre/s'arrête (adresse, monde...) : on le recharge aussi
    let lastStatus = store.server.status;
    offs.push(on('server', (s) => { if (s.status !== lastStatus) { lastStatus = s.status; loadSummary().catch(() => {}); } }));

    await loadSummary();
    renderServer();
    return () => { offs.forEach((o) => o()); clearInterval(uptimeTimer); };
  },
};

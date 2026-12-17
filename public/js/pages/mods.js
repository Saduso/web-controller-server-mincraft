import {
  $, $$, esc, api, on, guard, toast, dialog, upload, eulaLabel, fmtSize, fmtNum, isOffline,
} from '../core.js';

export default {
  title: 'Mods',
  async render(root) {
    root.innerHTML = `
      <h1 class="page-title">Mods &amp; plugins</h1>
      <div class="tabs" id="tabs">
        <button data-tab="installed" class="active">Installés</button>
        <button data-tab="search">Rechercher</button>
        <button data-tab="modpack">Modpacks</button>
        <button data-tab="import">Importer</button>
      </div>
      <div id="body"></div>`;

    let tab = 'installed';
    let info = { target: null, installed: [] };
    const body = $('#body', root);
    const kindName = () => (info.target && info.target.kind === 'plugins' ? 'plugin' : 'mod');

    async function loadInfo() { info = await api('mods'); }

    const noTarget = () => `<section class="card"><p>Il faut d'abord un serveur qui accepte les mods : installe <strong>Fabric</strong>, <strong>Forge</strong> ou <strong>NeoForge</strong> (mods), ou <strong>Paper</strong> (plugins) dans la page <a href="#/versions">Versions</a>.</p>
      <p class="muted">Tu peux aussi installer un modpack Modrinth : il installe son chargeur automatiquement.</p></section>`;

    // ---------- Installés ----------
    function drawInstalled() {
      if (!info.target) { body.innerHTML = noTarget(); return; }
      const k = info.target.kind === 'plugins' ? 'plugins' : 'mods';
      body.innerHTML = `<section class="card"><h2>${k === 'mods' ? 'Mods' : 'Plugins'} installés <span class="pill">${info.installed.length}</span></h2>
        <p class="muted small">Pour Minecraft ${esc(info.target.mc)}. Les changements s'appliquent au prochain démarrage.</p>
        ${info.installed.map((m) => `
          <div class="item ${m.enabled ? '' : 'off'}" data-file="${esc(m.file)}">
            ${m.icon ? `<img class="icon" src="${esc(m.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="icon ph">🧩</div>'}
            <div class="item-main"><strong>${esc(m.title)}</strong> ${m.version ? `<span class="muted small">${esc(m.version)}</span>` : ''} ${m.enabled ? '' : '<span class="pill">Désactivé</span>'}
              <div class="muted small">${esc(m.file.replace(/\.disabled$/, ''))} · ${fmtSize(m.size)}</div></div>
            <div class="item-actions">
              <button class="btn small" data-act="toggle">${m.enabled ? 'Désactiver' : 'Activer'}</button>
              <button class="btn small danger" data-act="remove">Supprimer</button>
            </div>
          </div>`).join('') || `<p class="muted">Rien d'installé. Utilise « Rechercher » ou « Importer ».</p>`}</section>`;
    }

    // ---------- Recherche (mods ou modpacks) ----------
    function drawSearch(kind) {
      if (kind === 'mod' && !info.target) { body.innerHTML = noTarget(); return; }
      let offset = 0;
      body.innerHTML = `<section class="card">
        <form id="sform" class="inline-form">
          <input name="q" placeholder="${kind === 'modpack' ? 'Rechercher un modpack…' : `Rechercher un ${kindName()}…`}" autocomplete="off">
          <select name="index"><option value="relevance">Pertinence</option><option value="downloads">Téléchargements</option><option value="follows">Favoris</option><option value="updated">Mis à jour</option><option value="newest">Nouveautés</option></select>
          <button class="btn primary" type="submit">Rechercher</button>
        </form>
        <p class="muted small">${kind === 'modpack'
    ? 'Modpacks Modrinth pour Fabric, Forge ou NeoForge. L\'installation remplace le serveur par le chargeur et la version demandés.'
    : `Seuls les ${kindName()}s compatibles avec Minecraft ${esc(info.target.mc)} (${esc(info.target.type)}) sont affichés.`}</p>
        <div id="results"></div><button class="btn hidden" id="more">Voir plus</button></section>`;
      const form = $('#sform', body);
      const results = $('#results', body);
      const more = $('#more', body);

      async function run(reset) {
        if (reset) { offset = 0; results.innerHTML = '<p class="muted">Recherche…</p>'; }
        const qs = new URLSearchParams({ q: form.q.value, index: form.index.value, kind, offset });
        const r = await guard(() => api(`mods/search?${qs}`));
        if (!r) { if (reset) results.innerHTML = ''; return; }
        if (reset) results.innerHTML = '';
        if (reset && !r.hits.length) results.innerHTML = '<p class="muted">Aucun résultat.</p>';
        const installedIds = new Set(info.installed.map((m) => m.projectId).filter(Boolean));
        results.insertAdjacentHTML('beforeend', r.hits.map((h) => `
          <div class="item" data-id="${esc(h.id)}" data-title="${esc(h.title)}">
            ${h.icon ? `<img class="icon" src="${esc(h.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="icon ph">🧩</div>'}
            <div class="item-main"><strong>${esc(h.title)}</strong> <span class="muted small">par ${esc(h.author)} · ${fmtNum(h.downloads)} téléchargements</span>
              <div class="muted small">${esc(h.description)}</div></div>
            <button class="btn small primary" data-act="install">${installedIds.has(h.id) ? 'Mettre à jour' : 'Installer'}</button>
          </div>`).join(''));
        offset += r.hits.length;
        more.classList.toggle('hidden', offset >= r.total || !r.hits.length);
      }
      form.onsubmit = (e) => { e.preventDefault(); run(true); };
      more.onclick = () => run(false);
      results.onclick = async (e) => {
        const b = e.target.closest('[data-act="install"]');
        if (!b) return;
        const { id, title } = b.closest('.item').dataset;
        if (kind === 'modpack') {
          if (!isOffline()) return toast('Arrête le serveur avant d\'installer un modpack', 'error');
          const r2 = await dialog({
            title: `Installer « ${title} » ?`, confirmLabel: 'Installer le modpack',
            text: 'Le chargeur et la version demandés par le modpack sont installés, puis ses fichiers serveur sont téléchargés. Ça peut prendre plusieurs minutes.',
            fields: [
              { name: 'eula', type: 'checkbox', required: true, label: eulaLabel },
              { name: 'clean', type: 'checkbox', value: true, label: 'Supprimer les mods actuels d\'abord (recommandé)' },
            ],
          });
          if (r2) await guard(() => api('mods/install', 'POST', { projectId: id, kind: 'modpack', eula: r2.eula, clean: r2.clean }));
        } else {
          await guard(() => api('mods/install', 'POST', { projectId: id, kind: 'mod' }));
        }
      };
      run(true);
    }

    // ---------- Import ----------
    function drawImport() {
      const k = info.target ? (info.target.kind === 'plugins' ? 'plugins' : 'mods') : 'mods';
      body.innerHTML = `<section class="card">
        <h2>Déposer des fichiers</h2>
        <ul class="muted">
          <li><strong>.jar</strong> : un seul ${kindName()}</li>
          <li><strong>.zip</strong> : plusieurs ${k} d'un coup (tous les .jar du zip sont placés dans <code>${k}/</code>)</li>
          <li><strong>.mrpack</strong> : un modpack Modrinth complet (installe aussi Fabric, Forge ou NeoForge)</li>
        </ul>
        <form id="uform" class="stack">
          <label class="drop"><input type="file" name="file" accept=".jar,.zip,.mrpack" required><span>Choisir un fichier</span></label>
          <div id="packOpts" class="hidden stack">
            <label class="check"><input type="checkbox" name="eula"> <span>${eulaLabel}</span></label>
            <label class="check"><input type="checkbox" name="clean" checked> <span>Supprimer les mods actuels d'abord</span></label>
          </div>
          <button class="btn primary" type="submit">Envoyer</button>
          <div id="upBar" class="bar hidden"><div></div></div>
        </form></section>`;
      const form = $('#uform', body);
      form.file.onchange = () => {
        const f = form.file.files[0];
        $('.drop span', form).textContent = f ? `${f.name} (${fmtSize(f.size)})` : 'Choisir un fichier';
        $('#packOpts', form).classList.toggle('hidden', !(f && /\.mrpack$/i.test(f.name)));
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = form.file.files[0];
        if (!f) return;
        const pack = /\.mrpack$/i.test(f.name);
        if (pack && !form.eula.checked) return toast('Accepte l\'EULA pour installer un modpack', 'error');
        const bar = $('#upBar', form);
        bar.classList.remove('hidden');
        const qs = new URLSearchParams({ filename: f.name });
        if (pack) { qs.set('eula', form.eula.checked ? '1' : '0'); qs.set('clean', form.clean.checked ? '1' : '0'); }
        const r = await guard(() => upload(`mods/upload?${qs}`, f, (p) => { bar.firstElementChild.style.width = `${Math.round(p * 100)}%`; }));
        bar.classList.add('hidden');
        if (r) { form.reset(); $('.drop span', form).textContent = 'Choisir un fichier'; $('#packOpts', form).classList.add('hidden'); }
      };
    }

    function draw() {
      $$('#tabs button', root).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      if (tab === 'installed') drawInstalled();
      else if (tab === 'search') drawSearch('mod');
      else if (tab === 'modpack') drawSearch('modpack');
      else drawImport();
    }

    $('#tabs', root).onclick = (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) { tab = b.dataset.tab; draw(); }
    };
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b || !b.closest('[data-file]')) return;
      const file = b.closest('[data-file]').dataset.file;
      if (b.dataset.act === 'toggle') {
        if (await guard(() => api('mods/toggle', 'POST', { file }))) { await loadInfo(); draw(); }
      } else if (b.dataset.act === 'remove') {
        if (await dialog({ title: 'Supprimer ce fichier ?', text: esc(file.replace(/\.disabled$/, '')), danger: true, confirmLabel: 'Supprimer' })) {
          if (await guard(() => api(`mods/${encodeURIComponent(file)}`, 'DELETE'))) { await loadInfo(); draw(); }
        }
      }
    });

    const off = on('taskdone', async () => { await loadInfo().catch(() => {}); if (tab === 'installed') draw(); });
    await loadInfo();
    draw();
    return off;
  },
};

import {
  $, esc, api, on, guard, dialog, eulaLabel, isOffline,
} from '../core.js';

const TYPES = {
  vanilla: { name: 'Vanilla', desc: 'Le serveur officiel Mojang. Ni mods ni plugins.' },
  paper: { name: 'Paper', desc: 'Performant, avec <strong>plugins</strong> (Bukkit/Spigot).' },
  fabric: { name: 'Fabric', desc: 'Léger, avec <strong>mods</strong> et modpacks Fabric.' },
  forge: { name: 'Forge', desc: 'Le chargeur historique pour <strong>mods</strong> et modpacks.' },
  neoforge: { name: 'NeoForge', desc: 'Un chargeur moderne pour <strong>mods</strong> et modpacks.' },
};

export default {
  title: 'Versions',
  async render(root) {
    root.innerHTML = `
      <h1 class="page-title">Versions</h1>
      <p id="lock" class="warn hidden">Arrête le serveur pour changer de version.</p>
      <section class="card" id="current"></section>
      <section class="card">
        <h2>Installer une version</h2>
        <div class="types" id="types"></div>
        <div class="row-between wrap">
          <input id="filter" placeholder="Filtrer (ex : 1.21)" autocomplete="off">
          <label class="check inline"><input type="checkbox" id="snaps"> <span>Afficher les snapshots / pré-versions</span></label>
        </div>
        <div id="list" class="vlist"></div>
      </section>`;

    let cur = null;
    let type = 'vanilla';
    let list = [];

    async function loadCurrent() {
      cur = await api('install');
      type = cur.current.type || 'vanilla';
      const c = cur.current;
      const j = cur.java;
      let javaMsg = '';
      if (!j.installed) javaMsg = '<p class="warn">Java est introuvable sur cette machine : installe-le pour pouvoir lancer le serveur.</p>';
      else if (c.java && j.major < c.java) javaMsg = `<p class="warn">Cette version demande Java ${c.java} ou plus, mais la machine a Java ${j.major}.</p>`;
      $('#current', root).innerHTML = `
        <h2>Version actuelle</h2>
        ${c.type ? `<p class="big-line"><strong>${TYPES[c.type].name} ${esc(c.version)}</strong>${c.loader ? ` <span class="muted">loader ${esc(c.loader)}</span>` : ''}</p>
          ${c.modpack ? `<p class="muted">Modpack : ${esc(c.modpack.name)}</p>` : ''}`
          : '<p class="muted">Aucune version installée.</p>'}
        <p class="muted small">${j.installed ? `Java détecté : ${esc(j.raw)}` : ''}</p>${javaMsg}`;
    }

    function drawTypes() {
      $('#types', root).innerHTML = Object.entries(TYPES).map(([k, t]) => `
        <button class="type ${k === type ? 'active' : ''}" data-type="${k}"><strong>${t.name}</strong><span>${t.desc}</span></button>`).join('');
    }

    async function loadList() {
      $('#list', root).innerHTML = '<p class="muted">Chargement…</p>';
      try {
        ({ versions: list } = await api(`versions/${type}${$('#snaps', root).checked ? '?snapshots=1' : ''}`));
        drawList();
      } catch (e) {
        $('#list', root).innerHTML = `<p class="err">${esc(e.message)}</p>`;
      }
    }

    function drawList() {
      const q = $('#filter', root).value.trim().toLowerCase();
      const off = isOffline();
      const shown = list.filter((v) => v.id.toLowerCase().includes(q)).slice(0, 80);
      const isCur = (id) => cur.current.type === type && cur.current.version === id;
      $('#list', root).innerHTML = shown.map((v) => `
        <div class="item" data-v="${esc(v.id)}">
          <div class="item-main"><strong>${esc(v.id)}</strong> ${v.type !== 'release' ? '<span class="pill">snapshot</span>' : ''} ${isCur(v.id) ? '<span class="pill ok">Installée</span>' : ''}</div>
          <button class="btn small ${isCur(v.id) ? '' : 'primary'}" data-install ${off ? '' : 'disabled'}>${isCur(v.id) ? 'Réinstaller' : 'Installer'}</button>
        </div>`).join('') || '<p class="muted">Aucune version.</p>';
    }

    root.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-type]');
      if (t) { type = t.dataset.type; drawTypes(); loadList(); return; }
      const b = e.target.closest('[data-install]');
      if (!b) return;
      const version = b.closest('.item').dataset.v;
      let loaderOptions = [];
      if (['fabric', 'forge', 'neoforge'].includes(type)) {
        const available = await guard(() => api(`versions/${type}/${encodeURIComponent(version)}/loaders`));
        if (!available) return;
        loaderOptions = available.loaders;
        if (!loaderOptions.length) return guard(() => Promise.reject(new Error(`Aucun loader ${TYPES[type].name} disponible pour Minecraft ${version}.`)));
      }
      const defaultLoader = loaderOptions.find((option) => /recommandée/.test(option.label)) || loaderOptions[0];
      const hasWorld = true;
      const r = await dialog({
        title: `Installer ${TYPES[type].name} ${version} ?`, confirmLabel: 'Installer',
        text: 'Le fichier serveur est téléchargé et remplace l\'actuel. Ton monde n\'est pas supprimé, mais un monde créé avec une version plus récente peut être endommagé si tu reviens en arrière : fais une sauvegarde.'
          + (['fabric', 'forge', 'neoforge'].includes(cur.current.type) && type !== cur.current.type ? `<br><br>Les mods ${TYPES[cur.current.type].name} déjà installés ne fonctionneront plus.` : '')
          + (['fabric', 'forge', 'neoforge'].includes(type) && cur.current.type === 'paper' ? '<br><br>Les plugins Paper déjà installés ne fonctionneront plus.' : ''),
        fields: [
          ...(loaderOptions.length ? [{
            name: 'loaderVersion', type: 'select', label: `Version de ${TYPES[type]}`,
            value: defaultLoader.id, options: loaderOptions.map((option) => ({ value: option.id, label: option.label })),
          }] : []),
          { name: 'eula', type: 'checkbox', required: true, label: eulaLabel },
          ...(hasWorld ? [{ name: 'backupFirst', type: 'checkbox', value: true, label: 'Sauvegarder le monde avant (recommandé)' }] : []),
        ],
      });
      if (r) await guard(() => api('versions/install', 'POST', { type, version, loaderVersion: r.loaderVersion, eula: r.eula, backupFirst: r.backupFirst }));
    });
    $('#filter', root).oninput = drawList;
    $('#snaps', root).onchange = loadList;

    const offs = [on('server', () => { $('#lock', root).classList.toggle('hidden', isOffline()); drawList(); }), on('taskdone', () => loadCurrent().then(drawList).catch(() => {}))];
    $('#lock', root).classList.toggle('hidden', isOffline());
    await loadCurrent();
    drawTypes();
    await loadList();
    return () => offs.forEach((o) => o());
  },
};

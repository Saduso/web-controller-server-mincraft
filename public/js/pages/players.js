import {
  $, esc, api, on, guard, dialog, store,
} from '../core.js';

export default {
  title: 'Joueurs',
  async render(root) {
    root.innerHTML = `
      <h1 class="page-title">Joueurs</h1>
      <section class="card">
        <h2>En ligne <span id="onlineCount" class="pill">0</span></h2>
        <div id="onlinePlayers"></div>
      </section>
      <section class="card">
        <div class="row-between wrap">
          <div><h2>Whitelist</h2><p class="muted small">Seuls les joueurs autorisés peuvent rejoindre le serveur quand elle est activée.</p></div>
          <label class="check inline"><input type="checkbox" id="whitelistEnabled"> <span>Activer la whitelist</span></label>
        </div>
        <form id="whitelistForm" class="inline-form">
          <input name="name" placeholder="Pseudo Minecraft" autocomplete="off" minlength="3" maxlength="16" pattern="[A-Za-z0-9_]{3,16}" required>
          <button class="btn primary" type="submit">Ajouter</button>
        </form>
        <div id="whitelistEntries"></div>
      </section>
      <section class="card">
        <h2>Administrateurs (opérateurs)</h2>
        <p class="muted small">Les opérateurs disposent des permissions administrateur en jeu.</p>
        <form id="operatorForm" class="inline-form">
          <input name="name" placeholder="Pseudo Minecraft" autocomplete="off" minlength="3" maxlength="16" pattern="[A-Za-z0-9_]{3,16}" required>
          <button class="btn primary" type="submit">Donner les droits admin</button>
        </form>
        <div id="operatorEntries"></div>
      </section>`;

    let info = await api('players');

    function names(entries) {
      return new Set(entries.map((entry) => entry.name.toLowerCase()));
    }

    function draw() {
      const online = info.online || [];
      const whitelisted = names(info.whitelist.entries);
      const operators = names(info.operators);
      $('#onlineCount', root).textContent = online.length;
      $('#onlinePlayers', root).innerHTML = online.length
        ? online.map((name) => `
          <div class="item">
            <div class="item-main"><strong>${esc(name)}</strong> <span class="pill ok">En ligne</span></div>
            <div class="item-actions">
              ${whitelisted.has(name.toLowerCase()) ? '' : `<button class="btn small" data-player-action="whitelist" data-name="${esc(name)}">Ajouter à la whitelist</button>`}
              ${operators.has(name.toLowerCase()) ? '' : `<button class="btn small" data-player-action="operator" data-name="${esc(name)}">Promouvoir admin</button>`}
            </div>
          </div>`).join('')
        : '<p class="muted">Aucun joueur connecté.</p>';
      $('#whitelistEnabled', root).checked = info.whitelist.enabled;
      $('#whitelistEntries', root).innerHTML = info.whitelist.entries.length
        ? info.whitelist.entries.map((entry) => `
          <div class="item">
            <div class="item-main"><strong>${esc(entry.name)}</strong></div>
            <button class="btn small danger" data-remove="whitelist" data-name="${esc(entry.name)}">Retirer</button>
          </div>`).join('')
        : '<p class="muted">La whitelist ne contient aucun joueur.</p>';
      $('#operatorEntries', root).innerHTML = info.operators.length
        ? info.operators.map((entry) => `
          <div class="item">
            <div class="item-main"><strong>${esc(entry.name)}</strong> <span class="pill">Admin</span></div>
            <button class="btn small danger" data-remove="operator" data-name="${esc(entry.name)}">Retirer les droits</button>
          </div>`).join('')
        : '<p class="muted">Aucun opérateur configuré.</p>';
    }

    async function refresh() {
      const fresh = await api('players');
      fresh.online = store.server.players;
      info = fresh;
      draw();
    }

    function rememberChange(kind, name, adding) {
      if (store.server.status !== 'online') return;
      const list = kind === 'operator' ? info.operators : info.whitelist.entries;
      const exists = list.some((entry) => entry.name.toLowerCase() === name.toLowerCase());
      if (adding && !exists) list.push({ name, uuid: '' });
      if (!adding) {
        const remaining = list.filter((entry) => entry.name.toLowerCase() !== name.toLowerCase());
        if (kind === 'operator') info.operators = remaining;
        else info.whitelist.entries = remaining;
      }
      draw();
    }

    $('#whitelistEnabled', root).onchange = async (e) => {
      const enabled = e.target.checked;
      if (!await guard(() => api('players/whitelist', 'PUT', { enabled }))) {
        e.target.checked = info.whitelist.enabled;
        return;
      }
      info.whitelist.enabled = enabled;
      draw();
    };

    $('#whitelistForm', root).onsubmit = async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const name = form.elements.name.value.trim();
      if (!await guard(() => api('players/whitelist', 'POST', { name }))) return;
      if (!await guard(refresh)) return;
      rememberChange('whitelist', name, true);
      form.reset();
    };

    $('#operatorForm', root).onsubmit = async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const name = form.elements.name.value.trim();
      if (!await dialog({
        title: `Donner les droits admin à ${name} ?`,
        text: 'Un opérateur peut utiliser les commandes d’administration en jeu.',
        confirmLabel: 'Promouvoir admin',
      })) return;
      if (!await guard(() => api('players/operators', 'POST', { name }))) return;
      if (!await guard(refresh)) return;
      rememberChange('operator', name, true);
      form.reset();
    };

    root.addEventListener('click', async (e) => {
      const remove = e.target.closest('[data-remove]');
      const action = e.target.closest('[data-player-action]');
      if (action) {
        const name = action.dataset.name;
        const kind = action.dataset.playerAction;
        if (kind === 'operator' && !await dialog({
          title: `Donner les droits admin à ${name} ?`,
          text: 'Un opérateur peut utiliser les commandes d’administration en jeu.',
          confirmLabel: 'Promouvoir admin',
        })) return;
        const result = kind === 'operator'
          ? await guard(() => api('players/operators', 'POST', { name }))
          : await guard(() => api('players/whitelist', 'POST', { name }));
        if (result) {
          if (!await guard(refresh)) return;
          rememberChange(kind, name, true);
        }
        return;
      }
      if (!remove) return;
      const kind = remove.dataset.remove;
      const name = remove.dataset.name;
      const isOperator = kind === 'operator';
      if (!await dialog({
        title: isOperator ? `Retirer les droits admin de ${name} ?` : `Retirer ${name} de la whitelist ?`,
        confirmLabel: 'Confirmer',
        danger: true,
      })) return;
      const path = isOperator ? 'players/operators' : 'players/whitelist';
      if (await guard(() => api(`${path}/${encodeURIComponent(name)}`, 'DELETE'))) {
        if (!await guard(refresh)) return;
        rememberChange(kind, name, false);
      }
    });

    const off = on('server', (server) => {
      info.online = server.players;
      draw();
    });
    draw();
    return off;
  },
};

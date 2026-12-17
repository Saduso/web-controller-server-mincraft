import {
  $, $$, esc, api, on, store, guard, toast, dialog, upload, fmtSize, fmtDate, isOffline,
} from '../core.js';

export default {
  title: 'Mondes',
  async render(root) {
    root.innerHTML = `
      <h1 class="page-title">Mondes</h1>
      <p id="lock" class="warn hidden">Le serveur est allumé : arrête-le pour activer, réinitialiser, supprimer ou restaurer. Les sauvegardes restent possibles.</p>

      <section class="card">
        <div class="row-between"><h2>Mes mondes</h2><button class="btn small" id="newWorld">+ Nouveau monde</button></div>
        <div id="worlds"></div>
      </section>

      <section class="card">
        <h2>Importer un monde</h2>
        <p class="muted">Envoie un .zip contenant le dossier du monde (avec son <code>level.dat</code>).</p>
        <form id="importForm" class="inline-form">
          <input name="name" placeholder="Nom du monde" required pattern="[A-Za-z0-9][A-Za-z0-9 _.\\-]*" maxlength="64">
          <input name="file" type="file" accept=".zip" required>
          <button class="btn" type="submit">Importer</button>
        </form>
        <div id="upBar" class="bar hidden"><div></div></div>
      </section>

      <section class="card">
        <h2>Sauvegardes <span id="bkCount" class="pill">0</span></h2>
        <div id="backups"></div>
      </section>`;

    let data = { worlds: [] };
    let backups = [];

    async function load() {
      [data, { backups }] = await Promise.all([api('worlds'), api('backups')]);
      draw();
    }

    function draw() {
      const off = isOffline();
      $('#lock', root).classList.toggle('hidden', off);
      $('#newWorld', root).disabled = !off;
      $('#worlds', root).innerHTML = data.worlds.map((w) => `
        <div class="item" data-world="${esc(w.name)}">
          <div class="item-main">
            <strong>${esc(w.name)}</strong>
            ${w.active ? '<span class="pill ok">Actif</span>' : ''}
            ${w.exists ? '' : '<span class="pill">Pas encore généré</span>'}
            <div class="muted small">${w.exists ? `${fmtSize(w.size)} · modifié ${fmtDate(w.modified)}` : 'Sera créé au premier démarrage'}</div>
          </div>
          <div class="item-actions">
            ${!w.active ? `<button class="btn small" data-act="activate" ${off ? '' : 'disabled'}>Activer</button>` : ''}
            ${w.exists ? '<button class="btn small" data-act="backup">Sauvegarder</button>' : ''}
            ${w.exists || w.active ? `<button class="btn small danger" data-act="reset" ${off ? '' : 'disabled'}>Réinitialiser</button>` : ''}
            ${!w.active ? `<button class="btn small danger" data-act="delete" ${off ? '' : 'disabled'}>Supprimer</button>` : ''}
          </div>
        </div>`).join('') || '<p class="muted">Aucun monde.</p>';

      $('#bkCount', root).textContent = backups.length;
      $('#backups', root).innerHTML = backups.length ? backups.map((b) => `
        <div class="item" data-file="${esc(b.file)}">
          <div class="item-main"><strong>${esc(b.world)}</strong><div class="muted small">${fmtDate(b.date)} · ${fmtSize(b.size)}</div></div>
          <div class="item-actions">
            <a class="btn small" href="/api/backups/${encodeURIComponent(b.file)}/download">Télécharger</a>
            <button class="btn small" data-act="restore" ${off ? '' : 'disabled'}>Restaurer</button>
            <button class="btn small danger" data-act="delbk">Supprimer</button>
          </div>
        </div>`).join('') : '<p class="muted">Aucune sauvegarde pour le moment.</p>';
    }

    root.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const item = btn.closest('.item');
      const name = item.dataset.world;
      const file = item.dataset.file;

      if (act === 'activate') {
        if (await dialog({ title: `Activer « ${name} » ?`, text: 'Le serveur utilisera ce monde au prochain démarrage.', confirmLabel: 'Activer' })) {
          if (await guard(() => api('worlds/activate', 'POST', { name }))) { toast('Monde activé', 'ok'); load(); }
        }
      } else if (act === 'backup') {
        await guard(() => api('worlds/backup', 'POST', { name }));
      } else if (act === 'reset') {
        const r = await dialog({
          title: `Réinitialiser « ${name} » ?`, danger: true, confirmLabel: 'Réinitialiser',
          text: 'Le monde sera <strong>supprimé</strong> et un nouveau sera généré au prochain démarrage.',
          fields: [
            { name: 'backupFirst', type: 'checkbox', value: true, label: 'Faire une sauvegarde avant (recommandé)' },
            { name: 'seed', label: 'Nouvelle seed (facultatif)', placeholder: 'laisser vide pour aléatoire' },
          ],
        });
        if (r) await guard(() => api('worlds/reset', 'POST', { name, backupFirst: r.backupFirst, seed: r.seed }));
      } else if (act === 'delete') {
        if (await dialog({ title: `Supprimer « ${name} » ?`, danger: true, confirmLabel: 'Supprimer', text: 'Suppression définitive (aucune sauvegarde automatique).' })) {
          if (await guard(() => api(`worlds/${encodeURIComponent(name)}`, 'DELETE'))) { toast('Monde supprimé', 'ok'); load(); }
        }
      } else if (act === 'restore') {
        const r = await dialog({
          title: 'Restaurer cette sauvegarde ?', danger: true, confirmLabel: 'Restaurer',
          text: 'Le monde correspondant sera remplacé par le contenu de la sauvegarde.',
          fields: [{ name: 'backupFirst', type: 'checkbox', value: true, label: 'Sauvegarder l\'état actuel avant' }],
        });
        if (r) await guard(() => api(`backups/${encodeURIComponent(file)}/restore`, 'POST', { backupFirst: r.backupFirst }));
      } else if (act === 'delbk') {
        if (await dialog({ title: 'Supprimer cette sauvegarde ?', danger: true, confirmLabel: 'Supprimer' })) {
          if (await guard(() => api(`backups/${encodeURIComponent(file)}`, 'DELETE'))) load();
        }
      }
    });

    $('#newWorld', root).onclick = async () => {
      const r = await dialog({
        title: 'Nouveau monde', confirmLabel: 'Créer et activer',
        text: 'Le monde est généré au prochain démarrage. L\'ancien reste sur le disque.',
        fields: [
          { name: 'name', label: 'Nom', required: true, placeholder: 'ex : survie2' },
          { name: 'seed', label: 'Seed (facultatif)' },
        ],
      });
      if (r && await guard(() => api('worlds/activate', 'POST', { name: r.name, create: true, seed: r.seed }))) { toast('Nouveau monde prêt', 'ok'); load(); }
    };

    $('#importForm', root).onsubmit = async (e) => {
      e.preventDefault();
      if (!isOffline()) return toast('Arrête le serveur avant d\'importer un monde', 'error');
      const form = e.target;
      const file = form.file.files[0];
      const bar = $('#upBar', root);
      bar.classList.remove('hidden');
      const r = await guard(() => upload(`worlds/import?name=${encodeURIComponent(form.name.value.trim())}`, file, (p) => { bar.firstElementChild.style.width = `${Math.round(p * 100)}%`; }));
      bar.classList.add('hidden');
      if (r) form.reset();
    };

    const offs = [on('server', draw), on('taskdone', () => load().catch(() => {}))];
    await load();
    return () => offs.forEach((o) => o());
  },
};

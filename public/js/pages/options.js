import {
  $, esc, api, on, store, guard, toast,
} from '../core.js';

const T = (label, type = 'text', extra = {}) => ({ label, type, ...extra });
const GROUPS = [
  ['Général', {
    motd: T('Description (MOTD)', 'text', { help: 'Le message affiché dans la liste des serveurs.' }),
    'max-players': T('Joueurs max', 'number', { min: 1, max: 1000 }),
    gamemode: T('Mode de jeu', 'select', { options: { survival: 'Survie', creative: 'Créatif', adventure: 'Aventure', spectator: 'Spectateur' } }),
    difficulty: T('Difficulté', 'select', { options: { peaceful: 'Paisible', easy: 'Facile', normal: 'Normal', hard: 'Difficile' } }),
    hardcore: T('Hardcore', 'bool', { help: 'Un joueur qui meurt est banni.' }),
    pvp: T('PvP', 'bool'),
    'force-gamemode': T('Forcer le mode de jeu', 'bool', { help: 'Remet le mode de jeu à chaque connexion.' }),
  }],
  ['Accès', {
    'white-list': T('Liste blanche', 'bool', { help: 'Seuls les joueurs ajoutés (/whitelist add pseudo) peuvent entrer.' }),
    'online-mode': T('Vérifier les comptes Minecraft', 'bool', { help: 'Désactiver permet les versions piratées, mais n\'importe qui peut usurper un pseudo.' }),
  }],
  ['Monde', {
    'level-seed': T('Seed', 'text', { help: 'Appliquée à la création d\'un nouveau monde.' }),
    'view-distance': T('Distance de vue (chunks)', 'number', { min: 3, max: 32 }),
    'simulation-distance': T('Distance de simulation', 'number', { min: 3, max: 32 }),
    'spawn-protection': T('Protection du spawn (blocs)', 'number', { min: 0, max: 1000 }),
    'allow-nether': T('Nether activé', 'bool'),
    'spawn-monsters': T('Monstres', 'bool'),
    'spawn-animals': T('Animaux', 'bool'),
    'allow-flight': T('Autoriser le vol', 'bool', { help: 'Nécessaire pour certains mods (sinon les joueurs sont expulsés).' }),
    'enable-command-block': T('Blocs de commande', 'bool'),
  }],
];
const DEFAULTS = {
  'max-players': '20', gamemode: 'survival', difficulty: 'easy', hardcore: 'false', pvp: 'true', 'force-gamemode': 'false',
  'white-list': 'false', 'online-mode': 'true', 'view-distance': '10', 'simulation-distance': '10', 'spawn-protection': '16',
  'allow-nether': 'true', 'spawn-monsters': 'true', 'spawn-animals': 'true', 'allow-flight': 'false', 'enable-command-block': 'false',
};

function field(key, f, value) {
  const id = `opt-${key}`;
  let input;
  if (f.type === 'select') {
    input = `<select id="${id}" name="${key}">${Object.entries(f.options).map(([v, l]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  } else if (f.type === 'bool') {
    input = `<select id="${id}" name="${key}"><option value="true" ${value === 'true' ? 'selected' : ''}>Oui</option><option value="false" ${value !== 'true' ? 'selected' : ''}>Non</option></select>`;
  } else {
    input = `<input id="${id}" name="${key}" type="${f.type}" value="${esc(value)}" ${f.min != null ? `min="${f.min}" max="${f.max}"` : ''} autocomplete="off">`;
  }
  return `<div class="opt"><label for="${id}">${f.label}</label>${input}${f.help ? `<small class="muted">${f.help}</small>` : ''}</div>`;
}

export default {
  title: 'Options',
  async render(root) {
    const { values } = await api('properties');
    root.innerHTML = `
      <h1 class="page-title">Options</h1>
      <p id="lock" class="warn hidden">Le serveur doit être arrêté pour modifier les options.</p>
      <form id="form">
        ${GROUPS.map(([title, fields]) => `
          <section class="card"><h2>${title}</h2><div class="opts">
            ${Object.entries(fields).map(([k, f]) => field(k, f, values[k] ?? DEFAULTS[k] ?? '')).join('')}
          </div></section>`).join('')}
        <div class="sticky-save"><button class="btn primary" type="submit" id="save">Enregistrer</button><span id="msg" class="muted"></span></div>
      </form>`;

    const form = $('#form', root);
    const sync = () => {
      const off = store.server.status !== 'offline';
      $('#lock', root).classList.toggle('hidden', !off);
      [...form.elements].forEach((el) => { el.disabled = off; });
    };
    sync();

    form.onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const r = await guard(() => api('properties', 'PUT', { values: data }));
      if (r) { toast('Options enregistrées', 'ok'); $('#msg', root).textContent = 'Prises en compte au prochain démarrage.'; }
    };
    return on('server', sync);
  },
};

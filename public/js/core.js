// Outils partagés : API, événements, dialogues, notifications, état en direct.
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function fmtSize(n) {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}
export const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const fmtNum = (n) => new Intl.NumberFormat('fr-FR', { notation: n >= 10000 ? 'compact' : 'standard' }).format(n);
export function ago(ms) {
  if (!ms) return 'jamais';
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return 'à l\'instant';
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  return `il y a ${Math.floor(s / 86400)} j`;
}

// ---------- Événements ----------
const handlers = {};
export function on(evt, fn) {
  (handlers[evt] ||= new Set()).add(fn);
  return () => handlers[evt].delete(fn);
}
export function emit(evt, data) { (handlers[evt] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }); }

// ---------- État partagé ----------
export const store = {
  server: { status: 'offline', players: [], startedAt: null, simulated: false },
  task: null,
  logs: [],
};

// ---------- API ----------
export class ApiError extends Error {}

export async function api(path, method = 'GET', body) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') { emit('unauthorized'); throw new ApiError('Non connecté'); }
  if (!res.ok) throw new ApiError(data.error || `Erreur ${res.status}`);
  return data;
}

// Envoi d'un fichier avec progression (PUT en flux brut, le fichier n'est pas chargé en mémoire côté serveur)
export function upload(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/${path}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError('Envoi interrompu'));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* vide */ }
      if (xhr.status === 401) { emit('unauthorized'); return reject(new ApiError('Non connecté')); }
      if (xhr.status >= 400) return reject(new ApiError(data.error || `Erreur ${xhr.status}`));
      resolve(data);
    };
    xhr.send(file);
  });
}

// ---------- Notifications ----------
export function toast(msg, type = 'info', ms = 5000) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// Lance une action et affiche l'erreur éventuelle
export async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message || 'Erreur', 'error', 7000); return null; }
}

// ---------- Boîte de dialogue ----------
// fields : [{ name, label, type: 'text'|'checkbox'|'password'|'select', value, options, placeholder, required, help }]
export function dialog({ title, text = '', fields = [], confirmLabel = 'Confirmer', danger = false, hideCancel = false }) {
  const dlg = $('#dlg');
  const form = $('#dlgForm');
  form.innerHTML = `
    <h3>${esc(title)}</h3>
    ${text ? `<p class="muted">${text}</p>` : ''}
    ${fields.map((f) => (f.type === 'checkbox'
      ? `<label class="check"><input type="checkbox" name="${esc(f.name)}" ${f.value ? 'checked' : ''}> <span>${f.label}</span></label>`
      : f.type === 'select'
        ? `<label class="field"><span>${esc(f.label)}</span><select name="${esc(f.name)}">${(f.options || []).map((o) => `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`
        : `<label class="field"><span>${esc(f.label)}</span><input name="${esc(f.name)}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" ${f.required ? 'required' : ''} autocomplete="off"></label>`)
      + (f.help ? `<small class="muted">${f.help}</small>` : '')).join('')}
    <div class="dlg-actions">
      ${hideCancel ? '' : '<button type="button" class="btn" data-cancel>Annuler</button>'}
      <button type="submit" class="btn ${danger ? 'danger-solid' : 'primary'}" id="dlgOk">${esc(confirmLabel)}</button>
    </div>`;
  const requiredChecks = fields.filter((f) => f.type === 'checkbox' && f.required);
  const ok = $('#dlgOk', form);
  const sync = () => { ok.disabled = requiredChecks.some((f) => !form.elements[f.name].checked); };
  form.addEventListener('change', sync);
  sync();

  return new Promise((resolve) => {
    let result = null;
    const finish = () => { dlg.close(); };
    form.onsubmit = (e) => {
      e.preventDefault();
      result = {};
      for (const f of fields) {
        const el = form.elements[f.name];
        result[f.name] = f.type === 'checkbox' ? el.checked : el.value.trim();
      }
      finish();
    };
    $('[data-cancel]', form)?.addEventListener('click', finish);
    dlg.onclose = () => resolve(result);
    dlg.showModal();
    const first = form.querySelector('input:not([type=checkbox]), select');
    if (first) first.focus();
  });
}

export const isOffline = () => store.server.status === 'offline';
export const eulaLabel = 'J\'accepte l\'<a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noopener">EULA de Minecraft</a>';

// ---------- Tâches longues ----------
// Démarre une tâche côté serveur ; la progression arrive par WebSocket (barre en haut de page)
export async function startTask(promise) {
  const r = await guard(() => promise);
  return r && r.taskId;
}

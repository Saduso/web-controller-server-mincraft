// Une seule opération longue à la fois (backup, installation, téléchargement...), avec progression diffusée au navigateur.
const EventEmitter = require('events');
const { HttpError } = require('./util');

const bus = new EventEmitter();
let current = null;
let seq = 0;
let clearTimer = null;

function snapshot() {
  return current && {
    id: current.id, label: current.label, status: current.status,
    progress: current.progress, message: current.message, error: current.error,
  };
}
const emit = () => bus.emit('update', snapshot());
const isBusy = () => !!current && current.status === 'running';

function start(label, fn) {
  if (isBusy()) throw new HttpError(`Une autre opération est en cours : ${current.label}`, 409);
  clearTimeout(clearTimer);
  const t = { id: ++seq, label, status: 'running', progress: null, message: '', error: null };
  current = t;
  emit();

  let last = 0;
  const report = (progress, message) => {
    if (typeof progress === 'number') t.progress = Math.max(0, Math.min(1, progress));
    if (message !== undefined) t.message = message;
    const now = Date.now();
    if (now - last < 250 && !(t.progress >= 1)) return; // on évite d'inonder le navigateur
    last = now;
    emit();
  };

  Promise.resolve()
    .then(() => fn(report))
    .then((result) => { t.status = 'done'; t.progress = 1; t.message = (result && result.message) || ''; })
    .catch((e) => { t.status = 'error'; t.error = e.message || String(e); console.error(`[tâche] ${label} :`, e); })
    .finally(() => {
      emit();
      clearTimer = setTimeout(() => { if (current === t) { current = null; emit(); } }, 20000);
    });
  return t.id;
}

module.exports = { bus, start, snapshot, isBusy };

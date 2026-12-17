// Driver "simulate" : faux serveur Minecraft pour tester le panel sans Java ni jar.
const EventEmitter = require('events');

const NAMES = ['Steve', 'Alex', 'Creeper42', 'Notch_fan', 'Enderman'];
const ts = () => new Date().toTimeString().slice(0, 8);
const info = (msg) => `[${ts()} INFO]: ${msg}`;

class SimulateDriver extends EventEmitter {
  constructor(cfg = {}) {
    super();
    this.dryRun = cfg.simulateInstalls === true;
    this.status = 'offline';
    this.players = new Set();
    this.startedAt = null;
    this.timers = [];
    this.installation = null;
    this.installedMods = [];
  }

  _setStatus(s) { this.status = s; this.emit('status', this.getState()); }
  getState() {
    return { status: this.status, players: [...this.players], startedAt: this.startedAt, simulated: true };
  }
  getInstallation() { return this.installation || {}; }
  setInstallation(installation) { this.installation = { ...this.installation, ...installation }; }
  getSimulatedMods() { return this.installedMods.map((mod) => ({ ...mod })); }
  addSimulatedMod(mod) {
    const base = (name) => name.replace(/\.disabled$/, '');
    this.installedMods = this.installedMods.filter((item) => base(item.file) !== base(mod.file));
    this.installedMods.push({ enabled: true, size: 0, ...mod });
  }
  toggleSimulatedMod(file) {
    const base = file.replace(/\.disabled$/, '');
    const mod = this.installedMods.find((item) => item.file.replace(/\.disabled$/, '') === base);
    if (!mod) throw new Error('Fichier introuvable');
    mod.enabled = !mod.enabled;
    mod.file = mod.enabled ? base : `${base}.disabled`;
  }
  removeSimulatedMod(file) {
    const base = file.replace(/\.disabled$/, '');
    this.installedMods = this.installedMods.filter((item) => item.file.replace(/\.disabled$/, '') !== base);
  }
  clearSimulatedMods() { this.installedMods = []; }
  _later(ms, fn) { this.timers.push(setTimeout(fn, ms)); }
  _clear() { this.timers.forEach(clearTimeout); this.timers = []; }

  start() {
    if (this.status !== 'offline') throw new Error('Le serveur est déjà lancé');
    this._setStatus('starting');
    this.startedAt = Date.now();
    this.emit('log', info('Starting minecraft server version 1.21 (simulation)'));
    this._later(800, () => this.emit('log', info('Loading properties')));
    this._later(1600, () => this.emit('log', info('Preparing level "world"')));
    this._later(3000, () => {
      this.emit('log', info('Done (2.4s)! For help, type "help"'));
      this._setStatus('online');
      this._schedulePlayers();
    });
  }

  _schedulePlayers() {
    const tick = () => {
      if (this.status !== 'online') return;
      const free = NAMES.filter((n) => !this.players.has(n));
      if (this.players.size < 3 && free.length && Math.random() < 0.6) {
        const n = free[Math.floor(Math.random() * free.length)];
        this.players.add(n);
        this.emit('log', info(`${n} joined the game`));
        this.emit('status', this.getState());
      } else if (this.players.size) {
        const n = [...this.players][0];
        this.players.delete(n);
        this.emit('log', info(`${n} left the game`));
        this.emit('status', this.getState());
      }
      this._later(5000 + Math.random() * 5000, tick);
    };
    this._later(4000, tick);
  }

  stop() {
    if (this.status === 'offline') throw new Error('Le serveur est déjà arrêté');
    this._clear();
    this._setStatus('stopping');
    this.emit('log', info('Stopping the server'));
    this._later(1500, () => {
      this.emit('log', info('Saving worlds'));
    });
    this._later(2500, () => {
      this.players.clear();
      this.startedAt = null;
      this.emit('log', '[panel] Serveur arrêté (code 0)');
      this._setStatus('offline');
    });
  }

  sendCommand(cmd) {
    if (this.status === 'offline') throw new Error('Le serveur est arrêté');
    this.emit('log', info(`[Server] commande : ${cmd}`));
    if (cmd === 'list') {
      this.emit('log', info(`There are ${this.players.size} of a max of 20 players online: ${[...this.players].join(', ')}`));
    } else if (cmd === 'stop') {
      this.stop();
    }
  }
}

module.exports = SimulateDriver;

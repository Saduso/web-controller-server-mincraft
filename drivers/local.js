// Driver "local" : lance le serveur Minecraft comme processus enfant sur la machine où tourne le panel.
// Pour une autre VM plus tard, on pourra écrire drivers/ssh.js avec la même interface.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const state = require('../lib/state');

class LocalDriver extends EventEmitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.proc = null;
    this.status = 'offline'; // offline | starting | online | stopping
    this.players = new Set();
    this.startedAt = null;
  }

  _setStatus(s) {
    this.status = s;
    this.emit('status', this.getState());
  }

  getState() {
    return {
      status: this.status,
      players: [...this.players],
      startedAt: this.startedAt,
      simulated: false,
    };
  }

  _line(line) {
    if (!line) return;
    this.emit('log', line);
    if (/Done \(.*\)! For help/.test(line)) this._setStatus('online');
    let m = line.match(/: (\w+) joined the game/);
    if (m) { this.players.add(m[1]); this.emit('status', this.getState()); }
    m = line.match(/: (\w+) left the game/);
    if (m) { this.players.delete(m[1]); this.emit('status', this.getState()); }
  }

  start() {
    if (this.proc) throw new Error('Le serveur est déjà lancé');
    const { serverDir, jar, javaBin, javaArgs } = this.cfg;
    const modded = ['forge', 'neoforge'].includes(state.read().type);
    const launcher = process.platform === 'win32' ? 'run.bat' : 'run.sh';
    const serverFile = modded ? launcher : jar;
    if (!fs.existsSync(path.join(serverDir, serverFile))) {
      throw new Error('Aucune version de Minecraft installée : va dans la page « Versions » pour en installer une.');
    }
    let launchArgs = [...javaArgs, '-jar', jar, 'nogui'];
    if (modded) {
      const script = fs.readFileSync(path.join(serverDir, launcher), 'utf8');
      const match = script.match(/@((?:libraries[\\/])[\w./\\-]+(?:unix|win)_args\.txt)/i);
      if (!match) throw new Error(`Impossible de trouver le fichier d'arguments Java dans ${launcher}.`);
      const argsFile = match[1].replace(/[\\/]/g, path.sep);
      const argsPath = path.resolve(serverDir, argsFile);
      if (!argsPath.startsWith(path.resolve(serverDir) + path.sep) || !fs.existsSync(argsPath)) {
        throw new Error(`Fichier d'arguments Java introuvable : ${argsFile}`);
      }
      launchArgs = [
        ...(fs.existsSync(path.join(serverDir, 'user_jvm_args.txt')) ? ['@user_jvm_args.txt'] : []),
        ...javaArgs,
        `@${argsFile}`,
        'nogui',
      ];
    }
    const eula = fs.existsSync(path.join(serverDir, 'eula.txt')) ? fs.readFileSync(path.join(serverDir, 'eula.txt'), 'utf8') : '';
    if (!/^eula=true\s*$/m.test(eula)) {
      throw new Error('EULA non acceptée : réinstalle une version depuis la page « Versions » en cochant la case EULA.');
    }
    this.players.clear();
    this._setStatus('starting');
    this.startedAt = Date.now();
    this.proc = spawn(javaBin, launchArgs, { cwd: serverDir });
    let bufOut = '';
    const feed = (chunk) => {
      bufOut += chunk.toString();
      const lines = bufOut.split(/\r?\n/);
      bufOut = lines.pop();
      lines.forEach((l) => this._line(l));
    };
    this.proc.stdout.on('data', feed);
    this.proc.stderr.on('data', feed);
    this.proc.on('error', (e) => { this.emit('log', `[panel] Erreur : ${e.message}`); });
    this.proc.on('exit', (code) => {
      this.emit('log', `[panel] Serveur arrêté (code ${code})`);
      this.proc = null;
      this.players.clear();
      this.startedAt = null;
      this._setStatus('offline');
    });
  }

  stop() {
    if (!this.proc) throw new Error('Le serveur est déjà arrêté');
    this._setStatus('stopping');
    this.proc.stdin.write('stop\n');
    // filet de sécurité : kill si pas arrêté au bout de 60 s
    const p = this.proc;
    setTimeout(() => { if (this.proc === p) p.kill('SIGKILL'); }, 60000);
  }

  sendCommand(cmd) {
    if (!this.proc) throw new Error('Le serveur est arrêté');
    this.proc.stdin.write(cmd + '\n');
  }
}

module.exports = LocalDriver;

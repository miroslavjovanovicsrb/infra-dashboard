// SSH-Hilfsmodul: eine Verbindung pro Poll-Zyklus, Befehle sequenziell.
import { Client } from 'ssh2';
import fs from 'node:fs';
import os from 'node:os';

function resolveHome(p) {
  if (!p) return p;
  return p.replace(/^~(?=$|[\\/])/, os.homedir());
}

export function buildSshConfig(sshCfg, secrets) {
  const base = {
    host: sshCfg.host,
    port: sshCfg.port || 22,
    username: sshCfg.user,
    readyTimeout: 12000,
    keepaliveInterval: 5000,
  };
  if (sshCfg.keyPath) {
    const keyFile = resolveHome(sshCfg.keyPath);
    if (!fs.existsSync(keyFile)) return { error: `Schlüssel nicht gefunden: ${keyFile}` };
    base.privateKey = fs.readFileSync(keyFile);
    if (sshCfg.passphrase) base.passphrase = sshCfg.passphrase;
    return base;
  }
  if (sshCfg.passwordFromSecrets) {
    const pw = secrets?.[sshCfg.passwordFromSecrets] || process.env.HOMESERVER_SSH_PASSWORD;
    if (!pw) return { error: 'Kein Passwort hinterlegt (config/secrets.local.json oder ENV HOMESERVER_SSH_PASSWORD)' };
    base.password = pw;
    return base;
  }
  return { error: 'Keine SSH-Auth konfiguriert' };
}

// Führt eine Liste von Befehlen über EINE SSH-Sitzung aus.
// Rückgabe: Array [{ ok, code, stdout, stderr, error? }] in gleicher Reihenfolge.
export function runRemoteSession(sshConfig, commands, perCommandTimeoutMs = 25000) {
  return new Promise((resolve) => {
    const conn = new Client();
    const results = [];
    let settled = false;
    const settle = () => { if (!settled) { settled = true; try { conn.end(); } catch {} resolve(results); } };

    const overall = setTimeout(() => {
      while (results.length < commands.length) results.push({ ok: false, error: 'Gesamt-Timeout' });
      settle();
    }, perCommandTimeoutMs * commands.length + 15000);

    conn.on('ready', () => {
      const runNext = (i) => {
        if (i >= commands.length) { clearTimeout(overall); settle(); return; }
        let cmdDone = false;
        const timer = setTimeout(() => {
          if (!cmdDone) { cmdDone = true; results.push({ ok: false, error: 'Befehls-Timeout' }); runNext(i + 1); }
        }, perCommandTimeoutMs);
        conn.exec(commands[i], (err, stream) => {
          if (err) {
            clearTimeout(timer);
            if (!cmdDone) { cmdDone = true; results.push({ ok: false, error: String(err) }); }
            runNext(i + 1);
            return;
          }
          let out = '', errOut = '';
          stream.on('data', (d) => { out += d.toString(); });
          stream.stderr.on('data', (d) => { errOut += d.toString(); });
          stream.on('close', (code) => {
            clearTimeout(timer);
            if (!cmdDone) { cmdDone = true; results.push({ ok: code === 0, code, stdout: out, stderr: errOut }); }
            runNext(i + 1);
          });
        });
      };
      runNext(0);
    });
    conn.on('error', (e) => {
      clearTimeout(overall);
      while (results.length < commands.length) results.push({ ok: false, error: `SSH: ${e.message || e}` });
      settle();
    });
    conn.connect(sshConfig);
  });
}

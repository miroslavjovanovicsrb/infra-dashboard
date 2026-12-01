// Konsistenz-Check: gleicht Live-Daten beider Server ab.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSshConfig, runRemoteSession } from '../server/ssh.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secrets = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'secrets.local.json'), 'utf8'));

const CMDS = {
  acemagic: [
    'hostname; uname -r; uptime -p',
    'ip -4 addr show | grep -oP "inet \\K[0-9.]+" | grep -v "^127" | tr "\\n" " "; echo',
    'systemctl list-unit-files --type=service --no-legend | grep -c "^ah-.*enabled\\|^ah-.*static\\|^ah-" ; systemctl list-unit-files --no-legend "ah-*.service" | wc -l; systemctl list-unit-files --no-legend "ah-*.service" | awk "{print \\$1}" | tr "\\n" " "; echo',
    'systemctl list-unit-files --no-legend "demo-*.service" "talos*.service" | awk "{print \\$1, \\$2}"',
    'ss -tlnp 2>/dev/null | awk "{print \\$4}" | grep -oE "[0-9]+$" | sort -un | tr "\\n" " "; echo',
    'ls -d /home/serveradmin /home/samshare /home/demo /home/jovanovic 2>&1',
    'ls /home/demo/talos-demo/webhost/data/fahrzeuge.json /home/demo/talos-demo/updates/ARGOS-Demo-v1.0.1.apk /home/demo/Inbox 2>&1',
    'docker ps --format "{{.Names}}" | tr "\\n" " "; echo',
    'systemctl show talos.service -p ActiveState; systemctl show talos-demo.service -p ActiveState; systemctl show demo-kette.service -p ActiveState,MainPID; ps -o cmd= -p $(systemctl show demo-kette.service -p MainPID --value) 2>/dev/null | head -c 200',
    'tailscale ip -4 2>/dev/null',
  ],
  homeserver: [
    'hostname; uname -r; lsb_release -ds 2>/dev/null',
    'lscpu | grep -m1 "Model name"; nproc',
    'systemctl list-unit-files --no-legend "ha-*.service" "ha-*.timer" | awk "{print \\$1, \\$2}"',
    'systemctl show ha-auto-update.timer -p NextElapseUSecRealtime,LastTriggerUSec,ActiveState 2>/dev/null',
    'ls -d /home/jovanovic/homeassistant/config /home/jovanovic/ha-auto-update.sh /home/jovanovic/ha-update.log 2>&1; ls /home/jovanovic/ha-manual-backup-*.tar.gz 2>/dev/null | head -3; ls /home/jovanovic/homeassistant/config/backups/ 2>/dev/null | tail -3',
    'cat /home/jovanovic/homeassistant/config/.HA_VERSION 2>/dev/null; ls /home/jovanovic/homeassistant/config/.storage/core.config_entries 2>/dev/null && grep -o \'"domain\\":\\s*\\"[^\\"]*\\"\' /home/jovanovic/homeassistant/config/.storage/core.config_entries | cut -d\\" -f4 | sort -u | tr "\\n" " "; echo',
    'ss -tln | awk "{print \\$4}" | grep -oE "[0-9]+$" | sort -un | tr "\\n" " "; echo',
    'tailscale ip -4 2>/dev/null',
  ],
};

async function run(id, host, sshPartial) {
  const cfg = { ...buildSshConfig(sshPartial, secrets), host };
  const outs = await runRemoteSession(cfg, CMDS[id], 20000);
  console.log(`\n===== ${id} =====`);
  outs.forEach((o, i) => {
    const txt = (o.stdout || o.error || '').trim();
    console.log(`--- [${i}] ${txt || '(leer)'}`);
  });
}

await run('acemagic', '100.64.0.10', { user: 'serveradmin', keyPath: '~/.ssh/id_ed25519' });
await run('homeserver', '100.64.0.20', { user: 'jovanovic', passwordFromSecrets: 'homeserverPassword' });
process.exit(0);

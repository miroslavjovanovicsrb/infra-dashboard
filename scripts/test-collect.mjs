// Einmaliger Collector-Test: node scripts/test-collect.mjs [serverId]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectServer } from '../server/collector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'servers.json'), 'utf8'));
let secrets = {};
try { secrets = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'secrets.local.json'), 'utf8')); } catch {}

const id = process.argv[2] || 'acemagic';
const srv = config.servers.find((s) => s.id === id);
if (!srv) { console.error('Unbekannte Server-ID:', id); process.exit(1); }

const snap = await collectServer(srv, secrets, new Map());
const { services, timers, disks, folders, docker, haUpdateLog, ...rest } = snap;
console.log(JSON.stringify(rest, null, 2));
console.log('--- services:', services?.length, services?.map((s) => `${s.unit}=${s.active}/${s.sub}`).slice(0, 30));
console.log('--- timers:', timers?.length, timers?.slice(0, 3));
console.log('--- disks:', disks);
console.log('--- folders:', folders);
console.log('--- docker:', docker);
if (haUpdateLog) console.log('--- haUpdateLog:', haUpdateLog);

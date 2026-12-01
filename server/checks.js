// Netzwerk-Checks vom Dashboard-Rechner aus: TCP-Ports, HTTP-URLs, TLS-Zertifikat.
import net from 'node:net';
import tls from 'node:tls';

export function checkTcp(host, port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      try { sock.destroy(); } catch {}
      resolve({ host, port, ok, ms: Date.now() - started });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

export async function checkHttp(url, timeoutMs = 8000) {
  const started = Date.now();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', method: 'GET' });
    clearTimeout(t);
    await res.arrayBuffer().catch(() => {});
    return { url, ok: res.status >= 200 && res.status < 400, status: res.status, ms: Date.now() - started };
  } catch (e) {
    return { url, ok: false, status: null, ms: Date.now() - started, error: String(e.message || e) };
  }
}

export function checkCert(host, port = 443, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port, servername: host, timeout: timeoutMs }, () => {
      const cert = sock.getPeerCertificate();
      sock.end();
      if (!cert || !cert.valid_to) return resolve({ host, ok: false, error: 'kein Zertifikat' });
      const expires = new Date(cert.valid_to);
      const daysLeft = Math.floor((expires.getTime() - Date.now()) / 86400000);
      resolve({ host, ok: true, expires: expires.toISOString().slice(0, 10), daysLeft, issuer: cert.issuer?.O || null });
    });
    sock.on('error', (e) => resolve({ host, ok: false, error: String(e.message || e) }));
    sock.on('timeout', () => { sock.destroy(); resolve({ host, ok: false, error: 'timeout' }); });
  });
}

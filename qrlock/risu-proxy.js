'use strict';
// ทางผ่าน /risu/* จากจอลูกค้าไปยังริสุแอดส์ (คอมหลังร้าน) — ให้แท็บเล็ตเห็นเป็น origin เดียวกับเคาน์เตอร์
// ไม่มี logic การเงิน ไม่แตะ inbox/relay/พิมพ์สลิป · ปิดฟีเจอร์ = 404 เสมอ
const http = require('http');
const net = require('net');

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/; // IP หรือชื่อโฮสต์ล้วน (ห้าม / : @ ช่องว่าง ขึ้นบรรทัดใหม่)
const PREFIX = '/risu';

// คืน path ปลายทาง (รวม query) หรือ null ถ้าไม่ใช่ /risu/... หรือไม่ปลอดภัย
function targetPath(rawUrl) {
  const u = rawUrl || '';
  if (!u.startsWith(PREFIX + '/')) return null;
  const rest = u.slice(PREFIX.length); // เริ่มด้วย '/'
  const q = rest.indexOf('?');
  const pathPart = q < 0 ? rest : rest.slice(0, q);
  let dec;
  try { dec = decodeURIComponent(pathPart); } catch (e) { return null; }
  if (/[\u0000\\]/.test(dec) || dec.split('/').some((s) => s === '..' || s === '.')) return null;
  return rest;
}

function createRisuProxy({ getConfig = () => ({ enabled: false }), timeoutMs = 3000 } = {}) {
  function resolve(req) {
    const c = getConfig() || {};
    if (!c.enabled || !HOST_RE.test(String(c.host || ''))) return null;
    const port = parseInt(c.port, 10) || 8090;
    const p = targetPath(req.url);
    if (!p) return null;
    return { host: c.host, port, path: p, counter: c.counter ? encodeURIComponent(String(c.counter)) : '' };
  }

  // true = จัดการแล้ว (ตอบเอง) ; false = ไม่ใช่ทางผ่าน ให้ทางเดิมทำต่อ
  function handleHttp(req, res) {
    const isRisu = (req.url || '').startsWith(PREFIX + '/') || (req.url || '') === PREFIX;
    if (!isRisu) return false;
    const t = resolve(req);
    if (!t) { res.writeHead(404); res.end('not found'); return true; }
    const headers = { accept: req.headers.accept || '*/*' };
    for (const k of ['range', 'if-none-match', 'if-modified-since', 'accept-encoding']) if (req.headers[k]) headers[k] = req.headers[k];
    if (t.counter) headers['x-counter'] = t.counter;
    let done = false;
    const fail = () => { if (done) return; done = true; if (!res.headersSent) { res.writeHead(502); res.end('risu unavailable'); } else res.destroy(); };
    const up = http.request({ host: t.host, port: t.port, path: t.path, method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, timeout: timeoutMs }, (r) => {
      done = true; up.setTimeout(0);
      const h = { ...r.headers }; delete h.connection; delete h['transfer-encoding'];
      res.writeHead(r.statusCode, h); r.pipe(res);
      r.on('error', () => res.destroy());
    });
    up.on('timeout', () => { up.destroy(); fail(); });
    up.on('error', fail);
    res.on('close', () => up.destroy());
    up.end();
    return true;
  }

  // true = รับไปจัดการแล้ว (รวมกรณีตัดทิ้ง) ; false = ไม่ใช่ /risu/ws
  function handleUpgrade(req, socket, head) {
    if ((req.url || '').split('?')[0] !== PREFIX + '/ws') return false;
    const t = resolve(req);
    if (!t) { socket.destroy(); return true; }
    const up = net.connect({ host: t.host, port: t.port });
    up.setTimeout(timeoutMs, () => { if (!up.connecting) return; up.destroy(); socket.destroy(); });
    up.on('connect', () => {
      up.setTimeout(0);
      const lines = [req.method + ' ' + t.path.replace(/^\/ws/, '/ws') + ' HTTP/1.1'];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        if (/^(host|x-counter)$/i.test(k)) continue;
        lines.push(k + ': ' + req.rawHeaders[i + 1]);
      }
      lines.push('Host: ' + t.host + ':' + t.port);
      if (t.counter) lines.push('X-Counter: ' + t.counter);
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    const kill = () => { up.destroy(); socket.destroy(); };
    up.on('error', kill); socket.on('error', kill); up.on('close', kill); socket.on('close', kill);
    return true;
  }
  return { handleHttp, handleUpgrade, targetPath };
}
module.exports = { createRisuProxy, targetPath, HOST_RE };

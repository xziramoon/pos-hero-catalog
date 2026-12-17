'use strict';
// เว็บเซิร์ฟเวอร์เล็ก + WebSocket (ส่งออกอย่างเดียว) สำหรับจอฝั่งลูกค้า — ไม่พึ่งไลบรารีนอก
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createRisuProxy } = require('./risu-proxy');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(text) {
  const p = Buffer.from(text, 'utf8');
  const h = p.length < 126 ? Buffer.from([0x81, p.length])
    : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([h, p]);
}

// โฆษณาบนจอลูกค้า: ไฟล์อยู่ในโฟลเดอร์ adsDir (userData/ads) เจ้าของร้านแค่หย่อนไฟล์ ไม่มี ads.json ก็แสดงทุกไฟล์ในโฟลเดอร์
const AD_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm' };
const AD_MAX_ITEMS = 50;
const RISU_CLIPS = ['welcome', 'thanks', 'paid', 'qr', 'expired', 'scan'].map((n) => '/assets/risu-' + n + '.mp4');

// ชื่อไฟล์ต้องเป็นชื่อล้วน (ห้าม / \ .. และต้องเป็นนามสกุลที่อนุญาต) กัน path traversal
function adName(n) {
  if (typeof n !== 'string' || !n || n.length > 200 || /[\\/\u0000]/.test(n) || n.startsWith('.')) return null;
  return AD_TYPES[path.extname(n).toLowerCase()] ? n : null;
}

function readAdsManifest(adsDir) {
  if (!adsDir) return { items: [] };
  let items = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(adsDir, 'ads.json'), 'utf8'));
    if (j && Array.isArray(j.items)) items = j.items.filter((a) => a && adName(a.file)).slice(0, AD_MAX_ITEMS);
  } catch (e) { /* ไม่มี/อ่านไม่ได้ → ใช้รายชื่อไฟล์ในโฟลเดอร์ */ }
  if (!items) {
    try { items = fs.readdirSync(adsDir).filter((f) => adName(f)).sort().slice(0, AD_MAX_ITEMS).map((file) => ({ file })); } catch (e) { items = []; }
  }
  return { items };
}

function serveAd(adsDir, name, req, res) {
  const ok = adsDir && adName(name);
  serveRange(ok ? path.join(adsDir, name) : null, ok ? AD_TYPES[path.extname(name).toLowerCase()] : null, 'no-cache', req, res);
}

// ส่งไฟล์แบบรองรับ Range (วิดีโอบน iPad/Safari ต้องใช้) — file=null → 404
function serveRange(file, type, cache, req, res) {
  fs.stat(file || '', (err, st) => {
    if (!file || err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache };
    let start = 0, end = st.size - 1, code = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) { // วิดีโอบน iPad/Safari ต้องรองรับ Range
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else { start = Math.max(0, st.size - Number(m[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
      code = 206; base['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
    }
    base['Content-Length'] = end - start + 1;
    res.writeHead(code, base);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(file, { start, end });
    rs.on('error', () => res.destroy());
    rs.pipe(res);
  });
}

// getExtraMessages: ข้อความเสริมที่จอใหม่ต้องได้ตอนต่อ (เช่น กล่องสมาชิก LINE) — ส่งต่อจาก getLastMessage
function createDisplayServer({ port = 8080, heartbeatMs = 10000, getLastMessage = () => ({ type: 'idle' }), getExtraMessages = () => [], assetsDir = __dirname, adsDir = null, getRisuAds = () => ({ enabled: false }), risuTimeoutMs = 3000 } = {}) {
  const risu = createRisuProxy({ getConfig: getRisuAds, timeoutMs: risuTimeoutMs });
  const clients = new Set();
  let hb = null;
  const files = { '/display': ['display.html', 'text/html; charset=utf-8'], '/qrcode.js': ['vendor/qrcode.js', 'application/javascript'], '/assets/risu-sheet.jpg': ['assets/risu-sheet.jpg', 'image/jpeg'] };
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    if (risu.handleHttp(req, res)) return; // /risu/* -> ริสุแอดส์ (ปิดฟีเจอร์ = 404)
    if (url === '/time') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ now: Date.now() })); } // นาฬิกากลางให้จอทุกเครื่องซิงก์โฆษณา
    if (url === '/ads.json') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(readAdsManifest(adsDir))); }
    if (url.startsWith('/ads/')) { let n = null; try { n = decodeURIComponent(url.slice(5)); } catch (e) { /* ชื่อเสีย */ } return serveAd(adsDir, n, req, res); }
    // คลิปมาสคอตเคลื่อนไหว (ชื่อตายตัว ไม่รับชื่อจากผู้ใช้) — แคช 1 ชม. ไม่ต้องโหลดใหม่ทุกครั้งที่เปลี่ยนหน้า
    if (RISU_CLIPS.includes(url)) return serveRange(path.join(assetsDir, url.slice(1)), 'video/mp4', 'max-age=3600', req, res);
    // แอปจอลูกค้า (Android) อัปเดตตัวเองจากเคาน์เตอร์ — ชื่อไฟล์ตายตัว 2 ไฟล์ (ไม่มีไฟล์ = 404 แอปไม่อัปเดต)
    if (url === '/app/version.json') return serveRange(path.join(assetsDir, 'app', 'version.json'), 'application/json; charset=utf-8', 'no-store', req, res);
    if (url === '/app/display.apk') return serveRange(path.join(assetsDir, 'app', 'display.apk'), 'application/vnd.android.package-archive', 'no-store', req, res);
    const f = files[url] || (url === '/' ? files['/display'] : null);
    if (!f) { res.writeHead(404); return res.end('not found'); }
    fs.readFile(path.join(assetsDir, f[0]), (err, buf) => {
      if (err) { res.writeHead(500); return res.end('error'); }
      res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'no-store' }); res.end(buf);
    });
  });
  server.on('upgrade', (req, socket, head) => {
    if (risu.handleUpgrade(req, socket, head)) return;
    const key = req.headers['sec-websocket-key'];
    if (!key || (req.url || '').split('?')[0] !== '/ws') return socket.destroy();
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    clients.add(socket);
    const drop = () => { clients.delete(socket); };
    socket.on('close', drop); socket.on('error', drop);
    socket.on('data', (d) => { // รับแค่ close / ping — จอไม่มีตรรกะการเงิน
      const op = d[0] & 0x0f;
      if (op === 8) { try { socket.end(); } catch (e) { /* ignore */ } drop(); }
      else if (op === 9) { try { socket.write(Buffer.from([0x8a, 0])); } catch (e) { /* ignore */ } }
    });
    try { socket.write(frame(JSON.stringify(getLastMessage()))); } catch (e) { drop(); }
    try { for (const m of getExtraMessages() || []) socket.write(frame(JSON.stringify(m))); } catch (e) { /* ignore */ }
  });
  return {
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        // heartbeat: จอฝั่งมือถือใช้เช็กว่าสายยังอยู่ (มือถือหลับ/สัญญาณหลุดแบบเงียบ onclose จะไม่ทำงาน)
        hb = setInterval(() => { const f = frame('{"type":"ping"}'); for (const c of [...clients]) { try { c.write(f); } catch (e) { clients.delete(c); } } }, heartbeatMs);
        if (hb.unref) hb.unref();
        resolve(server.address().port);
      });
    }),
    stop: () => new Promise((resolve) => {
      clearInterval(hb); hb = null; for (const c of clients) { try { c.destroy(); } catch (e) { /* ignore */ } } clients.clear(); server.close(() => resolve()); }),
    broadcast(msg) { const f = frame(JSON.stringify(msg)); for (const c of [...clients]) { try { c.write(f); } catch (e) { clients.delete(c); } } },
    clientCount: () => clients.size
  };
}
module.exports = { createDisplayServer, frame, adName, readAdsManifest };

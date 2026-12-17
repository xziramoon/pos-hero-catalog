'use strict';
// ทางผ่าน /risu/* ไปริสุแอดส์: ส่งต่อได้, Range, 502 ตอนปลายทางปิด, 404 ตอนปิดฟีเจอร์/โฮสต์ไม่ถูกต้อง, path traversal, WebSocket
const assert = require('assert');
const http = require('http');
const net = require('net');
const { createDisplayServer } = require('../qrlock/display-server');

function get(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ port, path: p, headers }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() }));
    }).on('error', reject);
  });
}

(async () => {
  const seen = [];
  const risu = http.createServer((req, res) => {
    seen.push({ url: req.url, counter: req.headers['x-counter'], range: req.headers.range });
    if (req.url === '/media/a.bin' && req.headers.range) { res.writeHead(206, { 'Content-Range': 'bytes 2-4/10' }); return res.end('234'); }
    if (req.url === '/hang') return; // ไม่ตอบ
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, url: req.url }));
  });
  risu.on('upgrade', (req, socket) => { socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nPONG'); });
  await new Promise((r) => risu.listen(0, '127.0.0.1', r));
  const rport = risu.address().port;

  let conf = { enabled: true, host: '127.0.0.1', port: rport, counter: 'เคาน์เตอร์ 1' };
  const ds = createDisplayServer({ port: 0, getRisuAds: () => conf, risuTimeoutMs: 400 });
  const port = await ds.start();

  // ส่งต่อได้ + ตัด /risu ออก + query ตามไป + ใส่ X-Counter (เข้ารหัสเพราะ header ต้องเป็น ASCII)
  let r = await get(port, '/risu/api/health?x=1');
  assert.strictEqual(r.status, 200); assert.strictEqual(JSON.parse(r.body).url, '/api/health?x=1');
  assert.strictEqual(decodeURIComponent(seen[0].counter), 'เคาน์เตอร์ 1');

  // Range ผ่านไปถึงปลายทางและสถานะ 206 กลับมา
  r = await get(port, '/risu/media/a.bin', { Range: 'bytes=2-4' });
  assert.strictEqual(r.status, 206); assert.strictEqual(r.body, '234'); assert.strictEqual(seen[seen.length - 1].range, 'bytes=2-4');

  // ปลายทางไม่ตอบ -> 502 ภายใน timeout
  const t0 = Date.now(); r = await get(port, '/risu/hang');
  assert.strictEqual(r.status, 502); assert.ok(Date.now() - t0 < 2000);

  // path traversal / ตัวเข้ารหัสแปลกๆ -> 404 และไม่ส่งไปถึงปลายทาง
  const before = seen.length;
  for (const p of ['/risu/../ads.json', '/risu/%2e%2e/x', '/risu/a/..%2f..%2fb', '/risu/a%00b', '/risu/%zz']) assert.strictEqual((await get(port, p)).status, 404, p);
  assert.strictEqual(seen.length, before);

  // /risu เปล่าๆ ไม่ใช่ทางผ่าน และของเดิมยังทำงาน
  assert.strictEqual((await get(port, '/ads.json')).status, 200);
  assert.strictEqual((await get(port, '/risuX/api/health')).status, 404);

  // ปลายทางปิด (พอร์ตไม่มีคนฟัง) -> 502
  conf = { ...conf, port: 1 }; assert.strictEqual((await get(port, '/risu/api/health')).status, 502);

  // ปิดฟีเจอร์ -> 404 / host แปลก -> 404 (ไม่ยิงออกไปไหน)
  conf = { enabled: false, host: '127.0.0.1', port: rport }; assert.strictEqual((await get(port, '/risu/api/health')).status, 404);
  for (const host of ['', 'a b', '127.0.0.1/x', 'evil.com:80@x', 'a\r\nb']) { conf = { enabled: true, host, port: rport }; assert.strictEqual((await get(port, '/risu/api/health')).status, 404, host); }

  // WebSocket upgrade /risu/ws ถูกส่งต่อ; ปิดฟีเจอร์แล้วถูกตัด
  conf = { enabled: true, host: '127.0.0.1', port: rport, counter: 'A' };
  const got = await new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write('GET /risu/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    let b = ''; s.on('data', (d) => { b += d; if (b.includes('PONG')) { s.destroy(); resolve(b); } }); s.on('close', () => resolve(b)); setTimeout(() => { s.destroy(); resolve(b); }, 2000);
  });
  assert.ok(got.startsWith('HTTP/1.1 101') && got.includes('PONG'), 'ws ผ่านทาง');
  conf = { enabled: false }; 
  const closed = await new Promise((resolve) => { const s = net.connect(port, '127.0.0.1', () => s.write('GET /risu/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\n\r\n')); s.on('close', () => resolve(true)); s.on('data', () => resolve(false)); setTimeout(() => resolve(false), 2000); });
  assert.ok(closed, 'ปิดฟีเจอร์แล้ว ws ต้องถูกตัด');

  console.log('risu-proxy.test.js passed');
  process.exit(0); // ไม่รอ keep-alive ของ http.get (stop() เดิมรอปิดการเชื่อมต่อค้าง)
})().catch((e) => { console.error(e); process.exit(1); });

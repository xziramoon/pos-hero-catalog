'use strict';
// โฆษณาบนจอลูกค้า: /ads.json (มี/ไม่มี ads.json), /ads/<ไฟล์> (Range, กัน path traversal, นามสกุลที่อนุญาต)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createDisplayServer, adName, readAdsManifest } = require('../qrlock/display-server');

function get(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ port, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

(async () => {
  assert.strictEqual(adName('a.jpg'), 'a.jpg');
  assert.strictEqual(adName('ข้อความ.PNG'), 'ข้อความ.PNG');
  for (const bad of ['../a.jpg', 'a/b.jpg', 'a' + String.fromCharCode(92) + 'b.jpg', 'a.exe', '.hidden.jpg', '', 'a.jpg\u0000.exe', null, 5]) assert.strictEqual(adName(bad), null, String(bad));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-'));
  assert.deepStrictEqual(readAdsManifest(null), { items: [] });
  assert.deepStrictEqual(readAdsManifest(path.join(dir, 'nope')), { items: [] });

  fs.writeFileSync(path.join(dir, 'b.png'), 'PNGDATA');
  fs.writeFileSync(path.join(dir, 'a.mp4'), '0123456789');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.deepStrictEqual(readAdsManifest(dir).items.map((i) => i.file), ['a.mp4', 'b.png']); // ไม่มี ads.json → รายชื่อไฟล์

  fs.writeFileSync(path.join(dir, 'ads.json'), JSON.stringify({ items: [{ file: 'b.png', seconds: 5, screens: ['idle'] }, { file: '../evil.png' }, { file: 'x.exe' }] }));
  assert.deepStrictEqual(readAdsManifest(dir).items, [{ file: 'b.png', seconds: 5, screens: ['idle'] }]);
  fs.writeFileSync(path.join(dir, 'ads.json'), '{broken');
  assert.strictEqual(readAdsManifest(dir).items.length, 2); // json เสีย → ถอยไปใช้รายชื่อไฟล์

  const srv = createDisplayServer({ port: 0, adsDir: dir });
  const port = await srv.start();
  const tm = await get(port, '/time'); // นาฬิกากลางให้จอทุกเครื่องซิงก์โฆษณา
  assert.strictEqual(tm.status, 200);
  assert.ok(Math.abs(JSON.parse(tm.body.toString()).now - Date.now()) < 5000);
  assert.strictEqual(tm.headers['cache-control'], 'no-store');
  let r = await get(port, '/ads.json');
  assert.strictEqual(r.status, 200); assert.ok(/json/.test(r.headers['content-type']));
  assert.strictEqual(JSON.parse(r.body.toString()).items.length, 2);

  r = await get(port, '/ads/b.png');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers['content-type'], 'image/png'); assert.strictEqual(r.body.toString(), 'PNGDATA');

  r = await get(port, '/ads/a.mp4', { Range: 'bytes=2-5' });
  assert.strictEqual(r.status, 206); assert.strictEqual(r.body.toString(), '2345'); assert.strictEqual(r.headers['content-range'], 'bytes 2-5/10');
  r = await get(port, '/ads/a.mp4', { Range: 'bytes=-3' });
  assert.strictEqual(r.status, 206); assert.strictEqual(r.body.toString(), '789');
  r = await get(port, '/ads/a.mp4', { Range: 'bytes=50-' });
  assert.strictEqual(r.status, 416);

  for (const bad of ['/ads/..%2Fads.json', '/ads/..%2F..%2Fdisplay.html', '/ads/notes.txt', '/ads/missing.png', '/ads/%E0%A4%A']) {
    r = await get(port, bad); assert.strictEqual(r.status, 404, bad);
  }
  await srv.stop();

  const off = createDisplayServer({ port: 0 }); // ไม่ตั้ง adsDir = ปิดโฆษณา
  const p2 = await off.start();
  assert.deepStrictEqual(JSON.parse((await get(p2, '/ads.json')).body.toString()), { items: [] });
  assert.strictEqual((await get(p2, '/ads/b.png')).status, 404);
  await off.stop();

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('display-ads tests passed');
})().catch((e) => { console.error(e); process.exit(1); });

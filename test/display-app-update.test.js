'use strict';
// แอปจอลูกค้า (Android) อัปเดตตัวเองจากเคาน์เตอร์: /app/version.json + /app/display.apk จาก <assetsDir>/app/
// ไม่มีไฟล์ = 404 (แอปเงียบ ไม่อัปเดต), ชื่ออื่นใน /app ไม่ถูกเสิร์ฟ
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createDisplayServer } = require('../qrlock/display-server');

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispapp-'));
  // ยังไม่มีโฟลเดอร์ app → 404
  let srv = createDisplayServer({ port: 0, assetsDir: dir });
  let port = await srv.start();
  try {
    assert.strictEqual((await get(port, '/app/version.json')).status, 404);
    assert.strictEqual((await get(port, '/app/display.apk')).status, 404);
  } finally { await srv.stop(); }

  fs.mkdirSync(path.join(dir, 'app'));
  const apk = Buffer.alloc(5000, 7);
  fs.writeFileSync(path.join(dir, 'app', 'display.apk'), apk);
  fs.writeFileSync(path.join(dir, 'app', 'version.json'), '{"versionCode":2,"versionName":"1.0.1","sha256":"' + 'a'.repeat(64) + '","size":5000}');
  fs.writeFileSync(path.join(dir, 'app', 'other.apk'), 'x');
  fs.writeFileSync(path.join(dir, 'display.html'), '<html>');
  srv = createDisplayServer({ port: 0, assetsDir: dir });
  port = await srv.start();
  try {
    const v = await get(port, '/app/version.json');
    assert.strictEqual(v.status, 200);
    assert.match(v.headers['content-type'], /^application\/json/);
    assert.strictEqual(v.headers['cache-control'], 'no-store');
    assert.strictEqual(JSON.parse(v.body).versionCode, 2);

    const a = await get(port, '/app/display.apk');
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.headers['content-type'], 'application/vnd.android.package-archive');
    assert.strictEqual(a.body.length, 5000);
    const part = await get(port, '/app/display.apk', { Range: 'bytes=0-99' });
    assert.strictEqual(part.status, 206);
    assert.strictEqual(part.headers['content-range'], 'bytes 0-99/5000');

    for (const bad of ['/app/other.apk', '/app/../display.html', '/app/..%2Fdisplay.html', '/app/', '/app/version.json.bak']) {
      assert.strictEqual((await get(port, bad)).status, 404, bad);
    }
  } finally { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('display-app-update: ok');
})().catch((e) => { console.error(e); process.exit(1); });

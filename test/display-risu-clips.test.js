'use strict';
// คลิปมาสคอตเคลื่อนไหวบนจอลูกค้า: /assets/risu-*.mp4 เสิร์ฟได้ (Range สำหรับ iPad), ชื่ออื่นใน /assets ไม่ถูกเสิร์ฟ, display.html ใช้คลิปพร้อมภาพนิ่งสำรอง
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { createDisplayServer } = require('../qrlock/display-server');

const QR = path.join(__dirname, '..', 'qrlock');
const CLIPS = ['welcome', 'thanks', 'paid', 'qr', 'expired', 'scan'];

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
  for (const n of CLIPS) {
    const f = path.join(QR, 'assets', 'risu-' + n + '.mp4');
    assert.ok(fs.existsSync(f), 'missing clip ' + f);
    assert.ok(fs.statSync(f).size < 1024 * 1024, 'clip too big for the LAN display: ' + n);
  }

  const srv = createDisplayServer({ port: 0, assetsDir: QR });
  const port = await srv.start();
  try {
    for (const n of CLIPS) {
      const size = fs.statSync(path.join(QR, 'assets', 'risu-' + n + '.mp4')).size;
      const full = await get(port, '/assets/risu-' + n + '.mp4');
      assert.strictEqual(full.status, 200);
      assert.strictEqual(full.headers['content-type'], 'video/mp4');
      assert.strictEqual(full.body.length, size);
      const part = await get(port, '/assets/risu-' + n + '.mp4', { Range: 'bytes=0-99' });
      assert.strictEqual(part.status, 206);
      assert.strictEqual(part.body.length, 100);
      assert.strictEqual(part.headers['content-range'], 'bytes 0-99/' + size);
    }
    for (const bad of ['/assets/risu-nope.mp4', '/assets/../display.html', '/assets/..%2Fdisplay.html', '/assets/risu-welcome.mp4.bak']) {
      assert.strictEqual((await get(port, bad)).status, 404, bad);
    }
  } finally { await srv.stop(); }

  // หน้าเว็บ: คลิปทุกตัวถูกอ้างถึง และมีทางถอยกลับเป็นภาพนิ่งเมื่อโหลดไม่ได้/ลดการเคลื่อนไหว
  const html = fs.readFileSync(path.join(QR, 'display.html'), 'utf8');
  assert.ok(html.includes("risuVid('welcome', 'wave')"));
  assert.ok(html.includes("risuVid('thanks', 'thanks')"));
  assert.ok(html.includes("mascotVid('paid','m-thanks'"));
  assert.ok(html.includes("mascotVid('qr','m-wave'"));
  assert.ok(html.includes("mascotVid('expired','m-wave'"));
  assert.ok(html.includes('prefers-reduced-motion: reduce'));
  assert.ok(/addEventListener\('error'/.test(html));
  console.log('display-risu-clips: ok');
})().catch((e) => { console.error(e); process.exit(1); });

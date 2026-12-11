'use strict';
// ads-sync: คอมดึงโฆษณาจาก cloud ลงโฟลเดอร์ในเครื่อง — ข้ามไฟล์เหมือนเดิม, ตรวจ checksum, ไม่ทับของในเครื่องเมื่อ cloud ว่าง,
// ไม่ลบไฟล์ที่เจ้าของวางเอง, ไฟล์เสียกลางทางต้องไม่ทำให้ ads.json เปลี่ยน
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createAdsSync, STATE_FILE } = require('../qrlock/ads-sync');

const KEY = 'K'.repeat(40);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function makeCloud() {
  const st = { rev: 0, items: [], files: {}, blobs: {}, hits: { manifest: 0, file: 0 }, corrupt: new Set() };
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url);
    if (u === `/ads/${KEY}/manifest`) {
      st.hits.manifest++;
      const etag = '"' + st.rev + '"';
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      return res.end(JSON.stringify({ rev: st.rev, items: st.items, files: st.files }));
    }
    const m = u.match(new RegExp(`^/ads/${KEY}/file/(.+)$`));
    if (m && st.blobs[m[1]]) {
      st.hits.file++;
      const b = st.corrupt.has(m[1]) ? Buffer.concat([st.blobs[m[1]].subarray(0, 10), Buffer.from('XX')]) : st.blobs[m[1]];
      res.writeHead(200, { 'Content-Length': b.length });
      return res.end(b);
    }
    res.writeHead(404); res.end();
  });
  st.put = (name, buf) => { st.blobs[name] = buf; st.files[name] = { size: buf.length, sha256: sha(buf) }; st.rev++; };
  st.del = (name) => { delete st.blobs[name]; delete st.files[name]; st.items = st.items.filter((i) => i.file !== name); st.rev++; };
  st.listen = () => new Promise((r) => server.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + server.address().port)));
  st.close = () => server.close();
  return st;
}

(async () => {
  const cloud = makeCloud();
  const url = await cloud.listen();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adssync-'));
  const logs = [];
  const mk = (c) => createAdsSync({ adsDir: dir, getConfig: () => c, log: (m) => logs.push(m) });
  const sync = mk({ url, key: KEY });

  // ไม่ตั้งค่า = ไม่ทำอะไร และไม่สร้างไฟล์
  assert.strictEqual((await mk({}).syncOnce()).skipped, 'not configured');
  assert.strictEqual((await mk({ url, key: 'short' }).syncOnce()).skipped, 'not configured');

  // cloud ยังว่าง (rev 0) → ไม่ทับของในเครื่อง
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'local-only.mp4'), 'mine');
  fs.writeFileSync(path.join(dir, 'ads.json'), JSON.stringify({ items: [{ file: 'local-only.mp4' }] }));
  const r0 = await sync.syncOnce();
  assert.strictEqual(r0.changed, false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ads.json'), 'utf8')).items, [{ file: 'local-only.mp4' }]);

  // ดึงครั้งแรก
  const A = crypto.randomBytes(4000), B = crypto.randomBytes(1500);
  cloud.put('a.mp4', A); cloud.put('โปร ไข่.jpg', B);
  cloud.items = [{ file: 'a.mp4', screens: ['idle'], sound: true }, { file: 'โปร ไข่.jpg', seconds: 8 }];
  cloud.rev++;
  const r1 = await sync.syncOnce();
  assert.strictEqual(r1.changed, true);
  assert.deepStrictEqual(r1.downloaded.sort(), ['a.mp4', 'โปร ไข่.jpg']);
  assert.ok(fs.readFileSync(path.join(dir, 'a.mp4')).equals(A));
  assert.ok(fs.readFileSync(path.join(dir, 'โปร ไข่.jpg')).equals(B));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ads.json'), 'utf8')).items, cloud.items);
  assert.ok(fs.existsSync(path.join(dir, 'local-only.mp4')), 'ไฟล์ที่เจ้าของวางเองต้องอยู่');
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.part') || f.endsWith('.tmp')), 'ไม่มีไฟล์ชั่วคราวค้าง');

  // ไม่มีอะไรเปลี่ยน → 304 ไม่โหลดซ้ำ
  const files1 = cloud.hits.file;
  assert.strictEqual((await sync.syncOnce()).changed, false);
  assert.strictEqual(cloud.hits.file, files1);

  // rev เปลี่ยนแต่ไฟล์เหมือนเดิม (แก้แค่ items) → ไม่โหลดไฟล์ซ้ำ แต่ ads.json อัปเดต
  cloud.items = [{ file: 'a.mp4', sound: false }, { file: 'โปร ไข่.jpg', seconds: 8 }]; cloud.rev++;
  const r2 = await sync.syncOnce();
  assert.strictEqual(r2.changed, true); assert.deepStrictEqual(r2.downloaded, []);
  assert.strictEqual(cloud.hits.file, files1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ads.json'), 'utf8')).items[0].sound, false);

  // ไฟล์ในเครื่องถูกแก้/เสีย → โหลดใหม่
  fs.writeFileSync(path.join(dir, 'a.mp4'), 'corrupt-local-copy');
  cloud.rev++;
  const r3 = await sync.syncOnce();
  assert.deepStrictEqual(r3.downloaded, ['a.mp4']);
  assert.ok(fs.readFileSync(path.join(dir, 'a.mp4')).equals(A));

  // ไฟล์ใหม่ส่งมาเสียกลางทาง (checksum ไม่ตรง) → ล้มเหลว ads.json เดิมต้องไม่เปลี่ยน ไม่มีไฟล์ค้าง
  const C = crypto.randomBytes(3000);
  cloud.put('c.mp4', C); cloud.items = [...cloud.items, { file: 'c.mp4' }]; cloud.corrupt.add('c.mp4');
  const before = fs.readFileSync(path.join(dir, 'ads.json'), 'utf8');
  await assert.rejects(() => sync.syncOnce(), /checksum mismatch/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'ads.json'), 'utf8'), before);
  assert.ok(!fs.existsSync(path.join(dir, 'c.mp4')) && !fs.existsSync(path.join(dir, 'c.mp4.part')));
  cloud.corrupt.clear();
  assert.strictEqual((await sync.syncOnce()).changed, true); // รอบถัดไปปกติ
  assert.ok(fs.readFileSync(path.join(dir, 'c.mp4')).equals(C));

  // cloud ลบไฟล์ → ลบเฉพาะที่ระบบนี้ดึงมา ไม่ลบ local-only
  cloud.del('c.mp4');
  const r4 = await sync.syncOnce();
  assert.deepStrictEqual(r4.removed, ['c.mp4']);
  assert.ok(!fs.existsSync(path.join(dir, 'c.mp4')) && fs.existsSync(path.join(dir, 'local-only.mp4')));

  // manifest อ้างไฟล์ที่ไม่มี → ปฏิเสธทั้งก้อน
  cloud.items = [{ file: 'ghost.mp4' }]; cloud.rev++;
  await assert.rejects(() => sync.syncOnce(), /อ้างไฟล์ที่ไม่มี/);

  // ชื่อไฟล์อันตรายจาก cloud ถูกข้าม ไม่เขียนออกนอกโฟลเดอร์
  cloud.items = [{ file: 'a.mp4' }];
  cloud.files['../evil.mp4'] = { size: 5, sha256: sha(Buffer.from('12345')) }; cloud.blobs['../evil.mp4'] = Buffer.from('12345'); cloud.rev++;
  await sync.syncOnce();
  assert.ok(!fs.existsSync(path.join(dir, '..', 'evil.mp4')));

  // cloud ล่ม → error แต่ state/ads.json เดิมอยู่
  cloud.close();
  await assert.rejects(() => sync.syncOnce());
  assert.ok(fs.existsSync(path.join(dir, STATE_FILE)));

  console.log('ads-sync: ok');
})().catch((e) => { console.error(e); process.exit(1); });

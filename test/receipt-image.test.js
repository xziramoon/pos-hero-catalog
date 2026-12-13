'use strict';
// ถอดใบเสร็จแบบภาพ (raster ESC/POS) — ใช้งานพิมพ์จำลองเท่านั้น ไม่ใส่บิลจริงของร้านลงในโค้ด
const assert = require('assert');
const zlib = require('zlib');
const R = require('../member/receipt-image');

const W = 64, RB = 8;
// แถวภาพ 1 บิต: block(สูง, ลาย) = บรรทัดมีหมึก ; gap(สูง) = แถวว่าง
const block = (h, pat) => Buffer.concat(Array.from({ length: h }, () => Buffer.alloc(RB, pat)));
const gap = (h) => Buffer.alloc(RB * h);
const SHOP = block(5, 0x18), HEADER = block(6, 0x5a), COPY = block(3, 0x07), BODY = block(8, 0x33), BODY2 = block(8, 0x35);
const TEMPLATE = { width: W, height: 6, rows: HEADER.toString('base64') };

const PRINT = Buffer.from([0x1d, 0x28, 0x4c, 2, 0, 0x30, 0x32]);
const FEED = Buffer.from([0x1b, 0x4a, 0x00, 0x1b, 0x4a, 0xc1]);
function segment(rows, width = W) {
  const z = zlib.deflateSync(rows), h = rows.length / Math.ceil(width / 8);
  const head = Buffer.alloc(17);
  head.set([0x1d, 0x38, 0x4c]); head.writeUInt32LE(10 + z.length, 3); head.set([0x30, 0x70, 49, 1, 1, 49], 7);
  head.writeUInt16LE(width, 13); head.writeUInt16LE(h, 15);
  return Buffer.concat([head, z, PRINT]);
}
const job = (...segs) => Buffer.concat([Buffer.from([0x1b, 0x3d, 0x01]), ...segs, FEED]);
const original = (body = BODY, extra = []) => job(segment(Buffer.concat([SHOP, gap(4), HEADER, gap(4), body, ...extra])));
const read = (buf) => R.readReceiptImage(buf, TEMPLATE);

let n = 0;
const run = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

run('ต้นฉบับ → ได้ภาพ, hash และแถวใต้หัวบิล', () => {
  const r = read(original());
  assert.strictEqual(r.width, W);
  assert.strictEqual(r.height, 5 + 4 + 6 + 4 + 8);
  assert.strictEqual(r.rows.length, r.height * RB);
  assert.strictEqual(r.headerBottom, 5 + 4 + 6);
  assert.match(r.hash, /^[0-9A-F]{16}$/);
});

run('สองส่วนต่อกันเป็นภาพเดียว', () => {
  const a = Buffer.concat([SHOP, gap(4), HEADER, gap(4)]), b = Buffer.concat([BODY, gap(2)]);
  const r = read(job(segment(a), segment(b)));
  assert.strictEqual(r.height, a.length / RB + b.length / RB);
  assert.deepStrictEqual(r.rows, Buffer.concat([a, b]));
});

run('สำเนา (มีบรรทัดคั่นก่อนหัวบิล) → null', () => {
  assert.strictEqual(read(job(segment(Buffer.concat([SHOP, gap(4), COPY, gap(4), HEADER, gap(4), BODY])))), null);
});

run('ครึ่งใบ (จบหลังส่วนแรก ยังไม่มีคำสั่งเลื่อนกระดาษ) → null', () => {
  const half = Buffer.concat([Buffer.from([0x1b, 0x3d, 0x01]), segment(Buffer.concat([SHOP, gap(4), HEADER, gap(4), BODY]))]);
  assert.strictEqual(read(half), null);
});

run('spooler จองพื้นที่เป็นศูนย์ท้ายไฟล์ / ตัดกลางข้อมูลภาพ → null', () => {
  const full = original();
  assert.strictEqual(read(Buffer.concat([full, Buffer.alloc(4096)])), null);
  assert.strictEqual(read(full.subarray(0, full.length - 25)), null);
  assert.strictEqual(read(Buffer.concat([full.subarray(0, 30), Buffer.alloc(4096)])), null);
});

run('ไฟล์อื่น (ว่าง / ข้อความ / EMF / ลิ้นชัก) → null ไม่ throw', () => {
  for (const b of [Buffer.alloc(0), Buffer.from('hello'), Buffer.alloc(65536), Buffer.from([0x1b, 0x70, 0, 0x19, 0xfa]), Buffer.from([0x1d, 0x38, 0x4c, 0xff, 0xff])]) assert.strictEqual(read(b), null);
});

run('ความกว้างไม่เท่าแม่แบบ → null', () => {
  const wide = Buffer.alloc(16 * 30, 0x11);
  assert.strictEqual(read(job(segment(wide, 128))), null);
});

run('เนื้อหาต่างกัน → hash ต่าง ; เนื้อหาเดิม → hash เดิม', () => {
  assert.notStrictEqual(read(original(BODY)).hash, read(original(BODY2)).hash);
  assert.strictEqual(read(original(BODY)).hash, read(original(BODY)).hash);
});

console.log(`${n} receipt-image tests passed`);

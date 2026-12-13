'use strict';
// ใส่กรอบร้าน (หัว + ภาพใบเสร็จ + ท้าย) เป็น PNG — ไม่พึ่ง Electron
const assert = require('assert');
const zlib = require('zlib');
const F = require('../member/receipt-frame');

// ถอด PNG ที่เราสร้างเอง (RGB 8 บิต filter 0)
function decode(png) {
  assert.deepStrictEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  let i = 8, w, h; const data = [];
  while (i < png.length) {
    const len = png.readUInt32BE(i), type = png.toString('latin1', i + 4, i + 8), d = png.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); assert.strictEqual(d[8], 8); assert.strictEqual(d[9], 2); }
    if (type === 'IDAT') data.push(d);
    i += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  assert.strictEqual(raw.length, (w * 3 + 1) * h);
  return { w, h, px: (x, y) => [...raw.subarray(y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3)] };
}
const band = (width, height, rgb) => ({ height, rgb: zlib.deflateSync(Buffer.from(Array.from({ length: width * height }, () => rgb).flat())).toString('base64') });
const ASSETS = { width: 40, pad: 4, header: { W: band(40, 6, [200, 0, 0]) }, footer: band(40, 3, [0, 0, 200]) };
// ภาพใบเสร็จ 32 จุด: 5 แถวหัว (ถูกตัดทิ้ง) + 10 แถวเนื้อหา มีจุดดำที่มุมซ้ายบนของเนื้อหา
const rb = 4, rows = Buffer.alloc(rb * 15);
rows.fill(0xff, 0, rb * 5);
rows[rb * 5] = 0x80;
const IMG = { width: 32, height: 15, rows, headerBottom: 5 };

const r = F.composeReceiptPng(IMG, { branch: 'W', assets: ASSETS });
const p = decode(r);
assert.strictEqual(p.w, 40);
assert.strictEqual(p.h, 6 + (15 - 5) + 3, 'หัว + เนื้อหาใต้หัวบิลเดิม + ท้าย');
assert.deepStrictEqual(p.px(0, 0), [200, 0, 0], 'หัวร้าน');
assert.deepStrictEqual(p.px(4, 6), [17, 17, 17], 'จุดดำของใบเสร็จ เว้นขอบ pad');
assert.deepStrictEqual(p.px(5, 6), F.PAPER, 'พื้นกระดาษ');
assert.deepStrictEqual(p.px(0, 6), F.PAPER, 'ขอบซ้าย');
assert.deepStrictEqual(p.px(0, p.h - 1), [0, 0, 200], 'ท้าย');
console.log('PASS กรอบ: หัว / เนื้อหา / ท้าย');

assert.strictEqual(F.composeReceiptPng({ ...IMG, width: 64 }, { branch: 'W', assets: ASSETS }), null);
assert.strictEqual(F.composeReceiptPng(IMG, { branch: 'Z', assets: ASSETS }), null);
console.log('PASS กว้างเกินกรอบ / สาขาที่ไม่มีหัว → null');

// ของจริงที่ติดมากับแอป: กว้าง 600, หัว W, รับภาพกว้าง 568
const real = F.composeReceiptPng({ width: 568, height: 100, rows: Buffer.alloc(71 * 100), headerBottom: 59 }, { branch: 'W' });
assert.strictEqual(decode(real).w, 600);
assert.ok(real.length < 200 * 1024, 'ขนาด ' + real.length);
console.log('PASS กรอบจริง ' + real.length + ' ไบต์');

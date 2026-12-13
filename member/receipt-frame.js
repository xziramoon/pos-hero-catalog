'use strict';
// ใส่กรอบร้านให้ใบเสร็จภาพก่อนส่งเข้า LINE: หัวร้าน + ใบเสร็จจริง (ตัดชื่อร้าน/หัว "ใบเสร็จรับเงิน" เดิมออก) + ท้าย
// หัว/ท้ายเป็นภาพที่เรนเดอร์ไว้ล่วงหน้า (receipt-frame-assets.json จาก scripts/make-receipt-frame.js) → ตรงนี้แค่ต่อแถว ไม่พึ่ง Electron
const zlib = require('zlib');

const PAPER = [255, 253, 248];
const INK = [17, 17, 17];

let defaultAssets = null;
function loadAssets() {
  if (!defaultAssets) defaultAssets = require('./receipt-frame-assets.json');
  return defaultAssets;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const v of buf) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(width, height, scanlines) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2; // RGB 8 บิต
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(scanlines, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// image = ผลจาก readReceiptImage → Buffer PNG หรือ null (ไม่มีหัวของสาขานี้ / ภาพกว้างเกินกรอบ)
function composeReceiptPng(image, { branch, assets } = {}) {
  const a = assets || loadAssets();
  const header = a.header[branch];
  if (!header || image.width + 2 * a.pad > a.width) return null;
  const width = a.width, line = width * 3 + 1, srcRb = Math.ceil(image.width / 8);
  const top = image.headerBottom, bodyH = image.height - top;
  const height = header.height + bodyH + a.footer.height;
  const out = Buffer.alloc(line * height); // ไบต์แรกของแต่ละแถว = filter 0

  const blit = (band, y0) => {
    const rgb = zlib.inflateSync(Buffer.from(band.rgb, 'base64'));
    for (let y = 0; y < band.height; y++) rgb.copy(out, (y0 + y) * line + 1, y * width * 3, (y + 1) * width * 3);
  };
  blit(header, 0);

  const paperRow = Buffer.from(Array.from({ length: width }, () => PAPER).flat());
  for (let y = 0; y < bodyH; y++) {
    const at = (header.height + y) * line + 1, src = (top + y) * srcRb;
    paperRow.copy(out, at);
    for (let x = 0; x < image.width; x++) {
      if ((image.rows[src + (x >> 3)] >> (7 - (x & 7))) & 1) out.set(INK, at + (a.pad + x) * 3);
    }
  }
  blit(a.footer, header.height + bodyH);
  return png(width, height, out);
}

module.exports = { composeReceiptPng, PAPER };

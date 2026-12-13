'use strict';
// ถอดใบเสร็จที่ POS พิมพ์เป็นภาพ (ESC/POS "GS 8 L" raster บีบ zlib) — ไม่พึ่ง Electron
// รับเฉพาะ "ใบเสร็จต้นฉบับที่มาครบ": บรรทัดที่สองต้องตรงกับแม่แบบหัวบิลทุกจุด (สำเนามีบรรทัด "- สำเนา -" คั่น)
// และท้ายงานต้องเป็นคำสั่งพิมพ์ภาพตามด้วยการเลื่อนกระดาษเท่านั้น (ไฟล์ที่ยังเขียนไม่เสร็จไม่ผ่าน)
// ไม่ใช่ใบเสร็จ / อ่านไม่ได้ → null (ห้าม throw)
const zlib = require('zlib');
const crypto = require('crypto');

const STORE = Buffer.from([0x1d, 0x38, 0x4c]);                          // GS 8 L
const PRINT = Buffer.from([0x1d, 0x28, 0x4c, 0x02, 0x00, 0x30, 0x32]);  // GS ( L พิมพ์ภาพที่เก็บไว้
const MAX_HEIGHT = 20000;

let defaultTemplate = null;
function loadTemplate() {
  if (!defaultTemplate) defaultTemplate = require('./receipt-header.json');
  return defaultTemplate;
}

// ทุกส่วนภาพในงาน → { width, rows } หรือ null ถ้าไม่มี/เสีย
function segments(buf) {
  const parts = [];
  let width = 0, height = 0, end = 0, i = buf.indexOf(STORE);
  while (i !== -1) {
    if (i + 17 > buf.length) return null;
    const len = buf.readUInt32LE(i + 3), next = i + 7 + len;
    if (buf[i + 7] !== 0x30 || buf[i + 8] !== 0x70 || len < 10 || next > buf.length) return null;
    const w = buf.readUInt16LE(i + 13), h = buf.readUInt16LE(i + 15);
    if (!w || !h || (width && w !== width)) return null;
    width = w; height += h;
    if (height > MAX_HEIGHT) return null;
    const expected = Math.ceil(w / 8) * h;
    const raw = zlib.inflateSync(buf.subarray(i + 17, next), { maxOutputLength: expected });
    if (raw.length !== expected) return null;
    parts.push(raw);
    end = next;
    i = buf.indexOf(STORE, next);
  }
  return parts.length ? { width, height, rows: Buffer.concat(parts), end } : null;
}

// หลังภาพส่วนสุดท้าย: PRINT แล้วเลื่อนกระดาษ (ESC J n) อย่างน้อยหนึ่งครั้ง จนจบไฟล์พอดี
function complete(buf, from) {
  if (!buf.subarray(from, from + PRINT.length).equals(PRINT)) return false;
  let i = from + PRINT.length;
  if (i >= buf.length) return false;
  for (; i < buf.length; i += 3) if (buf[i] !== 0x1b || buf[i + 1] !== 0x4a || i + 3 > buf.length) return false;
  return true;
}

// "บรรทัด" = แถวติดกันที่มีหมึก → [[เริ่ม, จบ], ...]
function textLines({ width, height, rows }, max) {
  const rb = Math.ceil(width / 8), out = [];
  let start = -1;
  for (let y = 0; y <= height && out.length < max; y++) {
    const ink = y < height && rows.subarray(y * rb, (y + 1) * rb).some((v) => v !== 0);
    if (ink && start < 0) start = y;
    if (!ink && start >= 0) { out.push([start, y]); start = -1; }
  }
  return out;
}

// → { width, height, rows (1 บิตต่อจุด, 1 = ดำ), headerBottom, hash } หรือ null
function readReceiptImage(buf, template) {
  try {
    const img = segments(buf);
    if (!img || !complete(buf, img.end)) return null;
    const tpl = template || loadTemplate();
    if (img.width !== tpl.width) return null;
    const header = textLines(img, 2)[1];
    if (!header || header[1] - header[0] !== tpl.height) return null;
    const rb = Math.ceil(img.width / 8);
    if (!img.rows.subarray(header[0] * rb, header[1] * rb).equals(Buffer.from(tpl.rows, 'base64'))) return null;
    const hash = crypto.createHash('sha256').update(img.rows).digest('hex').slice(0, 16).toUpperCase();
    return { width: img.width, height: img.height, rows: img.rows, headerBottom: header[1], hash };
  } catch (e) { return null; }
}

module.exports = { readReceiptImage, _textLines: textLines, _segments: segments };

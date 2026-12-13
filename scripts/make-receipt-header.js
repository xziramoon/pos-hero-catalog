// สร้าง member/receipt-header.json จากงานพิมพ์ใบเสร็จต้นฉบับจริง (ไฟล์บิลอยู่นอก repo; ที่เก็บลง repo มีแค่ภาพคำว่า "ใบเสร็จรับเงิน")
// ใช้: node scripts/make-receipt-header.js <bill.SPL>
'use strict';
const fs = require('fs');
const path = require('path');
const { _segments, _textLines } = require('../member/receipt-image');
const img = _segments(fs.readFileSync(process.argv[2]));
if (!img) { console.error('ไม่ใช่งานพิมพ์แบบภาพ'); process.exit(1); }
const [y0, y1] = _textLines(img, 2)[1];
const rb = Math.ceil(img.width / 8);
const out = path.join(__dirname, '..', 'member', 'receipt-header.json');
fs.writeFileSync(out, JSON.stringify({ width: img.width, height: y1 - y0, rows: img.rows.subarray(y0 * rb, y1 * rb).toString('base64') }) + '\n');
console.log('wrote', out, img.width + 'x' + (y1 - y0));

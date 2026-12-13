// ตรวจไฟล์งานพิมพ์จริงว่าระบบจะรับเป็นใบเสร็จไหม — ใช้: node scripts/receipt-image-check.js <a.SPL> [b.SPL ...]
'use strict';
const fs = require('fs');
const path = require('path');
const { readReceiptImage } = require('../member/receipt-image');
for (const f of process.argv.slice(2)) {
  const r = readReceiptImage(fs.readFileSync(f));
  console.log(path.basename(f).slice(-9), r ? `รับ สูง ${r.height} หัวจบแถว ${r.headerBottom} hash ${r.hash}` : 'ไม่รับ');
}

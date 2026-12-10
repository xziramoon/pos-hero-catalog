// แอนิเมชันตอนยิงชิ้นแรกบนจอลูกค้า: ตั้งค่าได้ 3 แบบ (full/card/off) จากหน้าตั้งค่า QR ล็อกยอด และส่งไปกับทุกข้อความ
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const QR = path.join(__dirname, '..', 'qrlock');
const main = fs.readFileSync(path.join(QR, 'qrlock-main.js'), 'utf8');
const settings = fs.readFileSync(path.join(QR, 'settings.html'), 'utf8');
const html = fs.readFileSync(path.join(QR, 'display.html'), 'utf8');

// เคาน์เตอร์: ค่าเริ่มต้นเต็มจอ, ค่าผิดกลับเป็นเต็มจอ, แนบไปกับทุกข้อความ
assert.ok(/scanIntro: 'full'/.test(main), 'default scanIntro must be full');
assert.ok(main.includes("const INTRO_MODES = ['full', 'card', 'off'];"));
assert.ok(main.includes("if (!INTRO_MODES.includes(n.scanIntro)) n.scanIntro = 'full';"));
assert.ok(main.includes("scanIntro: cfg.scanIntro || 'full', ...msg"), 'send() must attach scanIntro');

// หน้าตั้งค่า: มีตัวเลือกครบ และอยู่ในรายการช่องที่บันทึก
for (const v of ['full', 'card', 'off']) assert.ok(settings.includes(`<option value="${v}">`), 'missing option ' + v);
assert.ok(settings.includes("'shopName','scanIntro'"), 'scanIntro must be saved with the form');

// จอลูกค้า: รับค่าจากข้อความ, ?intro= ในลิงก์บังคับทับได้, ไม่มีตัวอักษรควบคุมหลุดในโค้ด
assert.ok(html.includes("if(m.scanIntro==='full'||m.scanIntro==='card'||m.scanIntro==='off')window.SCAN_INTRO=m.scanIntro;"));
assert.ok(html.includes('intro=(full|card|off)'));
assert.ok(html.includes('src="/assets/risu-scan.mp4"'));
assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(html), 'display.html must not contain control characters');

// ตรวจ regex เลือกโหมดจากลิงก์ด้วยค่าจริง
const pick = (q) => (q.match(/[?&]intro=(full|card|off)(?:&|$)/) || [])[1];
assert.strictEqual(pick('?intro=card'), 'card');
assert.strictEqual(pick('?a=1&intro=off'), 'off');
assert.strictEqual(pick('?intro=cards'), undefined);
assert.strictEqual(pick(''), undefined);

console.log('display-scan-intro: ok');

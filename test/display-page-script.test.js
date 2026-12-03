'use strict';
// สคริปต์ใน qrlock/display.html: (1) ทั้งหน้าคอมไพล์ผ่าน (2) โมดูลโฆษณา ADS รันได้จริงโดยไม่มีตัวแปรหาย
// กันบั๊กแบบที่คอมเมนต์ // กลืนการประกาศตัวแปร (list/st/tm) แล้วหน้าจอลูกค้าพังเมื่อมีโฆษณา
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'qrlock', 'display.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.ok(scripts.length >= 1, 'no inline script found');
for (const code of scripts) new vm.Script(code, { filename: 'display.html' }); // syntax error = throw

const main = scripts[scripts.length - 1];
const start = main.indexOf('var ADS=(function(){');
const end = main.indexOf('var NEW=(function(){');
assert.ok(start >= 0 && end > start, 'ADS module not found');
const timers = [];
const ctx = vm.createContext({
  fetch: () => Promise.resolve({ json: () => Promise.resolve({ items: [
    { file: 'a.jpg', seconds: 5, screens: ['idle'] },
    { file: 'b.mp4', seconds: 7, screens: ['idle', 'items'] },
    { file: 'c.png', screens: ['thanks'] }, // หน้าขอบคุณไม่มีโฆษณาแล้ว → ต้องถูกตัดทิ้ง
  ] }) }),
  setInterval: () => 0, setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {},
  requestAnimationFrame: () => {}, Image: function () {},
  document: { querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, classList: { add() {} } }) },
});
vm.runInContext(main.slice(start, end) + '\nthis.ADS = ADS;', ctx);
const ADS = ctx.ADS;

(async () => {
  assert.strictEqual(ADS.has('idle'), false); // ยังไม่โหลด ads.json
  assert.strictEqual(ADS.cycleMs('idle'), 0);
  ADS.mount({ querySelectorAll: () => [] });
  ADS.start(() => {});
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ADS.has('idle'), true);
  assert.strictEqual(ADS.has('items'), true);
  assert.strictEqual(ADS.has('thanks'), false);
  assert.strictEqual(ADS.cycleMs('idle'), 12000);
  ADS.mount({ querySelectorAll: () => [] });
  console.log('display-page-script: ok');
})().catch((e) => { console.error(e); process.exit(1); });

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

// เปิดในแอปจอลูกค้า (UA มี PosHeroDisplay/) → ไม่ขึ้นป้าย "แตะหน้าจอ"; แอปถาม window.posDisplayIdle() ก่อนอัปเดตตัวเอง
assert.ok(html.includes('PosHeroDisplay'), 'page must detect the display app user agent');
assert.ok(/window\.posDisplayIdle\s*=/.test(html), 'page must expose window.posDisplayIdle for the app updater');

// กล่องสมาชิก LINE: ต้องมีอยู่จริงในหน้า (หลัง #app เพราะ CSS ใช้ #app~#mo) ไม่งั้น MO() ออกเงียบ ๆ และ QR ไม่ขึ้นจอ
{
  const body = html.slice(html.indexOf('<body'), html.indexOf('<script'));
  const ids = [...body.matchAll(/<[a-z]+[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.indexOf('mo') > ids.indexOf('app'), 'member box <div id="mo"> must exist after #app');
  const els = {};
  ids.forEach((id) => { els[id] = { id, innerHTML: '', className: '', style: {} }; });
  const moCode = scripts[scripts.length - 1].match(/var MOT=null;function MO\(m\)\{[\s\S]*?hideAfterMs\)\}/)[0];
  const sandbox = vm.createContext({ document: { getElementById: (id) => els[id] || null }, clearTimeout: () => {}, setTimeout: () => 0, placeMO: () => {}, MOS: null });
  vm.runInContext(moCode + "\nMO({ type: 'member', state: 'confirmed' });", sandbox);
  assert.ok(els.mo.innerHTML.includes('ส่งเข้า LINE'), 'member message must be rendered into the box');
  assert.ok(els.mo.className.includes('on'), 'member box must be visible');
  // ไม่พิมพ์กระดาษ / ส่งไม่ได้จึงพิมพ์แทน
  for (const [msg, words] of [[{ state: 'confirmed', noPaper: true }, 'ไม่พิมพ์กระดาษ'], [{ state: 'sent', noPaper: true }, 'ไม่พิมพ์กระดาษ'], [{ state: 'printed' }, 'พิมพ์ใบเสร็จให้แทน']]) {
    vm.runInContext('MO(' + JSON.stringify(msg) + ')', sandbox);
    assert.ok(els.mo.innerHTML.includes(words), JSON.stringify(msg));
  }
  vm.runInContext("MO({ state: 'confirmed' })", sandbox);
  assert.ok(!els.mo.innerHTML.includes('ไม่พิมพ์'), 'normal confirm must not claim no paper');
}

const main = scripts[scripts.length - 1];
const start = main.indexOf('var ADS=(function(){');
const end = main.indexOf('var NEW=(function(){');
assert.ok(start >= 0 && end > start, 'ADS module not found');
const timers = [];
const ctx = vm.createContext({
  fetch: () => Promise.resolve({ json: () => Promise.resolve({ items: [
    { file: 'a.jpg', seconds: 5, screens: ['idle'], sound: true },          // รูป → sound ต้องเป็น false
    { file: 'b.mp4', seconds: 7, screens: ['idle', 'items'], sound: 'true' }, // ข้อความ "true" ก็นับ
    { file: 'tt.mp4', screens: ['idle'] },                                    // ไม่ตั้ง seconds → เล่นจนจบคลิป (auto)
    { file: 'q.mp4', screens: ['idle'], sound: false },                       // ปิดเสียงคลิปนี้โดยตั้งใจ
    { file: 'p.png', screens: ['items'] },
    { file: 'c.png', screens: ['thanks'] }, // หน้าขอบคุณไม่มีโฆษณาแล้ว → ต้องถูกตัดทิ้ง
  ] }) }),
  setInterval: () => 0, setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {},
  requestAnimationFrame: () => {}, Image: function () {},
  document: { querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, addEventListener() {}, classList: { add() {}, toggle() {} } }) },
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
  assert.deepStrictEqual(ADS.peek('items').map((a) => a.file), ['p.png']); // หน้าตะกร้าเฉพาะภาพ วิดีโอถูกตัด
  const byFile = Object.fromEntries(ADS.peek('idle').map((a) => [a.file, a]));
  assert.strictEqual(byFile['a.jpg'].sound, false);
  assert.strictEqual(byFile['b.mp4'].sound, true);
  assert.strictEqual(byFile['tt.mp4'].sound, true);  // ไม่ใส่ sound = วิดีโอมีเสียง (ดังเฉพาะเครื่องหลัก)
  assert.strictEqual(byFile['q.mp4'].sound, false);  // ใส่ sound:false = เงียบ
  assert.strictEqual(byFile['tt.mp4'].auto, true);
  assert.strictEqual(byFile['b.mp4'].auto, false);
  assert.strictEqual(ADS.cycleMs('idle'), (5 + 7 + 15 + 15) * 1000); // tt.mp4 / q.mp4 ยังไม่รู้ความยาว → 15 วิ
  byFile['tt.mp4'].dur = 9.5;                                     // รู้ความยาวจริงแล้ว
  assert.strictEqual(ADS.cycleMs('idle'), (5 + 7 + 9.5 + 15) * 1000);
  ADS.mount({ querySelectorAll: () => [] });
  console.log('display-page-script: ok');
})().catch((e) => { console.error(e); process.exit(1); });

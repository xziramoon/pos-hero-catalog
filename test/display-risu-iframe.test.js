'use strict';
// ริสุแอดส์บนจอลูกค้า (qrlock/display.html): iframe เฉพาะหน้าต้อนรับ, หยุดเสียง+ซ่อนเมื่อออกจากหน้าต้อนรับ,
// health ไม่ผ่าน = ถอยไปโฆษณาเดิม, และทุกเส้นทางที่ไปหน้าจ่ายเงิน/QR/ขอบคุณต้องซ่อน iframe ก่อน
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'qrlock', 'display.html'), 'utf8');
const main = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).pop();
const a = main.indexOf('var RISUADS=(function(){'), b = main.indexOf('var NEW=(function(){');
assert.ok(a >= 0 && b > a, 'RISU module not found');

function rig(healthResponses, slotBox) {
  const posted = [], medias = [], els = [];
  const mk = () => ({ style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] || null; }, removeAttribute(k) { delete this.attrs[k]; },
    get src() { return this.attrs.src; }, set src(v) { this.attrs.src = v; },
    contentWindow: { postMessage: (m) => posted.push(m.type), document: { querySelectorAll: () => [{ set muted(v) { medias.push('muted=' + v); }, pause() { medias.push('pause'); } }] } } });
  const frames = []; let frame = null;
  let n = 0; const changes = [];
  const ctx = vm.createContext({
    document: { createElement: () => { const f = mk(); frames.push(f); if (!frame) frame = f; return f; }, body: { appendChild: (e) => els.push(e) },
      querySelector: () => slotBox ? { offsetWidth: slotBox.w, offsetHeight: slotBox.h, clientLeft: 3, clientTop: 3, clientWidth: slotBox.w - 6, clientHeight: slotBox.h - 6, getBoundingClientRect: () => ({ left: 100, top: 200 }) } : null },
    getComputedStyle: () => ({ borderRadius: '16px' }),
    fetch: () => { const r = healthResponses[Math.min(n++, healthResponses.length - 1)]; return r === 'down' ? Promise.reject(new Error('x')) : Promise.resolve({ ok: r !== 'bad', json: () => Promise.resolve(r === 'ok' ? { ok: true } : { ok: false }) }); },
    setInterval: () => 1, clearInterval() {}, console
  });
  vm.runInContext(main.slice(a, b) + '\nthis.RISU = RISUADS;', ctx);
  return { RISU: ctx.RISU, get frame() { return frame; }, frames, posted, medias, els, changes };
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // health ผ่าน -> active; หน้าต้อนรับแสดง iframe ที่ /risu/player?zone=idle
  let t = rig(['ok']); let changed = 0;
  assert.strictEqual(t.RISU.active(), false, 'ก่อนเช็กต้องไม่ active');
  t.RISU.start(() => { changed++; }); await tick(); await tick();
  assert.strictEqual(t.RISU.active(), true); assert.ok(changed >= 1);
  t.RISU.sync({ screen: 'welcome' });
  assert.strictEqual(t.frame.style.display, 'block'); assert.strictEqual(t.frame.src, '/risu/player?zone=idle&ticker=0'); assert.ok(t.posted.includes('resume'));

  // ออกจากหน้าต้อนรับ (ตะกร้า/จ่ายเงิน/ขอบคุณ) -> หยุดเสียงโดยตรง + pause + ซ่อน
  for (const s of ['items', 'pay', 'thanks']) {
    t.RISU.sync({ screen: 'welcome' }); t.posted.length = 0; t.medias.length = 0;
    t.RISU.sync({ screen: s });
    assert.strictEqual(t.frame.style.display, 'none', s); assert.ok(t.posted.includes('pause'), s);
    assert.ok(t.medias.includes('muted=true') && t.medias.includes('pause'), 'ต้องปิดเสียงที่ element โดยตรง ' + s);
  }
  t.RISU.hide(); // เรียกซ้ำปลอดภัย

  // health ไม่ผ่านระหว่างเล่น -> ซ่อน หยุด ถอด src และแจ้งให้วาดใหม่ (กลับไป ADS เดิม)
  t = rig(['ok', 'down']); changed = 0; t.RISU.start(() => { changed++; }); await tick(); await tick();
  t.RISU.sync({ screen: 'welcome' });
  t.RISU.start(() => { changed++; }); await tick(); await tick();
  assert.strictEqual(t.RISU.active(), false); assert.strictEqual(t.frame.style.display, 'none'); assert.strictEqual(t.frame.src, undefined);
  for (const bad of [['bad'], ['down']]) { const u = rig(bad); u.RISU.start(); await tick(); await tick(); assert.strictEqual(u.RISU.active(), false); u.RISU.sync({ screen: 'welcome' }); assert.strictEqual(u.els.length, 0, 'ไม่ active ต้องไม่สร้าง iframe'); }

  // หน้ารายการ: iframe ถาวรวางทับช่องโฆษณา (zone=items) ไม่สร้างใหม่ทุกครั้งที่หน้าวาดใหม่ และซ่อนเมื่อไปหน้าอื่น/ไม่มีช่อง/ช่องเล็กเกิน
  t = rig(['ok'], { w: 300, h: 200 }); t.RISU.start(); await tick(); await tick();
  t.RISU.sync({ screen: 'items' }); t.RISU.place({ screen: 'items' });
  const fi = t.frames[0];
  assert.strictEqual(t.frames.length, 1, 'หน้ารายการสร้างแค่ iframe ของตัวเอง ไม่ใช่เต็มจอ');
  assert.strictEqual(fi.src, '/risu/player?zone=items'); assert.strictEqual(fi.style.display, 'block');
  assert.strictEqual(fi.style.left, '103px'); assert.strictEqual(fi.style.top, '203px'); assert.strictEqual(fi.style.width, '294px'); assert.strictEqual(fi.style.height, '194px');
  t.RISU.sync({ screen: 'items' }); t.RISU.place({ screen: 'items' }); // ยิงสินค้าชิ้นต่อไป วาดใหม่
  assert.strictEqual(t.frames.length, 1, 'ห้ามสร้าง iframe ใหม่ (จะโหลดใหม่ทุกครั้งที่ยิงสินค้า)');
  t.posted.length = 0; t.medias.length = 0; t.RISU.sync({ screen: 'pay' });
  assert.strictEqual(fi.style.display, 'none'); assert.ok(t.posted.includes('pause') && t.medias.includes('pause'));
  t.RISU.place({ screen: 'items' }); t.RISU.hide(); assert.strictEqual(fi.style.display, 'none');
  t.RISU.place({ screen: 'thanks' }); assert.strictEqual(fi.style.display, 'none', 'ไม่ใช่หน้ารายการ = ไม่แสดง');
  for (const box of [null, { w: 10, h: 10 }]) { const u = rig(['ok'], box); u.RISU.start(); await tick(); await tick(); u.RISU.place({ screen: 'items' }); assert.ok(!u.frames.length || u.frames[0].style.display !== 'block', 'ไม่มีช่อง/ช่องเล็ก = ไม่แสดง'); }
  t.RISU.place({ screen: 'items' }); t.RISU.sync({ screen: 'welcome' }); assert.strictEqual(t.frames[0].style.display, 'none', 'หน้าต้อนรับใช้ iframe เต็มจอ ไม่ใช่ของหน้ารายการ');

  // โครงสร้างหน้า: ทางไปหน้าจ่ายเงิน/QR (render เดิม) ซ่อน iframe ก่อน, draw() ซิงก์, welcome() ไม่วาดโฆษณาเดิมซ้อน
  assert.ok(/function render\(m\)\{try\{if\(m\.type!=='idle'\)RISUADS\.hide\(\)\}catch\(e\)\{\}/.test(main), 'render เดิมต้องซ่อน iframe ทุกประเภทยกเว้น idle');
  assert.ok(/function draw\(data\)\{ current = data; try \{ RISUADS\.sync\(data\)/.test(main), 'draw ต้อง sync iframe');
  assert.ok(/function welcome\(d\) \{\s*if \(RISUADS\.active\(\)\)/.test(main), 'welcome ต้องข้ามโฆษณาเดิมเมื่อริสุแอดส์ active');
  assert.ok(/RISUADS\.place\(data\)/.test(main), 'draw ต้องวาง iframe ทับช่องหลังวาดหน้า');
  assert.ok(/RISUADS\.active\(\) \? 'risu-items'/.test(main), 'ช่องหน้ารายการต้องไม่ให้ ADS เดิมวาดซ้อน');
  assert.ok(/RISUADS\.start\(/.test(main), 'ต้องเริ่มเช็ก health');
  console.log('display-risu-iframe.test.js passed');
})().catch((e) => { console.error(e); process.exit(1); });

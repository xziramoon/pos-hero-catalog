'use strict';
// ริสุแอดส์บนจอลูกค้า (qrlock/display.html): iframe เฉพาะหน้าต้อนรับ, หยุดเสียง+ซ่อนเมื่อออกจากหน้าต้อนรับ,
// health ไม่ผ่าน = ถอยไปโฆษณาเดิม, และทุกเส้นทางที่ไปหน้าจ่ายเงิน/QR/ขอบคุณต้องซ่อน iframe ก่อน
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'qrlock', 'display.html'), 'utf8');
const main = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).pop();
const a = main.indexOf('var RISU=(function(){'), b = main.indexOf('var NEW=(function(){');
assert.ok(a >= 0 && b > a, 'RISU module not found');

function rig(healthResponses) {
  const posted = [], medias = [], els = [];
  const frame = { style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] || null; }, removeAttribute(k) { delete this.attrs[k]; },
    get src() { return this.attrs.src; }, set src(v) { this.attrs.src = v; },
    contentWindow: { postMessage: (m) => posted.push(m.type), document: { querySelectorAll: () => [{ set muted(v) { medias.push('muted=' + v); }, pause() { medias.push('pause'); } }] } } };
  let n = 0; const changes = [];
  const ctx = vm.createContext({
    document: { createElement: () => frame, body: { appendChild: (e) => els.push(e) } },
    fetch: () => { const r = healthResponses[Math.min(n++, healthResponses.length - 1)]; return r === 'down' ? Promise.reject(new Error('x')) : Promise.resolve({ ok: r !== 'bad', json: () => Promise.resolve(r === 'ok' ? { ok: true } : { ok: false }) }); },
    setInterval: () => 1, clearInterval() {}, console
  });
  vm.runInContext(main.slice(a, b) + '\nthis.RISU = RISU;', ctx);
  return { RISU: ctx.RISU, frame, posted, medias, els, changes };
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // health ผ่าน -> active; หน้าต้อนรับแสดง iframe ที่ /risu/player?zone=idle
  let t = rig(['ok']); let changed = 0;
  assert.strictEqual(t.RISU.active(), false, 'ก่อนเช็กต้องไม่ active');
  t.RISU.start(() => { changed++; }); await tick(); await tick();
  assert.strictEqual(t.RISU.active(), true); assert.ok(changed >= 1);
  t.RISU.sync({ screen: 'welcome' });
  assert.strictEqual(t.frame.style.display, 'block'); assert.strictEqual(t.frame.src, '/risu/player?zone=idle'); assert.ok(t.posted.includes('resume'));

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

  // โครงสร้างหน้า: ทางไปหน้าจ่ายเงิน/QR (render เดิม) ซ่อน iframe ก่อน, draw() ซิงก์, welcome() ไม่วาดโฆษณาเดิมซ้อน
  assert.ok(/function render\(m\)\{try\{if\(m\.type!=='idle'\)RISU\.hide\(\)\}catch\(e\)\{\}/.test(main), 'render เดิมต้องซ่อน iframe ทุกประเภทยกเว้น idle');
  assert.ok(/function draw\(data\)\{ current = data; try \{ RISU\.sync\(data\)/.test(main), 'draw ต้อง sync iframe');
  assert.ok(/function welcome\(d\) \{\s*if \(RISU\.active\(\)\)/.test(main), 'welcome ต้องข้ามโฆษณาเดิมเมื่อริสุแอดส์ active');
  assert.ok(/RISU\.start\(/.test(main), 'ต้องเริ่มเช็ก health');
  console.log('display-risu-iframe.test.js passed');
})().catch((e) => { console.error(e); process.exit(1); });

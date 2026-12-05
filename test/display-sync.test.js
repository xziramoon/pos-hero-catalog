'use strict';
// ซิงก์โฆษณาทุกจอ: สองเครื่องที่นาฬิกาเครื่องเพี้ยนกัน แต่ได้ /time จากเคาน์เตอร์เดียวกัน ต้องได้ "ชิ้นเดียวกัน วินาทีเดียวกัน"
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'qrlock', 'display.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const main = scripts[scripts.length - 1];
const code = main.slice(main.indexOf('var ADS=(function(){'), main.indexOf('var NEW=(function(){'));

function makeDevice({ localNow, counterNow, ua = '', search = '' }) {
  const state = { now: localNow };
  const ctx = vm.createContext({
    fetch: (u) => Promise.resolve({ json: () => Promise.resolve(u === '/time' ? { now: counterNow } : { items: [
      { file: 'a.jpg', seconds: 10, screens: ['idle'] },
      { file: 'b.mp4', screens: ['idle'] },
    ] }) }),
    setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => {}, Image: function () {},
    document: { querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, addEventListener() {}, classList: { add() {}, toggle() {} } }) },
    navigator: { userAgent: ua }, location: { search },
    Date: class extends Date { static now() { return state.now; } },
  });
  vm.runInContext(code + '\nthis.ADS = ADS;', ctx);
  return ctx.ADS;
}

(async () => {
  // เคาน์เตอร์เวลา 1000 วิ + 4 วิ ; จอ A นาฬิกาเร็ว 50 วิ ; จอ B ช้า 30 วิ
  const A = makeDevice({ localNow: 1050000, counterNow: 1004000 });
  const B = makeDevice({ localNow: 970000, counterNow: 1004000 });
  for (const d of [A, B]) { d.start(() => {}); }
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  for (const d of [A, B]) d.peek('idle').find((a) => a.file === 'b.mp4').dur = 20; // รู้ความยาวคลิป = 20 วิ → รอบรวม 30 วิ
  // นาฬิกากลาง 1004 วิ, LEAD 13 วิ, รอบโฆษณา 30 วิ → รอบรวม 43 วิ ; 1004000 % 43000 = 1004000-23*43000 = 15000 → ผ่าน LEAD 2 วิ = อยู่ในโฆษณา (รูป a.jpg วินาทีที่ 2)
  const pa = A.phase(), pb = B.phase();
  assert.ok(pa && pb, 'ต้องซิงก์ได้เมื่อได้ /time และรู้ความยาวคลิป');
  assert.strictEqual(JSON.stringify(pa), JSON.stringify(pb));                  // ทั้งสองเครื่องเห็นช่วงเดียวกัน แม้นาฬิกาเครื่องต่างกัน
  assert.strictEqual(pa.ads, true);
  assert.strictEqual(pa.ms, 43000 - 15000);        // อีก 28 วิถึงรอบถัดไป
  assert.strictEqual(A.isMaster(), false);         // ไม่มี UA/พารามิเตอร์ → ไม่ใช่เครื่องหลัก = ไม่มีเสียง
  assert.strictEqual(makeDevice({ localNow: 0, counterNow: 0, ua: 'x PosHeroMaster' }).isMaster(), true);
  assert.strictEqual(makeDevice({ localNow: 0, counterNow: 0, search: '?master=1' }).isMaster(), true);
  assert.strictEqual(makeDevice({ localNow: 0, counterNow: 0, search: '?master=10' }).isMaster(), false);

  // ไม่มี /time (เคาน์เตอร์รุ่นเก่า) → ไม่ซิงก์ ทำงานแบบเดิม
  const old = makeDevice({ localNow: 0, counterNow: undefined });
  old.start(() => {}); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.strictEqual(old.phase(), null);
  console.log('display-sync: ok');
})().catch((e) => { console.error(e); process.exit(1); });

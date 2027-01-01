'use strict';
// เคาะจอ 3 ทีเปิดหน้าสแกนบัตรพนักงาน: ทำงานเฉพาะตอนว่าง/ตั้งค่าแล้ว และไม่กวนการเคาะ 1-2 ครั้ง
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const { createDisplayServer } = require('../qrlock/display-server');

const html = fs.readFileSync(path.join(__dirname, '../qrlock/display.html'), 'utf8');
const block = html.split('/*STAFFSCAN-BEGIN*/')[1].split('/*STAFFSCAN-END*/')[0];

function mkEnv(scanJson) {
  const handlers = {}; const loc = { href: 'http://192.168.1.10:8090/display' };
  let now = 1000000;
  const sb = {
    document: { addEventListener: (t, f) => { handlers[t] = f; } },
    location: loc, encodeURIComponent,
    fetch: () => Promise.resolve({ json: () => Promise.resolve(scanJson) }),
    Date: { now: () => now },
  };
  vm.createContext(sb); vm.runInContext(block, sb);
  return { sb, tap: (dt) => { now += dt; handlers.pointerdown(); }, loc, setIdle: (v) => vm.runInContext('idleNow=' + v, sb), setBusyAt: () => vm.runInContext('busyAt=' + now, sb) };
}
const flush = () => new Promise((r) => setImmediate(r));

(async () => {
  // เคาะ 3 ทีเร็ว ๆ ตอนว่าง → ไปหน้าสแกน พร้อม return กลับจอลูกค้า
  let e = mkEnv({ url: 'https://att-wongwian.example.workers.dev/scan/' }); await flush();
  e.tap(0); e.tap(300); e.tap(300);
  assert.ok(e.loc.href.startsWith('https://att-wongwian.example.workers.dev/scan/?return='));
  assert.ok(decodeURIComponent(e.loc.href.split('return=')[1]) === 'http://192.168.1.10:8090/display');

  // เคาะ 2 ที / เคาะช้า / มีบิลค้าง / ไม่ได้ตั้งค่า / url ไม่ใช่ https → ไม่ไป
  e = mkEnv({ url: 'https://x.example/scan/' }); await flush(); e.tap(0); e.tap(300);
  assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');
  e.tap(2000); e.tap(1000); e.tap(1000); // เกิน 1.5 วินาทีต่อชุด
  assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');
  e = mkEnv({ url: 'https://x.example/scan/' }); await flush(); e.setIdle(false); e.tap(0); e.tap(100); e.tap(100);
  assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');
  // เพิ่งมีบิลเมื่อไม่กี่วินาทีก่อน → ยังไม่เปิดหน้าสแกน · ผ่านไป 20 วินาทีแล้วเปิดได้
  e = mkEnv({ url: 'https://x.example/scan/' }); await flush(); e.setBusyAt(); e.tap(100); e.tap(100); e.tap(100);
  assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');
  e.tap(21000); e.tap(100); e.tap(100);
  assert.ok(e.loc.href.startsWith('https://x.example/scan/?return='));
  for (const j of [{ url: '' }, { url: 'http://192.168.1.5/scan' }, {}]) {
    e = mkEnv(j); await flush(); e.tap(0); e.tap(100); e.tap(100);
    assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');
  }

  // อยู่ในแอปจอลูกค้า (มี PosHeroScan) → หน้าเว็บไม่พาไปไหนเอง แอปเปิดหน้าสแกนซ้อนทับให้
  e = mkEnv({ url: 'https://x.example/scan/' }); await flush(); e.sb.PosHeroScan = { state() {} }; e.tap(0); e.tap(100); e.tap(100);
  assert.strictEqual(e.loc.href, 'http://192.168.1.10:8090/display');

  // เซิร์ฟเวอร์: /scan-url คืนค่าที่ตั้ง (เฉพาะ https) และ /display ยังปกติ
  const get = (port, p) => new Promise((r) => http.get({ port, path: p }, (res) => { let d = ''; res.on('data', (x) => d += x); res.on('end', () => r([res.statusCode, d])); }));
  for (const [cfg, want] of [['https://a.example/scan/', 'https://a.example/scan/'], ['', ''], ['http://x/scan', '']]) {
    const srv = createDisplayServer({ port: 0, scanUrl: cfg }); const port = await srv.start();
    const r = await get(port, '/scan-url'); assert.strictEqual(r[0], 200); assert.strictEqual(JSON.parse(r[1]).url, want);
    assert.strictEqual((await get(port, '/display'))[0], 200);
    await srv.stop();
  }
  // render() ต้องตั้ง idleNow จากชนิดข้อความ
  assert.ok(html.includes("idleNow=(m.type==='idle'||!m.type);if(!idleNow)busyAt=Date.now();"));
  assert.ok(html.includes("PosHeroScan.state(idleNow)")); // แจ้งแอปทุกครั้งที่สถานะจอเปลี่ยน
  console.log('qrlock-staff-scan-link: all tests passed');
})().catch((err) => { console.error(err); process.exit(1); });

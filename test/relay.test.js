'use strict';
// ตัวส่งต่อเครื่องพิมพ์ (relay/pos-relay.ps1): รันสคริปต์จริงในโหมดเทสต์ (-SinkDir = เขียนเป็นไฟล์แทนส่งเครื่องพิมพ์)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// ชื่อคิวเครื่องพิมพ์จริงต้องเป็น ASCII: ตัวสั่งพิมพ์ของ POS Hero (build/raw-print.ps1) ใช้ OpenPrinterA ชื่อภาษาไทยจะเพี้ยนและหาไม่เจอ
{
  const setup = fs.readFileSync(path.join(__dirname, '..', 'relay', 'setup-relay.ps1'), 'utf8');
  const m = setup.match(/\$real = "\$PosPrinter([^"]*)"/);
  assert.ok(m, 'real queue name not found in setup-relay.ps1');
  assert.ok(/^[\x20-\x7e]*$/.test(m[1]), 'real queue suffix must be ASCII: ' + m[1]);
}
if (process.platform !== 'win32') { console.log('relay: skipped (not Windows)'); process.exit(0); }

const script = path.join(__dirname, '..', 'relay', 'pos-relay.ps1');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
const dir = path.join(root, 'relay');
const sink = path.join(root, 'sink');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(100); }
  throw new Error('timeout: ' + what);
}
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const send = (port, buf, host = '127.0.0.1') => new Promise((res, rej) => {
  const c = net.connect({ port, host }, () => c.end(buf));
  c.on('error', rej); c.on('close', () => res()); c.on('data', () => {});
  c.setTimeout(3000, () => { c.destroy(); rej(new Error('connect timeout')); });
});
const sunk = () => (fs.existsSync(sink) ? fs.readdirSync(sink).filter((f) => f.endsWith('.bin')).sort().map((f) => fs.readFileSync(path.join(sink, f))) : []);


// ---- โหมดเก็บบิล ----
const DRAWER = Buffer.from('1b700032c8', 'hex');
const bill = (seed) => Buffer.concat([Buffer.from('1b3d01', 'hex'), DRAWER, Buffer.from('1d384c', 'hex'), Buffer.alloc(400, seed), Buffer.from('1d284c02003032', 'hex'), Buffer.from('1b4a00', 'hex')]);
const noDrawer = (b) => Buffer.concat([b.subarray(0, 3), b.subarray(8)]);
async function saveTests() {
  const hroot = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-save-'));
  const hdir = path.join(hroot, 'relay'), hsink = path.join(hroot, 'sink');
  const port = await freePort();
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Dir', hdir, '-Port', String(port), '-SinkDir', hsink, '-RunSeconds', '90'], { stdio: 'ignore' });
  const out = () => (fs.existsSync(hsink) ? fs.readdirSync(hsink).filter((f) => f.endsWith('.bin')).sort().map((f) => fs.readFileSync(path.join(hsink, f))) : []);
  const list = (sub, ext) => (fs.existsSync(path.join(hdir, sub)) ? fs.readdirSync(path.join(hdir, sub)).filter((f) => f.endsWith(ext)).sort() : []);
  const logText = () => fs.readFileSync(path.join(hdir, 'relay.log'), 'utf8');
  const keep = () => fs.writeFileSync(path.join(hdir, 'save.txt'), '1');
  const stale = () => { const t = new Date(Date.now() - 20000); fs.utimesSync(path.join(hdir, 'save.txt'), t, t); };
  const ask = () => fs.writeFileSync(path.join(hdir, 'print.txt'), '1');
  try {
    await until(() => fs.existsSync(path.join(hdir, 'heartbeat.txt')), 'heartbeat', 30000);
    assert.strictEqual(fs.readFileSync(path.join(hdir, 'version.txt'), 'utf8').trim(), '2');

    // ปิดโหมด: ส่งผ่านเหมือนเดิม
    await send(port, bill(1));
    await until(() => out().length === 1 && list('copies', '.SPL').length === 1, 'pass + copy');
    assert.ok(out()[0].equals(bill(1)));
    assert.strictEqual(list('saved', '.job').length, 0);

    // เปิดโหมด: ลิ้นชักเปิด บิลถูกเก็บ ไม่พิมพ์ ; สำเนายังให้ POS Hero อ่าน (ส่ง LINE)
    keep(); await send(port, bill(2));
    await until(() => out().length === 2 && list('saved', '.job').length === 1 && list('copies', '.SPL').length === 2, 'saved');
    assert.ok(out()[1].equals(DRAWER));
    assert.ok(/printed \S+-own size=5/.test(logText()), 'drawer goes out as a POS Hero job, so the watcher ignores it');
    await sleep(500); assert.strictEqual(out().length, 2, 'the bill must not print');

    // ลิ้นชักที่มาเป็นงานแยก (แบบร้านจริง) ก็ติดชื่อ POS Hero เหมือนกัน ; บิลไม่มีคำสั่งลิ้นชักก็ถูกเก็บ
    keep(); await send(port, DRAWER);
    await until(() => out().length === 3, 'separate drawer');
    assert.strictEqual(logText().match(/printed \S+-own size=5/g).length, 2);
    keep(); await send(port, noDrawer(bill(3)));
    await until(() => list('saved', '.job').length === 2, 'saved without drawer');
    await sleep(300); assert.strictEqual(out().length, 3);

    // ขอพิมพ์ = ได้ใบล่าสุด ; ขอซ้ำได้ใบเดิม ; ไม่สร้างสำเนาใหม่
    const copies = list('copies', '.SPL').length;
    ask(); await until(() => out().length === 4, 'print last');
    assert.ok(out()[3].equals(noDrawer(bill(3))));
    ask(); await until(() => out().length === 5, 'print again');
    assert.ok(out()[4].equals(noDrawer(bill(3))));
    assert.ok(!/printed \S+-own size=4\d\d/.test(logText()), 'a printed bill keeps the POS name so the slip and cut still happen');
    assert.strictEqual(list('copies', '.SPL').length, copies);
    assert.ok(!fs.existsSync(path.join(hdir, 'print.txt')));

    // เก็บไว้แค่ 20 ใบ
    for (let i = 10; i < 32; i++) { keep(); await send(port, noDrawer(bill(i))); }
    await until(() => logText().split('saved ').length - 1 === 24, 'many saved');
    assert.strictEqual(list('saved', '.job').length, 20);

    // POS Hero ปิด/ค้าง (save.txt เก่า) = พิมพ์ทุกบิลตามปกติ
    keep(); stale(); const n = out().length;
    await send(port, bill(40));
    await until(() => out().length === n + 1, 'stale flag prints');
    assert.ok(out()[n].equals(bill(40)));
    console.log('relay save: ok');
  } finally {
    child.kill(); await sleep(300);
    fs.rmSync(hroot, { recursive: true, force: true });
  }
}

(async () => {
  const port = await freePort();
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Dir', dir, '-Port', String(port), '-SinkDir', sink, '-RunSeconds', '60'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  try {
    await until(() => fs.existsSync(path.join(dir, 'heartbeat.txt')), 'heartbeat ' + err, 30000);

    // งานต่อกัน 3 งาน: ไบต์ตรงทุกตัว ลำดับเดิม
    const jobs = [Buffer.from('1b3d011b700032c8', 'hex'), crypto.randomBytes(5000), Buffer.from('ใบเสร็จ\n\x1dVA\x00', 'utf8')];
    for (const j of jobs) await send(port, j);
    await until(() => sunk().length === 3, '3 jobs ' + err);
    sunk().forEach((b, i) => assert.ok(b.equals(jobs[i]), `job ${i} changed`));

    // งานใหญ่ 2 MB ครบ
    const big = crypto.randomBytes(2 * 1024 * 1024);
    await send(port, big);
    await until(() => sunk().length === 4, 'big job ' + err);
    assert.ok(sunk()[3].equals(big), 'big job truncated');

    // ต่อแล้วปิดโดยไม่ส่งอะไร (Windows เช็กพอร์ต) = ไม่มีงานเปล่าออกเครื่องพิมพ์
    await send(port, Buffer.alloc(0));
    await sleep(800);
    assert.strictEqual(sunk().length, 4, 'empty connection must not print');

    // ฟังเฉพาะในเครื่อง
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
    if (lan) await assert.rejects(send(port, Buffer.from('x'), lan.address), 'must not accept LAN connections');

    // log บอกขนาด แต่ไม่เก็บเนื้อบิล ; ไม่มีงานค้าง
    const log = fs.readFileSync(path.join(dir, 'relay.log'), 'utf8');
    assert.ok(log.includes('2097152'), 'log should record job size');
    assert.ok(!log.includes('ใบเสร็จ'), 'log must not contain job content');
    assert.strictEqual(fs.readdirSync(path.join(dir, 'queue')).length, 0, 'queue must be empty');
    console.log('relay: ok');
  } finally {
    child.kill();
    await sleep(300);
    fs.rmSync(root, { recursive: true, force: true });
  }
})().then(saveTests).catch((e) => { console.error(e); process.exit(1); });

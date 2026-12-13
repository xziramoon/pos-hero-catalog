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


// ---- กักบิลตอนสั่ง "ไม่พิมพ์" ----
const DRAWER = Buffer.from('1b700032c8', 'hex');
const bill = (seed) => Buffer.concat([Buffer.from('1b3d01', 'hex'), DRAWER, Buffer.from('1d384c', 'hex'), Buffer.alloc(400, seed), Buffer.from('1d284c02003032', 'hex'), Buffer.from('1b4a00', 'hex')]);
const noDrawer = (b) => Buffer.concat([b.subarray(0, 3), b.subarray(8)]);
async function holdTests() {
  const hroot = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-hold-'));
  const hdir = path.join(hroot, 'relay'), hsink = path.join(hroot, 'sink');
  const port = await freePort();
  const start = () => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Dir', hdir, '-Port', String(port), '-SinkDir', hsink, '-HoldSeconds', '3', '-RunSeconds', '90'], { stdio: 'ignore' });
  const out = () => (fs.existsSync(hsink) ? fs.readdirSync(hsink).filter((f) => f.endsWith('.bin')).sort().map((f) => fs.readFileSync(path.join(hsink, f))) : []);
  const list = (sub, ext) => (fs.existsSync(path.join(hdir, sub)) ? fs.readdirSync(path.join(hdir, sub)).filter((f) => f.endsWith(ext)) : []);
  const arm = (ms = 60000) => fs.writeFileSync(path.join(hdir, 'arm.json'), JSON.stringify({ expiresAt: Date.now() + ms }));
  const armed = () => fs.existsSync(path.join(hdir, 'arm.json'));
  const verdict = (file, v) => { fs.mkdirSync(path.join(hdir, 'verdict'), { recursive: true }); fs.writeFileSync(path.join(hdir, 'verdict', file.replace(/\.job$/, '.txt')), v); };
  let child = start();
  try {
    await until(() => fs.existsSync(path.join(hdir, 'heartbeat.txt')), 'heartbeat', 30000);

    // ไม่สั่ง: ส่งผ่าน + มีสำเนาให้ POS Hero อ่าน
    await send(port, bill(1));
    await until(() => out().length === 1 && list('copies', '.SPL').length === 1, 'pass + copy');
    assert.ok(out()[0].equals(bill(1)));

    // สั่งไม่พิมพ์: ลิ้นชักเปิดทันที บิลถูกกัก ไม่มีสำเนาเพิ่ม ; drop = ไม่พิมพ์
    arm();
    await send(port, bill(2));
    await until(() => out().length === 2 && list('held', '.job').length === 1, 'hold');
    assert.ok(out()[1].equals(DRAWER), 'drawer must open at once');
    assert.ok(!armed(), 'arm is one-shot');
    assert.strictEqual(list('copies', '.SPL').length, 1, 'held job must not be copied');
    verdict(list('held', '.job')[0], 'drop');
    await until(() => list('held', '.job').length === 0, 'drop');
    await sleep(400); assert.strictEqual(out().length, 2);

    // print = พิมพ์ โดยไม่เปิดลิ้นชักซ้ำ
    arm(); await send(port, bill(3));
    await until(() => list('held', '.job').length === 1, 'hold 3');
    verdict(list('held', '.job')[0], 'print');
    await until(() => out().length === 4, 'print verdict');
    assert.ok(out()[3].equals(noDrawer(bill(3))), 'released job = original minus drawer command');

    // ไม่มีคำตอบ = พิมพ์เอง
    arm(); await send(port, bill(4));
    await until(() => out().length === 6, 'timeout print', 12000);
    assert.ok(out()[5].equals(noDrawer(bill(4))));

    // งานอื่น (ไม่ใช่บิลภาพ) ผ่านทันที และคำสั่งยังรอบิล ; คำสั่งหมดอายุ = ส่งผ่าน
    arm(); await send(port, DRAWER);
    await until(() => out().length === 7, 'non-bill pass');
    assert.ok(armed(), 'non-bill job must not use up the arm');
    arm(-1000); await send(port, bill(5));
    await until(() => out().length === 8, 'expired arm');
    assert.ok(out()[7].equals(bill(5)));

    // ตัวส่งต่อดับขณะกักบิล → เปิดใหม่ต้องพิมพ์ออกมา
    arm(); await send(port, bill(6));
    await until(() => list('held', '.job').length === 1, 'hold 6');
    child.kill(); await sleep(1000);
    child = start();
    await until(() => out().length >= 10 && list('held', '.job').length === 0, 'held job printed after restart', 30000);
    assert.ok(out()[out().length - 1].equals(noDrawer(bill(6))));
    console.log('relay hold: ok');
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
})().then(holdTests).catch((e) => { console.error(e); process.exit(1); });

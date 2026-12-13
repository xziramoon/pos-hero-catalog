'use strict';
// ตัวส่งต่อเครื่องพิมพ์ (relay/pos-relay.ps1): รันสคริปต์จริงในโหมดเทสต์ (-SinkDir = เขียนเป็นไฟล์แทนส่งเครื่องพิมพ์)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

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
})().catch((e) => { console.error(e); process.exit(1); });

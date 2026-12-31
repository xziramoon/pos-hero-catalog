'use strict';
// ควบคุมมือถือ Android จากคอมผ่าน ADB (WiFi) — สลับไปแอปรับเงิน (ถุงเงิน/ไทยช่วยไทย) และกลับมาหน้าจอลูกค้า
// ใช้ adb ตัวทางการของ Google (platform-tools) ดาวน์โหลดมาไว้ใน userData ครั้งเดียว ไม่แตะ POS/ช่องทางรับเงิน
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const ZIP_URL = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
const ADDR_RE = /^[\w.\-]+:\d{2,5}$/;
const PKG_RE = /^[a-zA-Z][\w]*(\.[\w]+)+$/;

function parseDevices(out) {
  return String(out || '').split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2 && p[0])
    .map((p) => ({ id: p[0], state: p[1] }));
}
function parsePackages(out) {
  return String(out || '').split(/\r?\n/).map((l) => /^package:(.+)$/.exec(l.trim())).filter(Boolean).map((m) => m[1]).sort();
}
// คำสั่ง shell ที่ส่งเข้ามือถือ (แยกออกมาให้เทสต์ได้)
function launchArgs(pkg) { return ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']; }
function displayArgs(url) {
  // application_id ทำให้ Chrome ใช้แท็บเดิมแทนเปิดแท็บใหม่ทุกครั้ง
  return ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, '--es', 'com.android.browser.application_id', 'poshero.qrdisplay'];
}

// เสียงกระดิ่งเงินเข้า (WAV 16-bit mono) สร้างจากโค้ด — ไว้ push ไปเล่นบนมือถือ ไม่ต้องมีไฟล์เสียงแนบ
function makeChimeWav(rate = 22050) {
  const notes = [[784, 0, 0.5, 0.3], [1319, 0.16, 1.1, 0.36]]; // [Hz, เริ่ม(วิ), ยาว(วิ), ดัง]
  const total = Math.ceil(rate * 1.4);
  const s = new Float64Array(total);
  for (const [f, t0, dur, vol] of notes) {
    for (const [mul, amp] of [[1, 1], [2.76, 0.28], [5.4, 0.1]]) {
      const start = Math.floor(t0 * rate), len = Math.floor(dur * rate);
      for (let i = 0; i < len && start + i < total; i++) {
        const t = i / rate;
        const env = Math.min(1, t / 0.012) * Math.exp(-5 * t / dur);
        s[start + i] += Math.sin(2 * Math.PI * f * mul * t) * vol * amp * env;
      }
    }
  }
  const data = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s[i] * 32767))), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const REMOTE_SOUND = '/sdcard/Download/poshero-paid.wav';
function soundArgs() {
  return ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'file://' + REMOTE_SOUND, '-t', 'audio/wav', '--activity-no-history'];
}

function createPhone({ dir, getCfg, exec = execFile }) {
  const localAdb = () => path.join(dir, 'platform-tools', 'adb.exe');
  function adbPath() {
    const c = getCfg() || {};
    if (c.adbPath && fs.existsSync(c.adbPath)) return c.adbPath;
    if (fs.existsSync(localAdb())) return localAdb();
    return null;
  }
  function run(args, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const bin = adbPath();
      if (!bin) return resolve({ ok: false, out: '', error: 'ยังไม่มีโปรแกรม adb (กด "ดาวน์โหลด adb" ก่อน)' });
      exec(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        const out = (String(stdout || '') + String(stderr || '')).trim();
        if (err) return resolve({ ok: false, out, error: err.killed ? 'หมดเวลา' : (out || err.message) });
        resolve({ ok: true, out });
      });
    });
  }
  async function install() {
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, 'platform-tools.zip');
    await new Promise((resolve, reject) => {
      const get = (url, hops) => https.get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) { res.resume(); return get(res.headers.location, hops + 1); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('ดาวน์โหลดไม่สำเร็จ (HTTP ' + res.statusCode + ')')); }
        const f = fs.createWriteStream(zip);
        res.pipe(f); f.on('finish', () => f.close(resolve)); f.on('error', reject);
      }).on('error', reject);
      get(ZIP_URL, 0);
    });
    await new Promise((resolve, reject) => {
      exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Expand-Archive -LiteralPath '" + zip + "' -DestinationPath '" + dir + "' -Force"],
        { timeout: 120000, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
    try { fs.unlinkSync(zip); } catch (e) { /* ignore */ }
    if (!fs.existsSync(localAdb())) throw new Error('แตกไฟล์แล้วไม่พบ adb.exe');
    return { ok: true };
  }
  async function pair(addr, code) {
    if (!ADDR_RE.test(String(addr || ''))) return { ok: false, error: 'ที่อยู่ต้องเป็นรูปแบบ IP:พอร์ต เช่น 192.168.1.50:37123' };
    if (!/^\d{6}$/.test(String(code || ''))) return { ok: false, error: 'รหัสจับคู่ต้องเป็นตัวเลข 6 หลัก' };
    const r = await run(['pair', addr, String(code)], 15000);
    if (r.ok && !/successfully paired/i.test(r.out)) return { ok: false, error: r.out || 'จับคู่ไม่สำเร็จ' };
    return r;
  }
  async function connect(addr) {
    if (!ADDR_RE.test(String(addr || ''))) return { ok: false, error: 'ที่อยู่ต้องเป็นรูปแบบ IP:พอร์ต เช่น 192.168.1.50:5555' };
    const r = await run(['connect', addr], 10000);
    if (r.ok && !/connected to/i.test(r.out)) return { ok: false, error: r.out || 'เชื่อมต่อไม่สำเร็จ' };
    return r;
  }
  async function status() {
    const bin = adbPath();
    if (!bin) return { adb: false, devices: [] };
    const r = await run(['devices'], 6000);
    return { adb: true, devices: r.ok ? parseDevices(r.out) : [] };
  }
  // ถ้าเชื่อมอยู่แล้วใช้เลย ไม่งั้นลองต่อใหม่ 1 ครั้ง (WiFi หลุดบ่อยเมื่อมือถือหลับ)
  async function ensure() {
    const c = getCfg() || {};
    if (!c.address) return { ok: false, error: 'ยังไม่ได้ตั้งที่อยู่มือถือ' };
    const st = await status();
    if (!st.adb) return { ok: false, error: 'ยังไม่มีโปรแกรม adb' };
    if (st.devices.some((d) => d.id === c.address && d.state === 'device')) return { ok: true };
    const r = await connect(c.address);
    if (!r.ok) return { ok: false, error: r.error };
    const st2 = await status();
    return st2.devices.some((d) => d.id === c.address && d.state === 'device') ? { ok: true } : { ok: false, error: 'มือถือยังไม่อนุญาต (เปิดจอมือถือแล้วกดอนุญาต)' };
  }
  async function onPhone(args) {
    const e = await ensure();
    if (!e.ok) return e;
    const c = getCfg();
    return run(['-s', c.address, ...args], 10000);
  }
  async function listApps() { const r = await onPhone(['shell', 'pm', 'list', 'packages', '-3']); return r.ok ? { ok: true, apps: parsePackages(r.out) } : r; }
  async function openPay() {
    const c = getCfg() || {};
    if (!PKG_RE.test(String(c.payPackage || ''))) return { ok: false, error: 'ยังไม่ได้เลือกแอปรับเงินบนมือถือ' };
    return onPhone(launchArgs(c.payPackage));
  }
  async function openDisplay(url) {
    if (!/^https?:\/\/[\w.\-:]+\/display$/.test(String(url || ''))) return { ok: false, error: 'ที่อยู่จอลูกค้าไม่ถูกต้อง' };
    const r = await onPhone(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    if (!r.ok) return r;
    return onPhone(displayArgs(url));
  }
  // เล่นเสียงเงินเข้าบนมือถือ: push ไฟล์ WAV แล้วสั่งเปิดด้วยตัวเล่นเสียงของเครื่อง (ผลต่างกันตามรุ่น — มีปุ่มทดสอบในหน้าตั้งค่า)
  async function playSound() {
    const e = await ensure();
    if (!e.ok) return e;
    const local = path.join(dir, 'poshero-paid.wav');
    try { fs.mkdirSync(dir, { recursive: true }); if (!fs.existsSync(local)) fs.writeFileSync(local, makeChimeWav()); } catch (err) { return { ok: false, error: err.message }; }
    const c = getCfg();
    const pushed = await run(['-s', c.address, 'push', local, REMOTE_SOUND], 10000);
    if (!pushed.ok) return pushed;
    await onPhone(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    return onPhone(soundArgs());
  }
  return { adbPath, install, pair, connect, status, listApps, openPay, openDisplay, playSound };
}

module.exports = { createPhone, parseDevices, parsePackages, launchArgs, displayArgs, soundArgs, makeChimeWav, ADDR_RE, PKG_RE };

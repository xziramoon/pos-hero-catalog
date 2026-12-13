'use strict';
// ระบบสมาชิก LINE (ใบเสร็จอิเล็กทรอนิกส์) — โมดูลฝั่ง POS Hero
// ค่าเริ่มต้น = ปิด; ทุกจุดครอบ try: พังตรงนี้ต้องไม่กระทบเซียมซี / QR ล็อกยอด / การตัดกระดาษ / ระบบรับเงิน
// ไม่ require electron ตรงนี้ (รับผ่าน init) เพื่อให้เทสต์ด้วย node ได้
//
// การทำงานกับ fortune-main.handleBatch (ก่อนตัดกระดาษ):
//   wantsBills()        → true ถ้าเปิดและตั้งค่าครบ (fortune-main จะดึงบิลจาก bill-source ให้)
//   partForBills(bills) → สร้าง receiptId (ในเครื่อง ไม่รอเน็ต), เข้าคิวส่งขึ้น Worker, คืน Buffer QR ที่จะพิมพ์ต่อท้าย
//                         ลูกค้ายืนยันที่จอลูกค้าไว้ → แนบ sessionId กับบิลแรก → Worker ผูกบิล + ส่งเข้าแชท LINE
// จากจอลูกค้า (main.js): onCart(msg) บอกว่าลูกค้าอยู่หน้าเคาน์เตอร์ไหม → จอโชว์ QR ยืนยันสมาชิก
const fs = require('fs');
const path = require('path');
const core = require('./receipt-core');
const config = require('./config');
const { createOutbox } = require('./outbox');
const { createClient } = require('./client');
const { createSessionManager } = require('./session');
const { composeReceiptPng } = require('./receipt-frame');
const { createRelayClient } = require('./relay-client');
const { readReceiptImage } = require('./receipt-image');

const MAX_QR_PER_BATCH = 3;
const SEND_EVERY_MS = 5000;
const RELAY_POLL_MS = 200;
const ARM_MS = 10 * 60 * 1000;   // คำสั่ง "ไม่พิมพ์" ค้างได้นานสุด (ปกติถูกยกเลิกพร้อมการยืนยันก่อนถึง)
const QUIET_AFTER_DROP_MS = 4000;
const PUSH_WAIT_MS = 7000;       // รอ LINE ตอบรับก่อนตัดสินว่าพิมพ์ (ต้องสั้นกว่าที่ตัวส่งต่อกักไว้)
const MAX_IMAGE_BYTES = 700 * 1024; // ตรงกับเพดานฝั่ง Worker

let ctx = null;     // { app, renderQr(c) → Promise<Buffer>, log(line), ipcMain?, BrowserWindow?, onChange? }
let cfg = config.normalizeConfig(null);
let cfgFile = '', mapFile = '';
let receiptMap = {};
let outbox = null, client = null;
let sendTimer = null, sending = false;
let lastSend = { at: 0, ok: null, error: null };
let lastReceipt = null;
let settingsWin = null;
let sessions = null;  // ยืนยันสมาชิกที่จอลูกค้า
let lastMember = null; // ผลล่าสุดของบิลที่ผูกกับสมาชิก (ให้หน้าตั้งค่าแสดง)
let phoneWin = null;   // ช่องพิมพ์เบอร์สมาชิกที่เคาน์เตอร์
let phoneKey = '', phoneKeyError = null; // ปุ่มลัดที่ลงทะเบียนอยู่จริง / เหตุผลที่ลงไม่ได้
// ---- ไม่พิมพ์กระดาษ (ผ่านตัวส่งต่อเครื่องพิมพ์) ----
let relay = null, relayTimer = null, relayInstalled = false;
let noPaperFor = null;           // sessionId ที่แคชเชียร์สั่ง "ไม่พิมพ์"
let paperlessSession = null;     // กำลังส่งบิลที่กักไว้ของ session นี้ → จอบอก "ไม่พิมพ์กระดาษ"
const waiters = new Map();       // receiptId → resolve(ผล member จาก Worker | null)
let noPaperKey = '', noPaperKeyError = null;
let quietUntil = 0;              // บิลเพิ่งถูกทิ้ง: งานลิ้นชักของบิลนั้นอาจถูกเห็นทีหลัง

function log(line) { try { if (ctx && ctx.log) ctx.log('[member] ' + line); else console.log('[member] ' + line); } catch (e) { /* ignore */ } }
function changed() { try { if (ctx && ctx.onChange) ctx.onChange(); } catch (e) { /* ignore */ } try { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('member:state', getState()); } catch (e) { /* ignore */ } }

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function writeJson(file, data) {
  try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file); return true; } catch (e) { log('write failed ' + path.basename(file) + ': ' + e.message); return false; }
}

function wantsBills() { try { return config.readiness(cfg).ready; } catch (e) { return false; } }

// บิลที่อ่านได้ → [{ receiptId, url, reused, mismatch }] + QR ที่จะพิมพ์ (บิลยอดไม่ตรงไม่พิมพ์ QR — ลูกค้าสแกนไปก็เจอแค่ "ติดต่อร้าน")
async function partForBills(bills, opts) {
  const resolveName = opts && typeof opts.resolveName === 'function' ? opts.resolveName : null;
  const out = { bufs: [], receipts: [] };
  if (!wantsBills() || !Array.isArray(bills) || !bills.length) return out;
  const now = Date.now();
  let sess = null; // ลูกค้าที่ยืนยันที่จอ — ผูกกับ "บิลใหม่" ใบแรกที่มีเลขบิลเท่านั้น (บิลพิมพ์ซ้ำไม่ผูก)
  try { sess = sessions && bills.some((b) => b && b.billNo && !b.reprint) ? sessions.consume() : null; } catch (e) { sess = null; }
  for (const bill of bills.slice(0, MAX_QR_PER_BATCH)) {
    try {
      if (!bill || !bill.billNo) { log('bill without billNo → skip'); continue; }
      const r = core.receiptForBill(receiptMap, { branch: cfg.branch, billNo: bill.billNo, now });
      receiptMap = r.map;
      writeJson(mapFile, receiptMap);
      const payload = core.billToPayload(bill, { receiptId: r.receiptId, branch: cfg.branch, posId: cfg.posId || null, issuedAt: now, resolveName });
      const useSess = sess && !bill.reprint;
      if (useSess) { payload.sessionId = sess.sessionId; log(`receipt ${r.receiptId} → member ${sess.nickname} (session ${sess.sessionId})`); }
      if (!r.reused || useSess) outbox.enqueue(payload);
      if (useSess) sess = null;
      const url = core.receiptUrl(r.receiptId, cfg);
      const info = { receiptId: r.receiptId, url, reused: r.reused, mismatch: payload.mismatch, total: payload.total, at: now };
      out.receipts.push(info);
      lastReceipt = info;
      log(`receipt ${r.receiptId}${r.reused ? ' (reprint)' : ''} total ${payload.total}${payload.mismatch ? ' MISMATCH' : ''}`);
      if (cfg.printQr && url && !payload.mismatch && ctx.renderQr) {
        const lines = ['ได้ใบเสร็จในมือถือ ดูย้อนหลังได้', 'ใบเสร็จรับเงิน'];
        try { out.bufs.push(await ctx.renderQr({ url, title: 'สแกนรับใบเสร็จใน LINE', lines })); } catch (e) { log('render qr failed: ' + (e && e.message)); }
      }
    } catch (e) { log('bill skipped: ' + (e && e.message)); }
  }
  if (sess) log(`session ${sess.sessionId} consumed but no bill could carry it`);
  if (out.receipts.length) { kick(); changed(); }
  return out;
}

// ใบเสร็จที่ POS พิมพ์เป็นภาพ (จาก bill-source คนละช่องกับ partForBills) — อัปโหลดเฉพาะเมื่อมีสมาชิกยืนยันอยู่
// image = ผลจาก receipt-image.readReceiptImage + capturedAt (เวลาไฟล์)
async function onReceiptImage(image) {
  const { receiptId, ...result } = queueImage(image);
  return result;
}
function queueImage(image) {
  if (!wantsBills()) return { sent: false, reason: 'off' };
  if (!image || !image.hash) return { sent: false, reason: 'no_image' };
  // ใส่กรอบก่อน consume: ทำรูปไม่ได้ = การยืนยันยังอยู่
  let png = null; try { png = composeReceiptPng(image, { branch: cfg.branch }); } catch (e) { log('frame failed: ' + (e && e.message)); }
  if (!png) return { sent: false, reason: 'no_frame' };
  if (png.length > MAX_IMAGE_BYTES) { log(`receipt image too big (${png.length} bytes) → skip`); return { sent: false, reason: 'too_big' }; }
  const sess = sessions ? sessions.consume({ billAt: image.capturedAt }) : null;
  if (!sess) return { sent: false, reason: 'no_member' };
  const now = Date.now(), billNo = 'IMG-' + image.hash; // ไม่อ่านเลขบิลจากภาพ: ใช้ hash ของภาพแทน (บิลเดียวกัน = เลขเดียวกัน)
  const r = core.receiptForBill(receiptMap, { branch: cfg.branch, billNo, now });
  receiptMap = r.map;
  writeJson(mapFile, receiptMap);
  outbox.enqueue({ kind: 'image', receiptId: r.receiptId, branch: cfg.branch, billNo, posId: cfg.posId || null, issuedAt: Math.round(image.capturedAt || now), image: png.toString('base64'), sessionId: sess.sessionId });
  lastReceipt = { receiptId: r.receiptId, url: null, reused: r.reused, mismatch: false, total: null, at: now };
  log(`receipt image ${r.receiptId} → member ${sess.nickname} (session ${sess.sessionId})`);
  kick(); changed();
  return { sent: true, receiptId: r.receiptId };
}

// ---- ไม่พิมพ์กระดาษ ----
// ข้อมูลที่เซียมซี/ตัวอ่านบิลต้องรู้เมื่อติดตั้งตัวส่งต่อแล้ว (null = ไม่ได้ติดตั้ง ทุกอย่างเหมือนเดิม)
function relayInfo() {
  try { return relay && relay.installed() ? { realPrinter: relay.realPrinter(), copiesDir: relay.copiesDir(), heartbeatFile: relay.heartbeatFile() } : null; } catch (e) { return null; }
}

function dropNoPaper() { noPaperFor = null; try { if (relay) relay.disarm(); } catch (e) { /* ignore */ } }

// บิลนี้ไม่พิมพ์กระดาษ = เซียมซี/ตัดกระดาษต้องไม่พิมพ์ด้วย (ร้านส่งคำสั่งเปิดลิ้นชักเป็นงานแยก ตัวเฝ้าคิวจึงเห็นแม้บิลถูกกัก)
function skipPrint() { return !!noPaperFor || Date.now() < quietUntil; }

// สั่ง/ยกเลิก "บิลนี้ไม่พิมพ์" — ใช้ได้เฉพาะตอนมีสมาชิกยืนยันแล้วและตัวส่งต่อทำงาน
function setNoPaper(on) {
  const st = sessions ? sessions.state() : null;
  if (!on) { dropNoPaper(); showConfirmed(st); return { ok: true }; }
  if (!st || st.phase !== 'confirmed') return { ok: false, reason: 'no_member' };
  if (!relay || !relay.arm(ARM_MS)) return { ok: false, reason: 'no_relay' };
  noPaperFor = st.sessionId;
  showConfirmed(st);
  log(`no paper for session ${noPaperFor}`);
  return { ok: true };
}
function showConfirmed(st) {
  if (st && st.phase === 'confirmed') overlay(noPaperFor ? { state: 'confirmed', noPaper: true } : { state: 'confirmed' });
  changed();
}
function overlay(m) { try { if (ctx.showOverlay) ctx.showOverlay(m); } catch (e) { /* ignore */ } }

// ทุกครั้งที่จอเปลี่ยนสถานะ: การยืนยันที่สั่งไม่พิมพ์ไว้หายไป/เปลี่ยนคน = ยกเลิกคำสั่งด้วย
function onSessionOverlay(m) {
  const st = sessions ? sessions.state() : null;
  if (noPaperFor && !(st && st.phase === 'confirmed' && st.sessionId === noPaperFor) && !(paperlessSession && paperlessSession === noPaperFor)) dropNoPaper();
  overlay(paperlessSession && (m.state === 'sending' || m.state === 'sent') ? { ...m, noPaper: true } : m);
  changed();
}

function waitForPush(receiptId) {
  return new Promise((resolve) => {
    let poke = null, limit = null;
    const done = (member) => { clearInterval(poke); clearTimeout(limit); waiters.delete(receiptId); resolve(member || null); };
    waiters.set(receiptId, done);
    poke = setInterval(() => { drain().catch(() => {}); }, 300);
    limit = setTimeout(() => done(null), PUSH_WAIT_MS);
    drain().catch(() => {});
  });
}

// บิลที่ตัวส่งต่อกักไว้ → 'drop' เฉพาะเมื่อ LINE รับข้อความแล้วจริง ๆ นอกนั้น 'print'
async function decideHeld(buf) {
  const wanted = noPaperFor;
  if (!wanted || !wantsBills()) return 'print';
  const image = readReceiptImage(buf);
  if (!image) { // งานอื่นที่หน้าตาคล้ายบิล (สำเนา/รายงาน): ปล่อยพิมพ์ แล้วรอบิลจริงต่อ
    const st = sessions.state();
    if (st.phase === 'confirmed' && st.sessionId === wanted) relay.arm(ARM_MS); else dropNoPaper();
    return 'print';
  }
  let pushed = false;
  try {
    paperlessSession = wanted;
    const q = queueImage({ ...image, capturedAt: Date.now() });
    if (q.sent) { const member = await waitForPush(q.receiptId); pushed = !!(member && member.pushed === true); }
    else log('held bill not sent: ' + q.reason);
  } finally { paperlessSession = null; noPaperFor = null; }
  if (pushed) quietUntil = Date.now() + QUIET_AFTER_DROP_MS;
  else overlay({ state: 'printed', hideAfterMs: 8000 });
  return pushed ? 'drop' : 'print';
}

// ตัวช่วยคัดลอกไฟล์บิล (ติดตั้งจากหน้าตั้งค่าเซียมซี) ทำงานอยู่ไหม — ไม่รู้ = null
function helperOk() { try { return ctx && typeof ctx.billHelperOk === 'function' ? !!ctx.billHelperOk() : null; } catch (e) { return null; } }

// ---- ส่งคิวขึ้น Worker ----
async function drain() {
  if (sending || !outbox || !client || !cfg.enabled) return;
  sending = true;
  try {
    for (const e of outbox.ready()) {
      const res = await client.sendReceipt(e.payload);
      if (res.kind === 'ok') {
        outbox.done(e.payload.receiptId, e.payload); lastSend = { at: Date.now(), ok: true, error: null };
        if (e.payload.sessionId) memberResult(e.payload, res.data && res.data.member);
      }
      else if (res.kind === 'permanent') {
        outbox.done(e.payload.receiptId); log(`receipt ${e.payload.receiptId} rejected: ${res.error}`); lastSend = { at: Date.now(), ok: false, error: 'Worker ไม่รับบิล: ' + res.error };
        if (e.payload.sessionId) memberResult(e.payload, null);
      }
      else { const w = waiters.get(e.payload.receiptId); if (w) w(null); outbox.fail(e.payload.receiptId); lastSend = { at: Date.now(), ok: false, error: res.kind === 'auth' ? 'Shop Key ไม่ถูกต้อง' : res.error }; break; }
    }
  } catch (e) { log('drain error: ' + (e && e.message)); } finally { sending = false; changed(); }
}
function memberResult(payload, member) {
  const m = member || { bound: false, reason: 'rejected' };
  lastMember = { at: Date.now(), receiptId: payload.receiptId, nickname: m.nickname || null, bound: !!m.bound, pushed: !!m.pushed, reason: m.reason || null };
  log(`member ${payload.receiptId}: bound=${lastMember.bound} pushed=${lastMember.pushed}${lastMember.reason ? ' (' + lastMember.reason + ')' : ''}`);
  try { if (sessions) sessions.onResult(payload.sessionId, member); } catch (e) { /* ignore */ }
  const w = waiters.get(payload.receiptId); if (w) w(member);
}
function kick() { setTimeout(() => { drain().catch(() => {}); }, 50); }

// ---- ค่าตั้ง / หน้าตั้งค่า ----
function getState() {
  const ready = config.readiness(cfg);
  const { shopKey, ...rest } = cfg;
  return { config: { ...rest, hasShopKey: !!shopKey }, ready: ready.ready, missing: ready.missing, helperOk: helperOk(), relay: relay ? { installed: relay.installed(), alive: relay.alive(), hotkey: noPaperKey, hotkeyError: noPaperKeyError } : null, pending: outbox ? outbox.size() : 0, lastSend, lastReceipt, lastMember, session: sessions ? sessions.state() : null, phoneHotkey: { active: phoneKey, error: phoneKeyError } };
}

// next.shopKey: undefined/'' = คงค่าเดิม (หน้าตั้งค่าไม่ส่ง key เดิมกลับไปแสดง)
function applyConfig(next) {
  const n = next && typeof next === 'object' ? next : {};
  if (n.noPaperHotkey !== undefined) {
    const hk = config.normalizeHotkey(n.noPaperHotkey);
    if (!hk.ok) return { ok: false, error: config.HOTKEY_ERRORS_TH[hk.error] || 'ปุ่มลัดไม่ถูกต้อง', state: getState() };
  }
  if (n.phoneHotkey !== undefined) {
    const pk = config.normalizeHotkey(n.phoneHotkey);
    if (!pk.ok) return { ok: false, error: config.HOTKEY_ERRORS_TH[pk.error] || 'ปุ่มลัดไม่ถูกต้อง', state: getState() };
  }
  const merged = { ...cfg, ...n };
  if (!n.shopKey) merged.shopKey = cfg.shopKey;
  cfg = config.normalizeConfig(merged);
  writeJson(cfgFile, cfg);
  if (cfg.enabled) { if (outbox) outbox.resetBackoff(); kick(); }
  try { if (sessions) sessions.configChanged(); } catch (e) { /* ignore */ }
  registerPhoneKey();
  registerNoPaperKey();
  changed();
  return { ok: true, state: getState() };
}

// ---- พิมพ์เบอร์สมาชิกที่เคาน์เตอร์ (แบบเซเว่น: ลูกค้าบอกเบอร์ แคชเชียร์กดปุ่มลัดแล้วพิมพ์) ----
function registerPhoneKey() {
  const gs = ctx && ctx.globalShortcut;
  try { if (phoneKey && gs) gs.unregister(phoneKey); } catch (e) { /* ignore */ }
  phoneKey = ''; phoneKeyError = null;
  if (!gs || !cfg.phoneHotkey || !cfg.enabled || !cfg.displayConfirm || !config.readiness(cfg).ready) return;
  try {
    if (gs.isRegistered(cfg.phoneHotkey)) phoneKeyError = 'ปุ่มนี้ถูกใช้โดยฟังก์ชันอื่นอยู่แล้ว';
    else if (gs.register(cfg.phoneHotkey, () => { try { openPhonePrompt(); } catch (e) { /* ignore */ } })) phoneKey = cfg.phoneHotkey;
    else phoneKeyError = 'ลงทะเบียนปุ่มลัดไม่สำเร็จ (ปุ่มนี้อาจถูกโปรแกรมอื่นใช้อยู่)';
  } catch (e) { phoneKeyError = 'ลงทะเบียนปุ่มลัดไม่สำเร็จ: ' + (e && e.message); }
  if (phoneKeyError) log('phone hotkey ' + cfg.phoneHotkey + ': ' + phoneKeyError);
}

// ปุ่มลัด "บิลนี้ไม่พิมพ์" (ใช้ตอนลูกค้าสแกน QR) — ลงทะเบียนเฉพาะเครื่องที่ติดตั้งตัวส่งต่อ
function registerNoPaperKey() {
  const gs = ctx && ctx.globalShortcut;
  try { if (noPaperKey && gs) gs.unregister(noPaperKey); } catch (e) { /* ignore */ }
  noPaperKey = ''; noPaperKeyError = null;
  if (!gs || !cfg.noPaperHotkey || !relay || !relay.installed() || !cfg.displayConfirm || !config.readiness(cfg).ready) return;
  try {
    if (gs.isRegistered(cfg.noPaperHotkey)) noPaperKeyError = 'ปุ่มนี้ถูกใช้โดยฟังก์ชันอื่นอยู่แล้ว';
    else if (gs.register(cfg.noPaperHotkey, () => { try { toggleNoPaper(); } catch (e) { /* ignore */ } })) noPaperKey = cfg.noPaperHotkey;
    else noPaperKeyError = 'ลงทะเบียนปุ่มลัดไม่สำเร็จ (ปุ่มนี้อาจถูกโปรแกรมอื่นใช้อยู่)';
  } catch (e) { noPaperKeyError = 'ลงทะเบียนปุ่มลัดไม่สำเร็จ: ' + (e && e.message); }
  if (noPaperKeyError) log('no-paper hotkey ' + cfg.noPaperHotkey + ': ' + noPaperKeyError);
}
const NO_PAPER_MSG = { no_member: 'ยังไม่มีสมาชิกยืนยัน — ให้ลูกค้าสแกนหรือบอกเบอร์ก่อน', no_relay: 'ตัวส่งต่อไม่ทำงาน — บิลจะพิมพ์ตามปกติ' };
function toggleNoPaper() {
  const on = !noPaperFor;
  const r = setNoPaper(on);
  try { if (ctx.notify) ctx.notify(r.ok ? (on ? 'บิลนี้ไม่พิมพ์กระดาษ' : 'บิลนี้พิมพ์กระดาษตามปกติ') : 'ไม่พิมพ์กระดาษไม่ได้', r.ok ? '' : NO_PAPER_MSG[r.reason]); } catch (e) { /* ignore */ }
}

// ติดตั้ง/คืนค่าตัวส่งต่อ: สคริปต์ขอสิทธิ์ผู้ดูแลเอง แล้วถามในหน้าต่างของมัน
function runRelayScript(name) {
  const dir = ctx && ctx.relayScripts;
  if (!dir) return { ok: false, error: 'ไม่พบสคริปต์ติดตั้ง' };
  try {
    // ห้ามใช้ detached: PowerShell ที่ไม่มีคอนโซลจะจบทันทีโดยไม่รันสคริปต์ → ให้ Start-Process เปิดหน้าต่างใหม่ที่มองเห็นแทน
    const file = path.join(dir, name).replace(/'/g, "''");
    const cmd = `Start-Process powershell.exe -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${file}"'`;
    const child = (ctx.spawn || require('child_process').spawn)('powershell.exe', ['-NoProfile', '-Command', cmd], { stdio: 'ignore', windowsHide: true });
    if (child && child.on) child.on('error', (e) => log('relay script failed: ' + e.message));
    return { ok: true };
  } catch (e) { return { ok: false, error: e && e.message }; }
}

function openPhonePrompt() {
  if (!ctx || !ctx.BrowserWindow || !config.readiness(cfg).ready || !cfg.displayConfirm) return;
  if (phoneWin && !phoneWin.isDestroyed()) { phoneWin.show(); phoneWin.focus(); return; }
  const w = new ctx.BrowserWindow({
    width: 380, height: 230, frame: false, alwaysOnTop: true, resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, show: false, center: true,
    backgroundColor: '#fffdf7', title: 'เบอร์สมาชิก',
    webPreferences: { preload: path.join(__dirname, 'preload-phone.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  phoneWin = w;
  w.setMenu(null);
  w.loadFile(path.join(__dirname, 'phone-prompt.html'), { query: { np: relay && relay.installed() ? '1' : '' } });
  w.once('ready-to-show', () => { try { w.show(); w.focus(); } catch (e) { /* ignore */ } });
  // กดที่อื่น (กลับไปทำงานใน Sea & Hill) = ปิดเอง ไม่ค้างบังหน้าจอ
  w.on('focus', () => { w.__focused = true; });
  w.on('blur', () => { if (w.__focused) setTimeout(() => { try { if (!w.isDestroyed() && !w.isFocused()) w.close(); } catch (e) { /* ignore */ } }, 250); });
  w.on('closed', () => { if (phoneWin === w) phoneWin = null; });
}
function closePhonePrompt() { try { if (phoneWin && !phoneWin.isDestroyed()) phoneWin.close(); } catch (e) { /* ignore */ } }

const PHONE_MSG = {
  not_found: 'ไม่พบเบอร์นี้ในสมาชิก — ให้ลูกค้าสแกน QR บนจอ (สมัครครั้งเดียว)',
  bad_phone: 'เบอร์ไม่ถูกต้อง — ใส่เบอร์มือถือ 10 หลัก',
  limited: 'ค้นหาไม่เจอหลายครั้งเกินไป รอสักครู่แล้วลองใหม่',
  offline: 'เชื่อมต่อระบบสมาชิกไม่ได้ (เน็ตหลุด?) ลองใหม่อีกครั้ง',
  auth: 'Shop Key ไม่ถูกต้อง — แจ้งผู้ดูแลระบบ',
  not_ready: 'ระบบสมาชิกปิดอยู่หรือตั้งค่าไม่ครบ'
};
// คืน { ok, nickname } เมื่อผูกแล้ว (แคชเชียร์เห็นชื่อเพื่อเช็กคนผิด — จอลูกค้าไม่โชว์) | { ok:false, message }
async function submitPhone(raw, opts) {
  const phone = core.normalizePhone(raw);
  if (!phone) return { ok: false, message: PHONE_MSG.bad_phone };
  if (!sessions) return { ok: false, message: PHONE_MSG.not_ready };
  let r;
  try { r = await sessions.confirmByPhone(phone); } catch (e) { r = { ok: false, reason: 'offline' }; }
  changed();
  if (r.ok) {
    if (opts && opts.noPaper) return { ok: true, nickname: r.nickname, noPaper: setNoPaper(true).ok };
    if (noPaperFor) setNoPaper(false); // Enter ธรรมดา = พิมพ์ตามปกติ
    return { ok: true, nickname: r.nickname };
  }
  return { ok: false, message: PHONE_MSG[r.reason] || 'ไม่สำเร็จ ลองใหม่อีกครั้ง' };
}

async function testConnection() {
  if (!client) return { ok: false, error: 'โมดูลยังไม่พร้อม' };
  const h = await client.health();
  if (h.kind !== 'ok') return { ok: false, error: h.error || 'เชื่อมต่อไม่ได้' };
  return { ok: true };
}

function openSettings() {
  if (!ctx || !ctx.BrowserWindow) return;
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new ctx.BrowserWindow({
    width: 520, height: 980, title: 'ตั้งค่าสมาชิก LINE', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload-member.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
}

function trayItems() {
  const s = cfg.enabled ? (config.readiness(cfg).ready ? 'เปิด' : 'ตั้งค่าไม่ครบ') : 'ปิด';
  const p = outbox && outbox.size() ? ` · ค้างส่ง ${outbox.size()}` : '';
  const h = cfg.enabled && helperOk() === false ? ' · ตัวอ่านบิลไม่ทำงาน' : '';
  const items = [{ label: `🪪 สมาชิก LINE: ${s}${p}${h}`, click: () => { try { openSettings(); } catch (e) { /* ignore */ } } }];
  if (cfg.enabled && cfg.displayConfirm && config.readiness(cfg).ready) items.push({ label: `📞 พิมพ์เบอร์สมาชิก${phoneKey ? ' (' + phoneKey + ')' : ''}`, click: () => { try { openPhonePrompt(); } catch (e) { /* ignore */ } } });
  const st = sessions ? sessions.state() : null;
  if (st && st.phase === 'confirmed' && relay && relay.installed()) items.push({ label: '🧾 บิลนี้ไม่พิมพ์กระดาษ' + (noPaperKey ? ' (' + noPaperKey + ')' : ''), type: 'checkbox', checked: !!noPaperFor, click: () => { try { toggleNoPaper(); } catch (e) { /* ignore */ } } });
  if (st && st.phase === 'confirmed') items.push({ label: `❌ ยกเลิกสมาชิกที่ยืนยันไว้ (คุณ ${st.nickname})`, click: () => { cancelSession(); } });
  return items;
}

// แคชเชียร์ยกเลิก (ลูกค้าเลิกซื้อ / ยืนยันผิดคน) — บิลถัดไปจะไม่เข้า LINE ของคนนั้น
function cancelSession() { try { dropNoPaper(); const had = sessions && sessions.cancel(); if (had) log('session cancelled by cashier'); changed(); return !!had; } catch (e) { return false; } }

// จอลูกค้า (custdisplay → qrlock.showCart): มีรายการ/กำลังจ่าย = ลูกค้าอยู่หน้าเคาน์เตอร์
function onCart(msg) {
  try {
    if (!sessions || !msg) return;
    const t = msg.type;
    if (t === 'cart' || t === 'pay') sessions.setCartActive(true);
    else if (t === 'idle' || t === 'thanks') sessions.setCartActive(false);
  } catch (e) { /* จอ/สมาชิกพังไม่กระทบ */ }
}

function init(context) {
  ctx = context;
  const dir = ctx.app.getPath('userData');
  cfgFile = path.join(dir, 'member-config.json');
  mapFile = path.join(dir, 'member-receipts.json');
  cfg = config.normalizeConfig(readJson(cfgFile, null));
  receiptMap = readJson(mapFile, {}) || {};
  outbox = createOutbox(path.join(dir, 'member-outbox.json')).load();
  client = createClient({ getConfig: () => cfg, fetchFn: ctx.fetch || globalThis.fetch });
  sessions = createSessionManager({
    client, getConfig: () => cfg, log,
    showOverlay: (m) => { try { onSessionOverlay(m); } catch (e) { /* ignore */ } }
  });
  noPaperFor = null; paperlessSession = null; quietUntil = 0; waiters.clear();
  relay = createRelayClient({ dir: ctx.relayDir || path.join(process.env.LOCALAPPDATA || dir, 'PosHero', 'relay'), decide: decideHeld, log });
  relay.disarm(); // คำสั่งค้างจากรอบก่อนใช้ไม่ได้แล้ว
  relayInstalled = relay.installed();
  relayTimer = setInterval(() => {
    try {
      relay.poll();
      const now = relay.installed(); // ติดตั้ง/ถอดขณะโปรแกรมเปิดอยู่
      if (now !== relayInstalled) { relayInstalled = now; registerNoPaperKey(); changed(); }
    } catch (e) { /* ignore */ }
  }, RELAY_POLL_MS);
  if (relayTimer.unref) relayTimer.unref();
  sendTimer = setInterval(() => { drain().catch(() => {}); }, SEND_EVERY_MS);
  if (sendTimer.unref) sendTimer.unref();
  if (ctx.ipcMain) {
    ctx.ipcMain.handle('member:get-state', () => { try { return getState(); } catch (e) { return null; } });
    ctx.ipcMain.handle('member:set-config', (_e, next) => { try { return applyConfig(next); } catch (e) { return { ok: false, error: e && e.message, state: getState() }; } });
    ctx.ipcMain.handle('member:test', async () => { try { return await testConnection(); } catch (e) { return { ok: false, error: e && e.message }; } });
    ctx.ipcMain.handle('member:cancel-session', () => ({ ok: cancelSession() }));
    ctx.ipcMain.handle('member:phone-submit', async (_e, phone, opts) => { try { return await submitPhone(phone, opts); } catch (e) { return { ok: false, message: PHONE_MSG.offline }; } });
    ctx.ipcMain.handle('member:phone-close', () => { closePhonePrompt(); return { ok: true }; });
    ctx.ipcMain.handle('member:relay-install', () => runRelayScript('setup-relay.ps1'));
    ctx.ipcMain.handle('member:relay-remove', () => runRelayScript('remove-relay.ps1'));
    ctx.ipcMain.handle('member:retry', () => { try { if (outbox) outbox.resetBackoff(); kick(); } catch (e) { /* ignore */ } return { ok: true }; });
  }
  registerPhoneKey();
  registerNoPaperKey();
  log(`init enabled=${cfg.enabled} branch=${cfg.branch || '-'} pending=${outbox.size()}`);
}

function shutdown() { try { if (relayTimer) clearInterval(relayTimer); dropNoPaper(); if (ctx && ctx.globalShortcut && noPaperKey) ctx.globalShortcut.unregister(noPaperKey); } catch (e) { /* ignore */ } try { if (ctx && ctx.globalShortcut && phoneKey) ctx.globalShortcut.unregister(phoneKey); } catch (e) { /* ignore */ } try { closePhonePrompt(); } catch (e) { /* ignore */ } try { if (sessions) sessions.shutdown(); } catch (e) { /* ignore */ } try { if (sendTimer) clearInterval(sendTimer); if (outbox) outbox.flush(); } catch (e) { /* ignore */ } }

module.exports = { init, shutdown, wantsBills, partForBills, onReceiptImage, setNoPaper, skipPrint, relayInfo, onCart, cancelSession, openPhonePrompt, submitPhone, trayItems, openSettings, getState, applyConfig, _drain: drain, _sessions: () => sessions };

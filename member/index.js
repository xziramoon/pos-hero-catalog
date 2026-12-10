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

const MAX_QR_PER_BATCH = 3;
const SEND_EVERY_MS = 5000;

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

function log(line) { try { if (ctx && ctx.log) ctx.log('[member] ' + line); else console.log('[member] ' + line); } catch (e) { /* ignore */ } }
function changed() { try { if (ctx && ctx.onChange) ctx.onChange(); } catch (e) { /* ignore */ } try { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('member:state', getState()); } catch (e) { /* ignore */ } }

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function writeJson(file, data) {
  try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file); return true; } catch (e) { log('write failed ' + path.basename(file) + ': ' + e.message); return false; }
}

function wantsBills() { try { return config.readiness(cfg).ready; } catch (e) { return false; } }

// บิลที่อ่านได้ → [{ receiptId, url, reused, mismatch }] + QR ที่จะพิมพ์ (บิลยอดไม่ตรงไม่พิมพ์ QR — ลูกค้าสแกนไปก็เจอแค่ "ติดต่อร้าน")
async function partForBills(bills) {
  const out = { bufs: [], receipts: [] };
  if (!wantsBills() || !Array.isArray(bills) || !bills.length) return out;
  const now = Date.now();
  let sess = null; // ลูกค้าที่ยืนยันที่จอ — ผูกกับบิลแรกที่มีเลขบิลเท่านั้น
  try { sess = sessions && bills.some((b) => b && b.billNo) ? sessions.consume() : null; } catch (e) { sess = null; }
  for (const bill of bills.slice(0, MAX_QR_PER_BATCH)) {
    try {
      if (!bill || !bill.billNo) { log('bill without billNo → skip'); continue; }
      const r = core.receiptForBill(receiptMap, { branch: cfg.branch, billNo: bill.billNo, now });
      receiptMap = r.map;
      writeJson(mapFile, receiptMap);
      const payload = core.billToPayload(bill, { receiptId: r.receiptId, branch: cfg.branch, posId: cfg.posId || null, issuedAt: now });
      if (sess) { payload.sessionId = sess.sessionId; log(`receipt ${r.receiptId} → member ${sess.nickname} (session ${sess.sessionId})`); }
      if (!r.reused || sess) outbox.enqueue(payload);
      sess = null;
      const url = core.receiptUrl(r.receiptId, cfg);
      const info = { receiptId: r.receiptId, url, reused: r.reused, mismatch: payload.mismatch, total: payload.total, at: now };
      out.receipts.push(info);
      lastReceipt = info;
      log(`receipt ${r.receiptId}${r.reused ? ' (reprint)' : ''} total ${payload.total}${payload.mismatch ? ' MISMATCH' : ''}`);
      if (cfg.printQr && url && !payload.mismatch && ctx.renderQr) {
        const lines = ['ได้ใบเสร็จในมือถือ ดูย้อนหลังได้', 'ใบเสร็จรับเงิน (ไม่ใช่ใบกำกับภาษี)'];
        try { out.bufs.push(await ctx.renderQr({ url, title: 'สแกนรับใบเสร็จใน LINE', lines })); } catch (e) { log('render qr failed: ' + (e && e.message)); }
      }
    } catch (e) { log('bill skipped: ' + (e && e.message)); }
  }
  if (out.receipts.length) { kick(); changed(); }
  return out;
}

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
      else { outbox.fail(e.payload.receiptId); lastSend = { at: Date.now(), ok: false, error: res.kind === 'auth' ? 'Shop Key ไม่ถูกต้อง' : res.error }; break; }
    }
  } catch (e) { log('drain error: ' + (e && e.message)); } finally { sending = false; changed(); }
}
function memberResult(payload, member) {
  const m = member || { bound: false, reason: 'rejected' };
  lastMember = { at: Date.now(), receiptId: payload.receiptId, nickname: m.nickname || null, bound: !!m.bound, pushed: !!m.pushed, reason: m.reason || null };
  log(`member ${payload.receiptId}: bound=${lastMember.bound} pushed=${lastMember.pushed}${lastMember.reason ? ' (' + lastMember.reason + ')' : ''}`);
  try { if (sessions) sessions.onResult(payload.sessionId, member); } catch (e) { /* ignore */ }
}
function kick() { setTimeout(() => { drain().catch(() => {}); }, 50); }

// ---- ค่าตั้ง / หน้าตั้งค่า ----
function getState() {
  const ready = config.readiness(cfg);
  const { shopKey, ...rest } = cfg;
  return { config: { ...rest, hasShopKey: !!shopKey }, ready: ready.ready, missing: ready.missing, pending: outbox ? outbox.size() : 0, lastSend, lastReceipt, lastMember, session: sessions ? sessions.state() : null };
}

// next.shopKey: undefined/'' = คงค่าเดิม (หน้าตั้งค่าไม่ส่ง key เดิมกลับไปแสดง)
function applyConfig(next) {
  const n = next && typeof next === 'object' ? next : {};
  if (n.scanHotkey !== undefined) {
    const hk = config.normalizeHotkey(n.scanHotkey);
    if (!hk.ok) return { ok: false, error: config.HOTKEY_ERRORS_TH[hk.error] || 'ปุ่มลัดไม่ถูกต้อง', state: getState() };
  }
  const merged = { ...cfg, ...n };
  if (!n.shopKey) merged.shopKey = cfg.shopKey;
  cfg = config.normalizeConfig(merged);
  writeJson(cfgFile, cfg);
  if (cfg.enabled) { if (outbox) outbox.resetBackoff(); kick(); }
  try { if (sessions) sessions.configChanged(); } catch (e) { /* ignore */ }
  changed();
  return { ok: true, state: getState() };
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
  const items = [{ label: `🪪 สมาชิก LINE: ${s}${p}`, click: () => { try { openSettings(); } catch (e) { /* ignore */ } } }];
  const st = sessions ? sessions.state() : null;
  if (st && st.phase === 'confirmed') items.push({ label: `❌ ยกเลิกสมาชิกที่ยืนยันไว้ (คุณ ${st.nickname})`, click: () => { cancelSession(); } });
  return items;
}

// แคชเชียร์ยกเลิก (ลูกค้าเลิกซื้อ / ยืนยันผิดคน) — บิลถัดไปจะไม่เข้า LINE ของคนนั้น
function cancelSession() { try { const had = sessions && sessions.cancel(); if (had) log('session cancelled by cashier'); changed(); return !!had; } catch (e) { return false; } }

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
    showOverlay: (m) => { try { if (ctx.showOverlay) ctx.showOverlay(m); } catch (e) { /* ignore */ } changed(); }
  });
  sendTimer = setInterval(() => { drain().catch(() => {}); }, SEND_EVERY_MS);
  if (sendTimer.unref) sendTimer.unref();
  if (ctx.ipcMain) {
    ctx.ipcMain.handle('member:get-state', () => { try { return getState(); } catch (e) { return null; } });
    ctx.ipcMain.handle('member:set-config', (_e, next) => { try { return applyConfig(next); } catch (e) { return { ok: false, error: e && e.message, state: getState() }; } });
    ctx.ipcMain.handle('member:test', async () => { try { return await testConnection(); } catch (e) { return { ok: false, error: e && e.message }; } });
    ctx.ipcMain.handle('member:cancel-session', () => ({ ok: cancelSession() }));
    ctx.ipcMain.handle('member:retry', () => { try { if (outbox) outbox.resetBackoff(); kick(); } catch (e) { /* ignore */ } return { ok: true }; });
  }
  log(`init enabled=${cfg.enabled} branch=${cfg.branch || '-'} pending=${outbox.size()}`);
}

function shutdown() { try { if (sessions) sessions.shutdown(); } catch (e) { /* ignore */ } try { if (sendTimer) clearInterval(sendTimer); if (outbox) outbox.flush(); } catch (e) { /* ignore */ } }

module.exports = { init, shutdown, wantsBills, partForBills, onCart, cancelSession, trayItems, openSettings, getState, applyConfig, _drain: drain, _sessions: () => sessions };

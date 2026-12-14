'use strict';
// ค่าตั้งของระบบสมาชิก (เก็บใน userData/member-config.json — ไม่อยู่ใน repo เพราะมี Shop Key)
// ตรรกะล้วน: ค่าเริ่มต้น + ทำความสะอาดค่าที่อ่านมา ไม่มี I/O
const { isBranch } = require('./receipt-core');

const DEFAULTS = Object.freeze({
  enabled: false,          // ค่าเริ่มต้น = ปิด ต้องเปิดเองในหน้าตั้งค่า
  branch: '',              // 'W' วงเวียน / 'K' แยกคลองยาง — ว่าง = ยังไม่ตั้ง (ไม่ทำงาน)
  posId: '',
  workerUrl: '',           // https://<member-worker>.workers.dev
  shopKey: '',             // แยกต่อสาขา ห้าม commit
  qrMode: 'liff',          // 'liff' | 'chat'
  liffId: '',
  oaId: '',                // LINE OA ID เช่น @abc1234
  displayConfirm: true,    // ลูกค้ายืนยันสมาชิกที่จอลูกค้า → บิลเข้าแชท LINE เอง (ต้องเปิดจอลูกค้าแสดงรายการ)
  printQr: false,          // พิมพ์ QR รับใบเสร็จท้ายบิล (ทางสำรอง ค่าเริ่มต้นปิด)
  displaySeconds: 60,
  saveBills: false,        // เก็บบิลไว้ไม่พิมพ์จนกว่าจะกด (ต้องติดตั้งตัวส่งต่อ)
  printBillHotkey: 'Ctrl+Alt+R', // ปุ่มลัด "พิมพ์บิลล่าสุด" ('' = ปิด)
  phoneHotkey: 'Ctrl+Alt+P' // ปุ่มลัดเปิดช่องพิมพ์เบอร์โทรสมาชิกที่เคาน์เตอร์ ('' = ปิด)
});

// ปุ่มลัดต้องมี Ctrl หรือ Alt: ปุ่มเดี่ยว (เช่น F9) เป็นปุ่มลัดทั้งเครื่อง จะไปแย่งปุ่มของ Sea & Hill
// และ Shift+ตัวอักษร คือการพิมพ์ตัวใหญ่ธรรมดา
const MODS = ['CommandOrControl', 'CmdOrCtrl', 'Control', 'Ctrl', 'Alt', 'AltGr', 'Option', 'Shift', 'Super', 'Meta'];
function normalizeHotkey(s) {
  const raw = String(s == null ? '' : s).trim();
  if (!raw) return { ok: true, accelerator: '' };
  const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return { ok: false, error: 'needs_modifier' };
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (MODS.some((m) => m.toLowerCase() === key.toLowerCase())) return { ok: false, error: 'needs_key' };
  const canon = (m) => { const l = m.toLowerCase(); return l === 'control' || l === 'ctrl' ? 'Ctrl' : l === 'cmdorctrl' || l === 'commandorcontrol' ? 'CommandOrControl' : MODS.find((x) => x.toLowerCase() === l) || null; };
  const cm = mods.map(canon);
  if (cm.some((m) => !m)) return { ok: false, error: 'bad_modifier' };
  if (!cm.some((m) => m === 'Ctrl' || m === 'CommandOrControl' || m === 'Alt' || m === 'AltGr')) return { ok: false, error: 'needs_modifier' };
  if (!/^([A-Za-z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Insert|Delete|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|num[0-9])$/i.test(key)) return { ok: false, error: 'bad_key' };
  const uniq = [...new Set(cm)];
  const k = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1);
  return { ok: true, accelerator: [...uniq, k].join('+') };
}

const HOTKEY_ERRORS_TH = {
  needs_modifier: 'ต้องกด Ctrl หรือ Alt ร่วมด้วย (ปุ่มเดี่ยวจะไปชนกับปุ่มของ Sea & Hill)',
  needs_key: 'ต้องมีปุ่มหลักหนึ่งปุ่ม เช่น Ctrl+Alt+M',
  bad_modifier: 'ปุ่มประกอบไม่ถูกต้อง',
  bad_key: 'ใช้ปุ่มนี้เป็นปุ่มลัดไม่ได้'
};

function normalizeConfig(c) {
  const o = c && typeof c === 'object' ? c : {};
  const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const url = str(o.workerUrl, 300).replace(/\/+$/, '');
  const secs = Number(o.displaySeconds);
  const hk = o.printBillHotkey === undefined ? { ok: true, accelerator: DEFAULTS.printBillHotkey } : normalizeHotkey(o.printBillHotkey);
  const pk = o.phoneHotkey === undefined ? { ok: true, accelerator: DEFAULTS.phoneHotkey } : normalizeHotkey(o.phoneHotkey);
  return {
    enabled: o.enabled === true,
    branch: isBranch(o.branch) ? o.branch : '',
    posId: str(o.posId, 40),
    workerUrl: /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) ? url : '',
    shopKey: str(o.shopKey, 200),
    qrMode: o.qrMode === 'chat' ? 'chat' : 'liff',
    liffId: str(o.liffId, 64),
    oaId: str(o.oaId, 40),
    displayConfirm: o.displayConfirm !== false,
    printQr: o.printQr === true,
    displaySeconds: Number.isFinite(secs) && secs >= 10 && secs <= 600 ? Math.round(secs) : DEFAULTS.displaySeconds,
    saveBills: o.saveBills === true,
    printBillHotkey: hk.ok ? hk.accelerator : DEFAULTS.printBillHotkey,
    phoneHotkey: pk.ok ? pk.accelerator : DEFAULTS.phoneHotkey
  };
}

// พร้อมทำงานจริงไหม (เปิดอยู่ + ตั้งค่าครบ) — ไม่พร้อม = ไม่พิมพ์ QR ไม่ส่งอะไร
function readiness(cfg) {
  const missing = [];
  if (!cfg.branch) missing.push('รหัสสาขา');
  if (!cfg.workerUrl) missing.push('URL ของ Worker');
  if (!cfg.shopKey) missing.push('Shop Key');
  if ((cfg.displayConfirm || (cfg.printQr && cfg.qrMode === 'liff')) && !cfg.liffId) missing.push('LIFF ID');
  if (cfg.printQr && cfg.qrMode === 'chat' && !cfg.oaId) missing.push('LINE OA ID');
  return { ready: cfg.enabled && !missing.length, missing };
}

module.exports = { DEFAULTS, normalizeConfig, normalizeHotkey, HOTKEY_ERRORS_TH, readiness };

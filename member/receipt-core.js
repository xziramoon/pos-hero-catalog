'use strict';
// ระบบสมาชิก LINE — ตรรกะล้วน (ไม่มี I/O, ไม่พึ่ง Electron) ทดสอบด้วย node ได้
// สร้าง receiptId/token, แปลงบิลเป็น payload, ตรวจยอด, คำนวณแต้ม (ฝั่งแอปใช้แสดงผลเท่านั้น — Worker คำนวณซ้ำเป็นตัวจริง)
// ลิงก์ QR, จำบิลที่ออกใบเสร็จแล้ว (บิลพิมพ์ซ้ำต้องได้ QR เดิม)
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // เดียวกับ fortune/coupon-core.js (ไม่มี 0/O/1/I)
const TOKEN_LEN = 6;
const BRANCHES = ['W', 'K']; // W = วงเวียน, K = แยกคลองยาง
const DAY_MS = 24 * 60 * 60 * 1000;
const PAYMENTS = ['cash', 'transfer', 'welfare', 'other'];

const DEFAULT_POINT_RULES = Object.freeze({
  bahtPerPoint: 25,
  excludePayments: [],
  minBillForPoints: 0
});

const round2 = (n) => Math.round(n * 100) / 100;
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// ---------- token / receiptId ----------
function makeToken(len = TOKEN_LEN, randomInt = crypto.randomInt) {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

// เลขบิลของ Sea & Hill เช่น "WR251210-15" — ยอมเฉพาะ A-Z 0-9 และ - เพื่อให้ใส่ใน URL ได้ตรง ๆ
const BILL_NO_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/;
const TOKEN_RE = new RegExp('^[' + ALPHABET + ']{' + TOKEN_LEN + '}$');

function isBranch(b) { return BRANCHES.includes(b); }

function makeReceiptId(branch, billNo, token) {
  if (!isBranch(branch)) throw new Error('รหัสสาขาไม่ถูกต้อง');
  if (!BILL_NO_RE.test(String(billNo || ''))) throw new Error('เลขที่บิลไม่ถูกต้อง');
  if (!TOKEN_RE.test(String(token || ''))) throw new Error('token ไม่ถูกต้อง');
  return `${branch}-${billNo}-${token}`;
}

// "W-WR251210-15-ABC234" → { branch, billNo, token } หรือ null
function parseReceiptId(id) {
  const s = String(id == null ? '' : id).trim().toUpperCase();
  const m = s.match(/^([A-Z])-(.+)-([A-Z0-9]+)$/);
  if (!m || !isBranch(m[1]) || !BILL_NO_RE.test(m[2]) || !TOKEN_RE.test(m[3])) return null;
  return { branch: m[1], billNo: m[2], token: m[3] };
}

// ---------- ตรวจยอด ----------
// ผลรวมรายการ - ส่วนลด ต้องเท่ากับยอดสุทธิ (คลาดได้ ±0.01) ไม่ตรง/ข้อมูลไม่พอ = mismatch → ไม่ให้แต้ม ไม่ส่งใบเสร็จ
function checkTotals(bill) {
  const items = bill && Array.isArray(bill.items) ? bill.items : [];
  const total = bill ? bill.total : null;
  if (!items.length || !isNum(total)) return { mismatch: true, reason: 'no_items_or_total', sum: null, expected: total };
  if (items.some((it) => !it || !isNum(it.total))) return { mismatch: true, reason: 'bad_item', sum: null, expected: total };
  const discount = isNum(bill.discount) ? Math.abs(bill.discount) : 0;
  const sum = round2(items.reduce((a, it) => a + it.total, 0));
  const net = round2(sum - discount);
  const ok = Math.abs(net - total) <= 0.011;
  return { mismatch: !ok, reason: ok ? null : 'sum_differs', sum, discount, net, expected: total };
}

// ---------- บิล → payload ที่ส่งขึ้น Worker ----------
function normPayment(p) { return PAYMENTS.includes(p) ? p : (p ? 'other' : null); }

// ชื่อสินค้าจาก Sea & Hill มักเพี้ยน (สระอำแตกเป็น ํ+า, ตัวขยะ U+FFFD แทนวรรณยุกต์ที่ฟอนต์ไม่มี,
// เว้นวรรคก่อนสระ/วรรณยุกต์) — ล้างเท่าที่ล้างได้โดยไม่เดา: ถ้ามีชื่อตรงในแคตตาล็อก จะใช้ชื่อนั้นแทน (resolveName)
const THAI_MARKS = '\u0e31\u0e34-\u0e3a\u0e47-\u0e4e';
function cleanThaiName(s) {
  let t = String(s == null ? '' : s).normalize('NFC');
  t = t.replace(/[\u0000-\u001f\u007f\ufffd]/g, '');
  t = t.replace(/\u0e4d([\u0e48-\u0e4b])\u0e32/g, '$1\u0e33');   // ํ + วรรณยุกต์ + า → วรรณยุกต์ + ำ (น้ำ)
  t = t.replace(/\u0e4d\u0e32/g, '\u0e33');                       // ํ + า → ำ
  t = t.replace(new RegExp('\\s+([' + THAI_MARKS + '])', 'g'), '$1'); // "ย ์" → "ย์"
  t = t.replace(new RegExp('([' + THAI_MARKS + '])\\1+', 'g'), '$1');  // เครื่องหมายซ้ำ
  return t.replace(/\s{2,}/g, ' ').trim();
}

function billToPayload(bill, { receiptId, branch, posId = null, issuedAt, resolveName = null }) {
  const chk = checkTotals(bill);
  const nameOf = (raw) => {
    let r = null;
    if (typeof resolveName === 'function') { try { r = resolveName(raw); } catch (e) { r = null; } }
    return String(r || cleanThaiName(raw)).slice(0, 120);
  };
  const items = (bill.items || []).map((it) => ({ name: nameOf(it.name), unit: it.unit, qty: it.qty, total: it.total }));
  return {
    receiptId,
    branch,
    billNo: bill.billNo,
    posId,
    issuedAt,
    billDate: bill.date || null, // ข้อความวันที่บนบิล เก็บไว้ตรวจ
    items,
    subtotal: chk.sum,
    discount: isNum(bill.discount) ? Math.abs(bill.discount) : 0,
    total: bill.total,
    payment: normPayment(bill.payment),
    received: isNum(bill.received) ? bill.received : null,
    change: isNum(bill.change) ? bill.change : null,
    rawLines: Array.isArray(bill.rawLines) ? bill.rawLines.slice(0, 200).map((l) => String(l).slice(0, 200)) : null,
    mismatch: chk.mismatch
  };
}

// ---------- แต้ม ----------
function normalizePointRules(r) {
  const o = r && typeof r === 'object' ? r : {};
  const bpp = Number(o.bahtPerPoint);
  const min = Number(o.minBillForPoints);
  return {
    bahtPerPoint: Number.isFinite(bpp) && bpp > 0 ? bpp : DEFAULT_POINT_RULES.bahtPerPoint,
    excludePayments: Array.isArray(o.excludePayments) ? o.excludePayments.filter((p) => PAYMENTS.includes(p)) : [],
    minBillForPoints: Number.isFinite(min) && min >= 0 ? min : 0
  };
}

// แต้มของบิล: ปัดลง; mismatch/void/วิธีจ่ายที่ยกเว้น/ยอดไม่ถึงขั้นต่ำ = 0
function calcPoints({ total, payment, mismatch, status }, rules) {
  const r = normalizePointRules(rules);
  if (mismatch || status === 'void' || !isNum(total) || total <= 0) return 0;
  if (payment && r.excludePayments.includes(payment)) return 0;
  if (total < r.minBillForPoints) return 0;
  return Math.floor(round2(total) / r.bahtPerPoint + 1e-9);
}

// ---------- ลิงก์ QR ----------
// liff: เปิดในแอป LINE เสมอ (ลิงก์ worker ตรง ๆ จะเปิดในเบราว์เซอร์ ทำให้ login LINE ไม่ได้)
// chat: เปิดแชท OA พร้อมข้อความ "ใบเสร็จ <id>" ให้ลูกค้ากดส่ง → webhook ตอบด้วย Reply API (ไม่นับโควตา)
function receiptUrl(receiptId, { qrMode = 'liff', liffId = '', oaId = '' } = {}) {
  if (qrMode === 'chat') {
    const oa = String(oaId || '').trim().replace(/^@?/, '@');
    if (oa.length < 2) return null;
    return `https://line.me/R/oaMessage/${encodeURIComponent(oa)}/?${encodeURIComponent('ใบเสร็จ ' + receiptId)}`;
  }
  const id = String(liffId || '').trim();
  if (!/^[\w-]{6,64}$/.test(id)) return null;
  return `https://liff.line.me/${id}/r?id=${encodeURIComponent(receiptId)}`;
}

// ---------- จำบิลที่ออกใบเสร็จแล้ว (บิลพิมพ์ซ้ำ = QR เดิม แม้เน็ตหลุด) ----------
// map = { [branch + ':' + billNo]: { receiptId, at } } — ผู้เรียกเป็นคนเก็บลงไฟล์
// คืน { receiptId, reused, map } โดย map ที่คืนถูกตัดรายการเก่ากว่า keepDays แล้ว
function receiptForBill(map, { branch, billNo, now, keepDays = 10, randomInt }) {
  const t = now;
  const out = {};
  for (const [k, v] of Object.entries(map || {})) if (v && v.receiptId && t - v.at <= keepDays * DAY_MS) out[k] = v;
  const key = branch + ':' + billNo;
  if (out[key]) return { receiptId: out[key].receiptId, reused: true, map: out };
  const receiptId = makeReceiptId(branch, billNo, makeToken(TOKEN_LEN, randomInt));
  out[key] = { receiptId, at: t };
  return { receiptId, reused: false, map: out };
}

// เบอร์มือถือไทย → '0812345678' หรือ null (รับ +66/66 นำหน้า, เว้นวรรค/ขีด/วงเล็บ, เลขไทย) — ตรงกับ Worker
function normalizePhone(s) {
  let t = String(s == null ? '' : s).replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0E50)).replace(/[\s\-().]/g, '');
  if (/^\+?66/.test(t)) t = '0' + t.replace(/^\+?66/, '');
  return /^0[689]\d{8}$/.test(t) ? t : null;
}

module.exports = {
  normalizePhone,
  ALPHABET, TOKEN_LEN, BRANCHES, PAYMENTS, DEFAULT_POINT_RULES,
  makeToken, makeReceiptId, parseReceiptId, isBranch,
  checkTotals, cleanThaiName, billToPayload, normalizePointRules, calcPoints,
  receiptUrl, receiptForBill
};

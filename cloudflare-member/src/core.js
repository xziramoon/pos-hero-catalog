// ตรรกะล้วนของ Worker สมาชิก (ไม่มี I/O) — ทดสอบด้วย node ได้ (test/core.test.mjs)
// กติกาเดียวกับ member/receipt-core.js ฝั่งแอป แต่ฝั่งนี้คือ "ตัวจริง": ห้ามเชื่อ mismatch/แต้มที่แอปส่งมา

export const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const BRANCHES = { W: 'สาขาวงเวียน', K: 'สาขาแยกคลองยาง' };
export const PAYMENTS = ['cash', 'transfer', 'welfare', 'other'];
export const DAY_MS = 24 * 60 * 60 * 1000;

const BILL_NO_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/;
const TOKEN_RE = new RegExp('^[' + ALPHABET + ']{6}$');
const round2 = (n) => Math.round(n * 100) / 100;
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

export function parseReceiptId(id) {
  const s = String(id == null ? '' : id).trim().toUpperCase();
  const m = s.match(/^([A-Z])-(.+)-([A-Z0-9]+)$/);
  if (!m || !BRANCHES[m[1]] || !BILL_NO_RE.test(m[2]) || !TOKEN_RE.test(m[3])) return null;
  return { receiptId: s, branch: m[1], billNo: m[2], token: m[3] };
}

export function checkTotals({ items, discount, total }) {
  if (!Array.isArray(items) || !items.length || !isNum(total)) return { mismatch: true, sum: null };
  if (items.some((it) => !it || !isNum(it.total))) return { mismatch: true, sum: null };
  const sum = round2(items.reduce((a, it) => a + it.total, 0));
  const net = round2(sum - (isNum(discount) ? Math.abs(discount) : 0));
  return { mismatch: Math.abs(net - total) > 0.011, sum };
}

export function calcPoints({ total, payment, mismatch, status }, rules = {}) {
  const bpp = Number(rules.bahtPerPoint) > 0 ? Number(rules.bahtPerPoint) : 25;
  const min = Number(rules.minBillForPoints) >= 0 ? Number(rules.minBillForPoints) : 0;
  const ex = Array.isArray(rules.excludePayments) ? rules.excludePayments : [];
  if (mismatch || status === 'void' || !isNum(total) || total <= 0) return 0;
  if (payment && ex.includes(payment)) return 0;
  if (total < min) return 0;
  return Math.floor(round2(total) / bpp + 1e-9);
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const numOrNull = (v) => (isNum(v) ? v : null);

export const MAX_IMAGE_BYTES = 700 * 1024;
const IMAGE_B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// บิลรูป (POS พิมพ์เป็นภาพ): ไม่มีรายการ/ยอดเป็นตัวเลข มีแต่ PNG ; ส่งมาเฉพาะบิลที่สมาชิกยืนยันแล้ว
function validateImage(p, id, now) {
  const b64 = typeof p.image === 'string' ? p.image : '';
  if (!b64.startsWith('iVBORw0KGgo') || b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !IMAGE_B64_RE.test(b64)) return { ok: false, error: 'bad_image' };
  if (!SESSION_ID_RE.test(String(p.sessionId || ''))) return { ok: false, error: 'no_session' };
  return {
    ok: true,
    receipt: {
      kind: 'image', receiptId: id.receiptId, branch: id.branch, billNo: id.billNo, posId: str(p.posId, 40), issuedAt: clampIssuedAt(p.issuedAt, now),
      billDate: null, items: [], subtotal: null, discount: 0, total: 0, payment: null, received: null, change: null, rawText: null, mismatch: false,
      image: b64, sessionId: p.sessionId
    }
  };
}
// เวลาออกบิล: เชื่อเวลาเครื่อง POS ได้ถ้าไม่เพี้ยนเกิน (ส่งจาก outbox ช้าได้หลายวัน) — อนาคตเกิน 10 นาที/อดีตเกิน 30 วัน ใช้เวลาเซิร์ฟเวอร์
function clampIssuedAt(v, now) {
  const t = isNum(v) ? Math.round(v) : now;
  return t > now + 10 * 60 * 1000 || t < now - 30 * DAY_MS ? now : t;
}

// ตรวจ + ทำความสะอาดบิลที่ POS Hero ส่งมา → { ok, receipt } หรือ { ok:false, error }
// branch ต้องตรงกับ Shop Key ที่ใช้ (กันสาขาหนึ่งส่งบิลแทนอีกสาขา)
export function validateReceipt(p, { keyBranch, now }) {
  if (!p || typeof p !== 'object') return { ok: false, error: 'bad_body' };
  const id = parseReceiptId(p.receiptId);
  if (!id) return { ok: false, error: 'bad_receipt_id' };
  if (id.branch !== keyBranch) return { ok: false, error: 'wrong_branch' };
  if (p.branch !== undefined && p.branch !== id.branch) return { ok: false, error: 'wrong_branch' };
  if (p.billNo !== undefined && p.billNo !== id.billNo) return { ok: false, error: 'bill_no_differs' };
  if (p.kind === 'image') return validateImage(p, id, now);
  if (!Array.isArray(p.items) || p.items.length > 300) return { ok: false, error: 'bad_items' };
  if (!isNum(p.total) || p.total < 0 || p.total > 10000000) return { ok: false, error: 'bad_total' };
  const items = p.items.map((it) => ({
    name: str(it && it.name, 120) || '',
    unit: numOrNull(it && it.unit),
    qty: numOrNull(it && it.qty),
    total: numOrNull(it && it.total)
  }));
  const discount = isNum(p.discount) ? Math.abs(p.discount) : 0;
  const chk = checkTotals({ items, discount, total: p.total });
  const issuedAt = clampIssuedAt(p.issuedAt, now);
  const rawLines = Array.isArray(p.rawLines) ? p.rawLines.slice(0, 200).map((l) => String(l).slice(0, 200)) : null;
  return {
    ok: true,
    receipt: {
      receiptId: id.receiptId,
      branch: id.branch,
      billNo: id.billNo,
      posId: str(p.posId, 40),
      issuedAt,
      billDate: str(p.billDate, 40),
      items,
      subtotal: chk.sum,
      discount,
      total: round2(p.total),
      payment: PAYMENTS.includes(p.payment) ? p.payment : (p.payment ? 'other' : null),
      received: numOrNull(p.received),
      change: numOrNull(p.change),
      rawText: rawLines ? rawLines.join('\n') : null,
      mismatch: !!(p.mismatch || chk.mismatch),
      sessionId: typeof p.sessionId === 'string' && /^[A-Z2-9]{10}$/.test(p.sessionId) ? p.sessionId : null
    }
  };
}

// การรับใบเสร็จ (claim) — ตัดสินจากแถวในฐานข้อมูล → { status, ... }
//   pending  ยังไม่มีบิลนี้ (เน็ตร้านช้า หรือรหัสผิด)
//   review   บิลยอดไม่ตรง/ถูกยกเลิก ให้ติดต่อร้าน
//   expired  เกินเวลารับ และยังไม่มีใครรับ
//   taken    มีคนอื่นรับไปแล้ว
//   claimed  ของคนนี้ (isNew = เพิ่งรับครั้งนี้)
export function decideClaim(row, { userId, now, claimWindowDays = 7 }) {
  if (!row) return { status: 'pending' };
  if (row.claimed_by && row.claimed_by === userId) return { status: 'claimed', isNew: false };
  if (row.claimed_by) return { status: 'taken' };
  if (row.status === 'void' || row.mismatch) return { status: 'review' };
  if (now - row.issued_at > claimWindowDays * DAY_MS) return { status: 'expired' };
  return { status: 'claimed', isNew: true };
}

export const CLAIM_MESSAGES = {
  pending: 'กำลังเตรียมใบเสร็จ ลองใหม่อีกครั้งใน 1 นาที',
  review: 'บิลนี้ต้องให้ร้านตรวจสอบก่อน กรุณาติดต่อพนักงาน',
  expired: 'บิลนี้เกินเวลารับใบเสร็จแล้ว',
  taken: 'บิลนี้มีผู้รับไปแล้ว',
  limited: 'ลองหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
};

// แถวในฐานข้อมูล → ใบเสร็จที่ส่งให้หน้า LIFF/Flex
export function receiptView(row) {
  let items = [];
  try { items = JSON.parse(row.items_json || '[]'); } catch (e) { items = []; }
  const view = {
    receiptId: row.receipt_id,
    branch: row.branch,
    branchName: BRANCHES[row.branch] || row.branch,
    billNo: row.bill_no,
    issuedAt: row.issued_at,
    billDate: row.bill_date,
    items,
    subtotal: row.subtotal,
    discount: row.discount,
    total: row.total,
    payment: row.payment,
    received: row.received,
    change: row.change
  };
  // บิลรูป: ไม่มียอดเป็นตัวเลข ; imageKey = null เมื่อรูปหมดอายุ
  if (row.image_key) return { ...view, kind: 'image', imageKey: row.has_image ? row.image_key : null, total: null };
  return view;
}

export const PAYMENT_TH = { cash: 'เงินสด', transfer: 'โอนเงิน', welfare: 'บัตรสวัสดิการ', other: 'อื่น ๆ' };

export function baht(n) {
  if (!isNum(n)) return '-';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// วันที่แบบไทย (พ.ศ.) เวลาไทย: "10 ธ.ค. 2569 14:05"
const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
export function thaiDateTime(ms) {
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear() + 543} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

// ข้อความในแชท "ใบเสร็จ <id>" (โหมดแชท) → receiptId หรือ null
export function parseChatCommand(text) {
  const m = String(text || '').trim().match(/^ใบเสร็จ\s+([A-Za-z0-9-]{10,60})$/);
  return m ? (parseReceiptId(m[1]) || null) : null;
}

// ---------- ยืนยันสมาชิกที่จอลูกค้า (session) ----------
// POS ขอ session → จอลูกค้าโชว์ QR → ลูกค้าสแกนด้วย LINE กดยืนยัน → บิลถัดไปของเครื่องนั้นผูกกับลูกค้า + ส่งเข้าแชท
export const SESSION_WAIT_MS = 3 * 60 * 1000;      // QR บนจอใช้ได้ 3 นาที (POS หมุนใหม่เอง) — รูปถ่าย QR เก่าใช้ไม่ได้
export const SESSION_CONFIRMED_MS = 15 * 60 * 1000; // ยืนยันแล้วรอบิลได้ 15 นาที
export const SESSION_BIND_MS = 24 * 60 * 60 * 1000; // บิลจาก outbox (เน็ตหลุด) มาช้าได้ถึง 24 ชม.

export function newId(len = 10, rand = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const b = rand(len); let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[b[i] % ALPHABET.length]; // 256 หาร 32 ลงตัว ไม่เอียง
  return s;
}
export const SESSION_ID_RE = new RegExp('^[' + ALPHABET + ']{10}$');

// สถานะ session ณ ตอนนี้ (ตามเวลา)
export function sessionState(row, now) {
  if (!row) return 'missing';
  if (row.status === 'cancelled') return 'cancelled';
  if (row.used_at) return 'used';
  if (row.confirmed_at) return now - row.confirmed_at <= SESSION_CONFIRMED_MS ? 'confirmed' : 'expired';
  return now <= row.expires_at ? 'waiting' : 'expired';
}

// ลูกค้ากดยืนยัน → ผลลัพธ์
export function decideConfirm(row, { userId, now }) {
  const st = sessionState(row, now);
  if (st === 'missing' || st === 'expired' || st === 'cancelled') return 'expired';
  if (st === 'used') return row.line_user_id === userId ? 'used' : 'taken';
  if (st === 'confirmed') return row.line_user_id === userId ? 'ok' : 'taken';
  return 'ok';
}

// บิลมาถึงพร้อม sessionId → ผูกกับลูกค้าได้ไหม (ไม่ดูอายุ 15 นาที เพราะ POS ตัดสินตอนพิมพ์บิลแล้ว แต่ต้องไม่เกิน 24 ชม.)
export function canBind(row, { branch, now }) {
  return !!(row && row.confirmed_at && !row.used_at && row.status !== 'cancelled' && row.branch === branch && row.line_user_id && now - row.confirmed_at <= SESSION_BIND_MS);
}

// เดือนตามเวลาไทย สำหรับนับโควตา push: '2026-12'
export function monthKey(ms) {
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

export function cleanNickname(s, fallback = '') {
  const t = String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
  return t || String(fallback || '').slice(0, 30) || 'ลูกค้า';
}

// เบอร์มือถือไทย → '0812345678' หรือ null (รับ +66/66 นำหน้า, เว้นวรรค/ขีด/วงเล็บ, เลขไทย)
export function normalizePhone(s) {
  let t = String(s == null ? '' : s).replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0E50)).replace(/[\s\-().]/g, '');
  if (/^\+?66/.test(t)) t = '0' + t.replace(/^\+?66/, '');
  return /^0[689]\d{8}$/.test(t) ? t : null;
}
// โชว์เบอร์แบบปิดบัง: 081-xxx-5678
export function maskPhone(p) {
  return typeof p === 'string' && p.length === 10 ? p.slice(0, 3) + '-xxx-' + p.slice(6) : null;
}

export const CONFIRM_MESSAGES = {
  bad_phone: 'เบอร์โทรไม่ถูกต้อง ใส่เบอร์มือถือ 10 หลัก เช่น 0812345678',
  phone_taken: 'เบอร์นี้ผูกกับ LINE อื่นอยู่แล้ว กรุณาแจ้งพนักงาน',
  limited: 'ลองบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่',
  expired: 'QR นี้หมดเวลาแล้ว กรุณาสแกน QR ใหม่บนจอที่เคาน์เตอร์',
  taken: 'มีลูกค้าท่านอื่นยืนยันกับ QR นี้แล้ว กรุณาแจ้งพนักงาน',
  used: 'บิลนี้ส่งเข้า LINE ของคุณแล้ว'
};

// Durable Object `Member` (SQLite) — instance เดียวทั้งร้าน (idFromName("ueng-lak-seng"))
// เรียกจาก Worker เท่านั้น (POST /rpc) — การตรวจ Shop Key / ลายเซ็น / ID token ทำที่ Worker ก่อนส่งมาที่นี่
import { decideClaim, receiptView, DAY_MS, newId, sessionState, decideConfirm, canBind, monthKey, cleanNickname, normalizePhone, maskPhone, SESSION_WAIT_MS } from './core.js';

const SCHEMA_VERSION = 4;
const IMAGE_KEEP_DAYS = 90; // รูปใบเสร็จเก็บนานเท่านี้ แล้วลบเฉพาะรูป (แถวบิลยังอยู่)
const HOUR_MS = 60 * 60 * 1000;
const PURGE_EVERY_MS = HOUR_MS;
const RATE_LIMITS = { user: 20, ip: 60 }; // ครั้งที่รับไม่สำเร็จต่อชั่วโมง
const PHONE_LOOKUP_MISS_MAX = 40;         // POS ค้นเบอร์แล้วไม่เจอได้กี่ครั้งต่อชั่วโมงต่อสาขา (กันไล่เดาเบอร์)

const DEFAULT_SETTINGS = {
  claimWindowDays: 7,
  unclaimedKeepDays: 30, // ใบเสร็จไม่มีคนรับเกินนี้ → ลบรายการสินค้า/บรรทัดดิบ เหลือแค่ยอด
  pushMonthlyCap: 280    // ส่งเข้าแชทได้กี่ข้อความต่อเดือน (แพ็กเกจฟรี 300) เกินแล้วเก็บใน "ใบเสร็จของฉัน" อย่างเดียว
};

export class Member {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.lastPurge = 0;
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  migrate() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
    const v = Number((this.sql.exec("SELECT value FROM settings WHERE key = 'schema_version'").toArray()[0] || {}).value || 0);
    if (v < 1) {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS receipts (
        receipt_id TEXT PRIMARY KEY,
        branch TEXT NOT NULL,
        bill_no TEXT NOT NULL,
        pos_id TEXT,
        issued_at INTEGER NOT NULL,
        bill_date TEXT,
        items_json TEXT,
        subtotal REAL, discount REAL, total REAL NOT NULL,
        payment TEXT,
        received REAL, change REAL,
        raw_text TEXT,
        mismatch INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok',
        claimed_by TEXT,
        member_id TEXT,
        claimed_at INTEGER,
        points_earned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE (branch, bill_no)
      )`);
      this.sql.exec('CREATE INDEX IF NOT EXISTS receipts_claimed_by ON receipts (claimed_by, issued_at)');
      this.sql.exec('CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)');
    }
    if (v < 2) {
      // line_user_id เว้นว่างได้: ลบข้อมูลสมาชิก = ตัดการผูก LINE แต่เก็บใบเสร็จแบบไม่ผูกคน
      this.sql.exec(`CREATE TABLE IF NOT EXISTS members (
        member_id TEXT PRIMARY KEY,
        line_user_id TEXT UNIQUE,
        nickname TEXT,
        consent_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        branch TEXT NOT NULL,
        pos_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        line_user_id TEXT,
        nickname TEXT,
        confirmed_at INTEGER,
        used_at INTEGER,
        receipt_id TEXT,
        status TEXT NOT NULL DEFAULT 'open'
      )`);
    }
    if (v < 3) {
      // เบอร์โทรสมาชิก (ลูกค้ากรอกเองใน LINE ไม่ยืนยัน OTP) — เบอร์เดียวผูกได้บัญชี LINE เดียว
      this.sql.exec('ALTER TABLE members ADD COLUMN phone TEXT');
      this.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS members_phone ON members(phone) WHERE phone IS NOT NULL AND deleted_at IS NULL');
    }
    if (v < 4) {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS receipt_images (
        receipt_id TEXT PRIMARY KEY,
        image_key TEXT UNIQUE NOT NULL,
        png_base64 TEXT,
        created_at INTEGER NOT NULL
      )`);
    }
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(SCHEMA_VERSION));
  }

  setting(key) {
    const r = this.sql.exec('SELECT value FROM settings WHERE key = ?', key).toArray()[0];
    if (!r) return DEFAULT_SETTINGS[key];
    try { return JSON.parse(r.value); } catch (e) { return DEFAULT_SETTINGS[key]; }
  }
  setSetting(key, value) { this.sql.exec('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)); }

  row(receiptId) { return this.sql.exec('SELECT r.*, i.image_key, i.png_base64 IS NOT NULL AS has_image FROM receipts r LEFT JOIN receipt_images i ON i.receipt_id = r.receipt_id WHERE r.receipt_id = ?', receiptId).toArray()[0] || null; }
  image({ key }) {
    const r = this.sql.exec('SELECT png_base64 FROM receipt_images WHERE image_key = ?', key).toArray()[0];
    return { png: (r && r.png_base64) || null };
  }
  session(id) { return this.sql.exec('SELECT * FROM sessions WHERE session_id = ?', id).toArray()[0] || null; }
  memberByLine(userId) { return this.sql.exec('SELECT * FROM members WHERE line_user_id = ? AND deleted_at IS NULL', userId).toArray()[0] || null; }
  memberByPhone(phone) { return this.sql.exec('SELECT * FROM members WHERE phone = ? AND deleted_at IS NULL', phone).toArray()[0] || null; }
  // เบอร์ที่กรอกมา: ว่าง = ไม่ใส่ (ok, phone null) · ผิดรูปแบบ = bad_phone · ผูกกับ LINE อื่นแล้ว = phone_taken
  checkPhone(raw, userId) {
    if (raw == null || String(raw).trim() === '') return { status: 'ok', phone: null };
    const p = normalizePhone(raw);
    if (!p) return { status: 'bad_phone' };
    const o = this.memberByPhone(p);
    if (o && o.line_user_id !== userId) return { status: 'phone_taken' };
    return { status: 'ok', phone: p };
  }

  // ---- โควตา push ต่อเดือน ----
  pushUsage(now) {
    const used = Number(this.setting('push:' + monthKey(now)) || 0);
    const cap = Number(this.setting('pushMonthlyCap'));
    return { used, cap: Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_SETTINGS.pushMonthlyCap, month: monthKey(now) };
  }
  reservePush(now) {
    const u = this.pushUsage(now);
    if (u.used >= u.cap) return false;
    this.setSetting('push:' + u.month, u.used + 1);
    return true;
  }
  releasePush(now) {
    const u = this.pushUsage(now);
    if (u.used > 0) this.setSetting('push:' + u.month, u.used - 1);
  }

  // ---- บิลจาก POS Hero ----
  // billNo ซ้ำ (พิมพ์ซ้ำ/outbox ส่งซ้ำ) → คืนใบเดิม ไม่สร้างใหม่ (receiptId ที่ส่งมาใหม่ถูกเมิน)
  // sessionId = ลูกค้ายืนยันที่จอลูกค้าแล้ว → ผูกบิลกับลูกค้า + จองโควตาส่งเข้าแชท (Worker เป็นคนส่ง)
  putReceipt(r, now) {
    const old = this.sql.exec('SELECT receipt_id FROM receipts WHERE branch = ? AND bill_no = ?', r.branch, r.billNo).toArray()[0];
    let receiptId = r.receiptId, existing = false;
    if (old) { receiptId = old.receipt_id; existing = true; }
    else {
      this.sql.exec(`INSERT INTO receipts (receipt_id, branch, bill_no, pos_id, issued_at, bill_date, items_json, subtotal, discount, total, payment, received, change, raw_text, mismatch, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.receiptId, r.branch, r.billNo, r.posId, r.issuedAt, r.billDate, JSON.stringify(r.items), r.subtotal, r.discount, r.total, r.payment, r.received, r.change, r.rawText, r.mismatch ? 1 : 0, now);
    }
    // เก็บรูปก่อนผูก (ข้อความที่ส่งต้องอ้างคีย์รูป) ; บิลเดิมที่รูปถูกลบไปแล้วและยังไม่มีเจ้าของ = ใส่กลับ
    if (r.image) {
      this.sql.exec('INSERT OR IGNORE INTO receipt_images (receipt_id, image_key, png_base64, created_at) VALUES (?, ?, ?, ?)', receiptId, newId(24), r.image, now);
      this.sql.exec('UPDATE receipt_images SET png_base64 = ?, created_at = ? WHERE receipt_id = ? AND png_base64 IS NULL AND receipt_id IN (SELECT receipt_id FROM receipts WHERE claimed_by IS NULL)', r.image, now, receiptId);
    }
    const out = { receiptId, existing, mismatch: !!r.mismatch, member: null };
    if (r.sessionId) out.member = this.bindSession(r.sessionId, receiptId, r.branch, now);
    // รูปเก็บเฉพาะบิลที่มีสมาชิกเป็นเจ้าของ
    if (r.image) this.sql.exec('UPDATE receipt_images SET png_base64 = NULL WHERE receipt_id = ? AND receipt_id IN (SELECT receipt_id FROM receipts WHERE claimed_by IS NULL)', receiptId);
    this.maybePurge(now);
    return out;
  }

  bindSession(sessionId, receiptId, branch, now) {
    const s = this.session(sessionId);
    if (!canBind(s, { branch, now })) return { bound: false, reason: s && s.used_at ? 'used' : 'no_session' };
    const rec = this.row(receiptId);
    if (rec.claimed_by && rec.claimed_by !== s.line_user_id) return { bound: false, reason: 'taken' };
    this.sql.exec('UPDATE sessions SET used_at = ?, receipt_id = ? WHERE session_id = ?', now, receiptId, sessionId);
    if (!rec.claimed_by) this.sql.exec('UPDATE receipts SET claimed_by = ?, claimed_at = ? WHERE receipt_id = ?', s.line_user_id, now, receiptId);
    const view = receiptView(this.row(receiptId));
    if (rec.mismatch || rec.status === 'void') return { bound: true, userId: s.line_user_id, nickname: s.nickname, push: false, reason: 'review' };
    const push = this.reservePush(now);
    return { bound: true, userId: s.line_user_id, nickname: s.nickname, push, reason: push ? null : 'quota', receipt: push ? view : null };
  }

  // ---- session ยืนยันสมาชิกที่จอลูกค้า ----
  createSession({ branch, posId }, now) {
    // ยกเลิก session ที่ยังรออยู่ของเครื่องเดียวกัน (QR บนจอมีได้อันเดียว)
    this.sql.exec("UPDATE sessions SET status = 'cancelled' WHERE branch = ? AND pos_id IS ? AND confirmed_at IS NULL AND status = 'open'", branch, posId || null);
    const id = newId(10);
    const expiresAt = now + SESSION_WAIT_MS;
    this.sql.exec('INSERT INTO sessions (session_id, branch, pos_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', id, branch, posId || null, now, expiresAt);
    this.maybePurge(now);
    return { sessionId: id, expiresAt };
  }

  sessionStatus({ sessionId, branch }, now) {
    const s = this.session(sessionId);
    if (!s || s.branch !== branch) return { status: 'missing' };
    return { status: sessionState(s, now), nickname: s.confirmed_at ? s.nickname : null, expiresAt: s.expires_at };
  }

  cancelSession({ sessionId, branch }) {
    this.sql.exec("UPDATE sessions SET status = 'cancelled' WHERE session_id = ? AND branch = ? AND used_at IS NULL", sessionId, branch);
    return { ok: true };
  }

  // ลูกค้ากดยืนยันในมือถือ: ยังไม่เป็นสมาชิก + ยังไม่ยินยอม → need_consent (หน้า LIFF ถามชื่อเล่น + PDPA)
  confirmSession({ sessionId, userId, lineName, consent, nickname, phone, ip }, now) {
    const keys = [['u:' + userId, RATE_LIMITS.user]];
    if (ip) keys.push(['ip:' + ip, RATE_LIMITS.ip]);
    if (this.limited(keys, now)) return { status: 'limited' };
    const s = this.session(sessionId);
    const d = decideConfirm(s, { userId, now });
    if (d !== 'ok') { if (d === 'expired' || d === 'taken') this.bump(keys, now); return { status: d }; }
    let m = this.memberByLine(userId);
    if (!m) {
      if (!consent) return { status: 'need_consent', suggestedName: cleanNickname(lineName) };
      const ph = this.checkPhone(phone, userId);
      if (ph.status !== 'ok') return { status: ph.status };
      const id = newId(16);
      this.sql.exec('INSERT INTO members (member_id, line_user_id, nickname, consent_at, created_at, phone) VALUES (?, ?, ?, ?, ?, ?)', id, userId, cleanNickname(nickname, lineName), now, now, ph.phone);
      m = this.memberByLine(userId);
    }
    if (!s.confirmed_at) this.sql.exec('UPDATE sessions SET line_user_id = ?, nickname = ?, confirmed_at = ? WHERE session_id = ? AND confirmed_at IS NULL', userId, m.nickname, now, sessionId);
    const after = this.session(sessionId);
    if (after.line_user_id !== userId) return { status: 'taken' };
    return { status: 'ok', nickname: m.nickname, isNewMember: !!consent, hasPhone: !!m.phone };
  }

  // ลูกค้าเปิดหน้า "สมาชิก" ใน LINE (ไม่ต้องมี QR): สมัครครั้งแรก / ดูสถานะ / ใส่-เปลี่ยนเบอร์โทร
  registerMember({ userId, lineName, consent, nickname, phone, ip }, now) {
    const keys = [['u:' + userId, RATE_LIMITS.user]];
    if (ip) keys.push(['ip:' + ip, RATE_LIMITS.ip]);
    if (this.limited(keys, now)) return { status: 'limited' };
    let m = this.memberByLine(userId);
    const ph = this.checkPhone(phone, userId);
    if (ph.status !== 'ok') { this.bump(keys, now); return { status: ph.status }; }
    if (!m) {
      if (!consent) return { status: 'need_consent', suggestedName: cleanNickname(lineName) };
      this.sql.exec('INSERT INTO members (member_id, line_user_id, nickname, consent_at, created_at, phone) VALUES (?, ?, ?, ?, ?, ?)', newId(16), userId, cleanNickname(nickname, lineName), now, now, ph.phone);
      m = this.memberByLine(userId);
    } else if (ph.phone && ph.phone !== m.phone) {
      this.sql.exec('UPDATE members SET phone = ? WHERE member_id = ?', ph.phone, m.member_id);
      m = this.memberByLine(userId);
    }
    return { status: 'ok', nickname: m.nickname, hasPhone: !!m.phone, phoneMasked: maskPhone(m.phone) };
  }

  // แคชเชียร์พิมพ์เบอร์ที่เคาน์เตอร์ → ถ้าเป็นสมาชิก สร้าง session ที่ยืนยันแล้วทันที (เหมือนลูกค้าสแกน QR)
  // ตอบแค่ ok/not_found/bad_phone — nickname ส่งกลับให้แคชเชียร์เช็กว่าพิมพ์เบอร์ถูกคน (จอลูกค้าไม่โชว์ชื่อ)
  sessionByPhone({ branch, posId, phone }, now) {
    const keys = [['ph:' + branch, PHONE_LOOKUP_MISS_MAX]];
    if (this.limited(keys, now)) return { status: 'limited' };
    const p = normalizePhone(phone);
    if (!p) return { status: 'bad_phone' };
    const m = this.memberByPhone(p);
    if (!m || !m.line_user_id) { this.bump(keys, now); return { status: 'not_found' }; }
    // ของเดิมของเครื่องนี้ที่ยังไม่ถูกใช้กับบิล (QR ที่รออยู่ / คนที่ยืนยันไว้ก่อน) ถูกแทนที่
    this.sql.exec("UPDATE sessions SET status = 'cancelled' WHERE branch = ? AND pos_id IS ? AND used_at IS NULL AND status = 'open'", branch, posId || null);
    const id = newId(10);
    this.sql.exec('INSERT INTO sessions (session_id, branch, pos_id, created_at, expires_at, line_user_id, nickname, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, branch, posId || null, now, now + SESSION_WAIT_MS, m.line_user_id, m.nickname, now);
    this.maybePurge(now);
    return { status: 'ok', sessionId: id, nickname: m.nickname };
  }

  // ---- ใบเสร็จของฉัน ----
  myReceipts({ userId, before, limit = 20 }) {
    const lim = Math.min(50, Math.max(1, Number(limit) || 20));
    const b = Number(before) > 0 ? Number(before) : 9e15;
    const rows = this.sql.exec('SELECT r.receipt_id, r.branch, r.bill_no, r.issued_at, r.total, r.mismatch, r.status, i.image_key FROM receipts r LEFT JOIN receipt_images i ON i.receipt_id = r.receipt_id WHERE r.claimed_by = ? AND r.issued_at < ? ORDER BY r.issued_at DESC LIMIT ?', userId, b, lim + 1).toArray();
    const m = this.memberByLine(userId);
    return {
      member: m ? { nickname: m.nickname } : null,
      receipts: rows.slice(0, lim).map((r) => ({ receiptId: r.receipt_id, branch: r.branch, billNo: r.bill_no, issuedAt: r.issued_at, total: r.image_key ? null : r.total, image: !!r.image_key, review: !!r.mismatch || r.status === 'void' })),
      more: rows.length > lim
    };
  }

  // ---- จำกัดการลองรหัสผิด ----
  limited(keys, now) {
    for (const [k, max] of keys) {
      const r = this.sql.exec('SELECT window_start, count FROM rate_limits WHERE key = ?', k).toArray()[0];
      if (r && now - r.window_start < HOUR_MS && r.count >= max) return true;
    }
    return false;
  }

  bump(keys, now) {
    for (const [k] of keys) {
      const r = this.sql.exec('SELECT window_start, count FROM rate_limits WHERE key = ?', k).toArray()[0];
      if (!r || now - r.window_start >= HOUR_MS) this.sql.exec('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = 1', k, now);
      else this.sql.exec('UPDATE rate_limits SET count = count + 1 WHERE key = ?', k);
    }
  }

  // ---- ลูกค้ารับใบเสร็จ (LIFF หรือโหมดแชท) ----
  claim({ receiptId, userId, ip }, now) {
    const keys = [['u:' + userId, RATE_LIMITS.user]];
    if (ip) keys.push(['ip:' + ip, RATE_LIMITS.ip]);
    if (this.limited(keys, now)) return { status: 'limited' };
    const row = this.row(receiptId);
    const d = decideClaim(row, { userId, now, claimWindowDays: Number(this.setting('claimWindowDays')) || 7 });
    if (d.status === 'pending' || d.status === 'taken') this.bump(keys, now); // เดารหัส/บิลคนอื่น นับเป็นครั้งที่พลาด
    if (d.status !== 'claimed') return { status: d.status };
    if (d.isNew) {
      this.sql.exec('UPDATE receipts SET claimed_by = ?, claimed_at = ? WHERE receipt_id = ? AND claimed_by IS NULL', userId, now, receiptId);
      const after = this.row(receiptId);
      if (after.claimed_by !== userId) return { status: 'taken' };
      return { status: 'claimed', isNew: true, receipt: receiptView(after) };
    }
    return { status: 'claimed', isNew: false, receipt: receiptView(row) };
  }

  // ใบเสร็จไม่มีคนรับนานเกิน → ลบรายละเอียด (เก็บยอด/เลขบิลไว้กันบิลซ้ำ), rate limit / session เก่า → ลบ
  maybePurge(now) {
    if (now - this.lastPurge < PURGE_EVERY_MS) return;
    this.lastPurge = now;
    const keep = Number(this.setting('unclaimedKeepDays')) || 30;
    this.sql.exec('UPDATE receipts SET items_json = NULL, raw_text = NULL WHERE claimed_by IS NULL AND issued_at < ? AND items_json IS NOT NULL', now - keep * DAY_MS);
    this.sql.exec('DELETE FROM rate_limits WHERE window_start < ?', now - HOUR_MS);
    this.sql.exec('DELETE FROM sessions WHERE created_at < ?', now - 2 * DAY_MS);
    this.sql.exec('UPDATE receipt_images SET png_base64 = NULL WHERE created_at < ? AND png_base64 IS NOT NULL', now - IMAGE_KEEP_DAYS * DAY_MS);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/rpc') return new Response('not found', { status: 404 });
    const { op, args } = await request.json();
    const now = Date.now();
    let out;
    switch (op) {
      case 'putReceipt': out = this.putReceipt(args, now); break;
      case 'claim': out = this.claim(args, now); break;
      case 'image': out = this.image(args); break;
      case 'createSession': out = this.createSession(args, now); break;
      case 'sessionStatus': out = this.sessionStatus(args, now); break;
      case 'cancelSession': out = this.cancelSession(args, now); break;
      case 'confirmSession': out = this.confirmSession(args, now); break;
      case 'registerMember': out = this.registerMember(args, now); break;
      case 'sessionByPhone': out = this.sessionByPhone(args, now); break;
      case 'myReceipts': out = this.myReceipts(args, now); break;
      case 'releasePush': this.releasePush(now); out = { ok: true }; break;
      case 'pushUsage': out = this.pushUsage(now); break;
      case 'setSetting': if (!(args.key in DEFAULT_SETTINGS)) return new Response(JSON.stringify({ error: 'bad_key' }), { status: 400 }); this.setSetting(args.key, args.value); out = { ok: true }; break;
      case 'stats': out = { receipts: this.sql.exec('SELECT COUNT(*) AS n FROM receipts').one().n, claimed: this.sql.exec('SELECT COUNT(*) AS n FROM receipts WHERE claimed_by IS NOT NULL').one().n, members: this.sql.exec('SELECT COUNT(*) AS n FROM members WHERE deleted_at IS NULL').one().n, push: this.pushUsage(now) }; break;
      default: return new Response(JSON.stringify({ error: 'bad_op' }), { status: 400 });
    }
    return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
  }
}

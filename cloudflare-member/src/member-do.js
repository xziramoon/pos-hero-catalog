// Durable Object `Member` (SQLite) — instance เดียวทั้งร้าน (idFromName("ueng-lak-seng"))
// เรียกจาก Worker เท่านั้น (POST /rpc) — การตรวจ Shop Key / ลายเซ็น / ID token ทำที่ Worker ก่อนส่งมาที่นี่
import { decideClaim, receiptView, DAY_MS, newId, sessionState, decideConfirm, canBind, monthKey, cleanNickname, SESSION_WAIT_MS } from './core.js';

const SCHEMA_VERSION = 2;
const HOUR_MS = 60 * 60 * 1000;
const PURGE_EVERY_MS = HOUR_MS;
const RATE_LIMITS = { user: 20, ip: 60 }; // ครั้งที่รับไม่สำเร็จต่อชั่วโมง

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
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(SCHEMA_VERSION));
  }

  setting(key) {
    const r = this.sql.exec('SELECT value FROM settings WHERE key = ?', key).toArray()[0];
    if (!r) return DEFAULT_SETTINGS[key];
    try { return JSON.parse(r.value); } catch (e) { return DEFAULT_SETTINGS[key]; }
  }
  setSetting(key, value) { this.sql.exec('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)); }

  row(receiptId) { return this.sql.exec('SELECT * FROM receipts WHERE receipt_id = ?', receiptId).toArray()[0] || null; }
  session(id) { return this.sql.exec('SELECT * FROM sessions WHERE session_id = ?', id).toArray()[0] || null; }
  memberByLine(userId) { return this.sql.exec('SELECT * FROM members WHERE line_user_id = ? AND deleted_at IS NULL', userId).toArray()[0] || null; }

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
    const out = { receiptId, existing, mismatch: !!r.mismatch, member: null };
    if (r.sessionId) out.member = this.bindSession(r.sessionId, receiptId, r.branch, now);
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
  confirmSession({ sessionId, userId, lineName, consent, nickname, ip }, now) {
    const keys = [['u:' + userId, RATE_LIMITS.user]];
    if (ip) keys.push(['ip:' + ip, RATE_LIMITS.ip]);
    if (this.limited(keys, now)) return { status: 'limited' };
    const s = this.session(sessionId);
    const d = decideConfirm(s, { userId, now });
    if (d !== 'ok') { if (d === 'expired' || d === 'taken') this.bump(keys, now); return { status: d }; }
    let m = this.memberByLine(userId);
    if (!m) {
      if (!consent) return { status: 'need_consent', suggestedName: cleanNickname(lineName) };
      const id = newId(16);
      this.sql.exec('INSERT INTO members (member_id, line_user_id, nickname, consent_at, created_at) VALUES (?, ?, ?, ?, ?)', id, userId, cleanNickname(nickname, lineName), now, now);
      m = this.memberByLine(userId);
    }
    if (!s.confirmed_at) this.sql.exec('UPDATE sessions SET line_user_id = ?, nickname = ?, confirmed_at = ? WHERE session_id = ? AND confirmed_at IS NULL', userId, m.nickname, now, sessionId);
    const after = this.session(sessionId);
    if (after.line_user_id !== userId) return { status: 'taken' };
    return { status: 'ok', nickname: m.nickname, isNewMember: !!consent };
  }

  // ---- ใบเสร็จของฉัน ----
  myReceipts({ userId, before, limit = 20 }) {
    const lim = Math.min(50, Math.max(1, Number(limit) || 20));
    const b = Number(before) > 0 ? Number(before) : 9e15;
    const rows = this.sql.exec('SELECT receipt_id, branch, bill_no, issued_at, total, mismatch, status FROM receipts WHERE claimed_by = ? AND issued_at < ? ORDER BY issued_at DESC LIMIT ?', userId, b, lim + 1).toArray();
    const m = this.memberByLine(userId);
    return {
      member: m ? { nickname: m.nickname } : null,
      receipts: rows.slice(0, lim).map((r) => ({ receiptId: r.receipt_id, branch: r.branch, billNo: r.bill_no, issuedAt: r.issued_at, total: r.total, review: !!r.mismatch || r.status === 'void' })),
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
      case 'createSession': out = this.createSession(args, now); break;
      case 'sessionStatus': out = this.sessionStatus(args, now); break;
      case 'cancelSession': out = this.cancelSession(args, now); break;
      case 'confirmSession': out = this.confirmSession(args, now); break;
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

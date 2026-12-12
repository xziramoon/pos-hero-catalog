// Durable Object `Member` (SQLite) — instance เดียวทั้งร้าน (idFromName("ueng-lak-seng"))
// เรียกจาก Worker เท่านั้น (POST /rpc) — การตรวจ Shop Key / ลายเซ็น / ID token ทำที่ Worker ก่อนส่งมาที่นี่
import { decideClaim, receiptView, DAY_MS } from './core.js';

const SCHEMA_VERSION = 1;
const HOUR_MS = 60 * 60 * 1000;
const PURGE_EVERY_MS = HOUR_MS;
const RATE_LIMITS = { user: 20, ip: 60 }; // ครั้งที่รับไม่สำเร็จต่อชั่วโมง

const DEFAULT_SETTINGS = {
  claimWindowDays: 7,
  unclaimedKeepDays: 30 // ใบเสร็จไม่มีคนรับเกินนี้ → ลบรายการสินค้า/บรรทัดดิบ เหลือแค่ยอด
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
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(SCHEMA_VERSION));
  }

  setting(key) {
    const r = this.sql.exec('SELECT value FROM settings WHERE key = ?', key).toArray()[0];
    if (!r) return DEFAULT_SETTINGS[key];
    try { return JSON.parse(r.value); } catch (e) { return DEFAULT_SETTINGS[key]; }
  }

  row(receiptId) { return this.sql.exec('SELECT * FROM receipts WHERE receipt_id = ?', receiptId).toArray()[0] || null; }

  // ---- บิลจาก POS Hero ----
  // billNo ซ้ำ (พิมพ์ซ้ำ/outbox ส่งซ้ำ) → คืนใบเดิม ไม่สร้างใหม่ (receiptId ที่ส่งมาใหม่ถูกเมิน)
  putReceipt(r, now) {
    const old = this.sql.exec('SELECT receipt_id FROM receipts WHERE branch = ? AND bill_no = ?', r.branch, r.billNo).toArray()[0];
    if (old) return { receiptId: old.receipt_id, existing: true, sameId: old.receipt_id === r.receiptId };
    this.sql.exec(`INSERT INTO receipts (receipt_id, branch, bill_no, pos_id, issued_at, bill_date, items_json, subtotal, discount, total, payment, received, change, raw_text, mismatch, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.receiptId, r.branch, r.billNo, r.posId, r.issuedAt, r.billDate, JSON.stringify(r.items), r.subtotal, r.discount, r.total, r.payment, r.received, r.change, r.rawText, r.mismatch ? 1 : 0, now);
    this.maybePurge(now);
    return { receiptId: r.receiptId, existing: false, mismatch: r.mismatch };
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
      // UPDATE แบบมีเงื่อนไข กันสองคนกดพร้อมกัน (DO ทำทีละคำขออยู่แล้ว แต่กันไว้อีกชั้น)
      this.sql.exec('UPDATE receipts SET claimed_by = ?, claimed_at = ? WHERE receipt_id = ? AND claimed_by IS NULL', userId, now, receiptId);
      const after = this.row(receiptId);
      if (after.claimed_by !== userId) return { status: 'taken' };
      return { status: 'claimed', isNew: true, receipt: receiptView(after) };
    }
    return { status: 'claimed', isNew: false, receipt: receiptView(row) };
  }

  // ใบเสร็จไม่มีคนรับนานเกิน → ลบรายละเอียด (เก็บยอด/เลขบิลไว้กันบิลซ้ำ), rate limit เก่า → ลบ
  maybePurge(now) {
    if (now - this.lastPurge < PURGE_EVERY_MS) return;
    this.lastPurge = now;
    const keep = Number(this.setting('unclaimedKeepDays')) || 30;
    this.sql.exec('UPDATE receipts SET items_json = NULL, raw_text = NULL WHERE claimed_by IS NULL AND issued_at < ? AND items_json IS NOT NULL', now - keep * DAY_MS);
    this.sql.exec('DELETE FROM rate_limits WHERE window_start < ?', now - HOUR_MS);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/rpc') return new Response('not found', { status: 404 });
    const { op, args } = await request.json();
    const now = Date.now();
    let out;
    if (op === 'putReceipt') out = this.putReceipt(args, now);
    else if (op === 'claim') out = this.claim(args, now);
    else if (op === 'stats') out = { receipts: this.sql.exec('SELECT COUNT(*) AS n FROM receipts').one().n, claimed: this.sql.exec('SELECT COUNT(*) AS n FROM receipts WHERE claimed_by IS NOT NULL').one().n };
    else return new Response(JSON.stringify({ error: 'bad_op' }), { status: 400 });
    return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
  }
}

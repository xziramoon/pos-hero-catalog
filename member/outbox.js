'use strict';
// คิวส่งใบเสร็จขึ้น Worker ตอนเน็ตหลุด (ตามแบบ catalog/catalog-outbox.js) เก็บใน userData/member-outbox.json
// หนึ่งรายการต่อ receiptId (ส่งซ้ำ = แทนที่ของเดิม), พลาด = รอ 2s, 4s, ... สูงสุด 5 นาที, เก็บไม่เกิน maxEntries ใบ
// ไม่พึ่ง Electron
const fs = require('fs');
const path = require('path');

const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 5 * 60 * 1000;
const WRITE_DEBOUNCE_MS = 200;
const MAX_ENTRIES = 2000;          // ประมาณ 1 สัปดาห์ของ 2 สาขา — เกินแล้วทิ้งใบเก่าสุด
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // ตรงกับช่วงเวลาที่ลูกค้าสแกนรับได้ เก่ากว่านี้ส่งไปก็ไม่มีใครรับ

function backoffMs(tries) {
  if (!(tries > 0)) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, tries - 1));
}

function createOutbox(file, opts = {}) {
  const clock = opts.now || Date.now;
  const maxEntries = opts.maxEntries || MAX_ENTRIES;
  const maxAgeMs = opts.maxAgeMs || MAX_AGE_MS;
  const entries = new Map(); // receiptId → { payload, tries, nextAt, addedAt }
  let timer = null, dirty = false, retryTimer = null, retryMs = 1000;

  function load() {
    entries.clear();
    try {
      const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const e of Array.isArray(arr) ? arr : []) {
        if (!e || !e.payload || !e.payload.receiptId) continue;
        entries.set(e.payload.receiptId, { payload: e.payload, tries: Number(e.tries) || 0, nextAt: Number(e.nextAt) || 0, addedAt: Number(e.addedAt) || clock() });
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.warn('[member] outbox unreadable, keeping a copy and starting empty:', e.message);
        try { fs.renameSync(file, file + '.corrupt-' + Date.now()); } catch (_) { /* ignore */ }
      }
    }
    prune();
    return api;
  }

  function scheduleWrite() {
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, WRITE_DEBOUNCE_MS);
    if (timer.unref) timer.unref();
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return true;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(Array.from(entries.values())));
      fs.renameSync(tmp, file);
      dirty = false; retryMs = 1000;
      return true;
    } catch (e) {
      console.warn('[member] outbox write failed:', e.message);
      if (!retryTimer) {
        retryTimer = setTimeout(() => { retryTimer = null; flush(); }, retryMs);
        if (retryTimer.unref) retryTimer.unref();
        retryMs = Math.min(30000, retryMs * 2);
      }
      return false;
    }
  }

  function prune(at = clock()) {
    let changed = false;
    for (const [k, e] of entries) if (at - e.addedAt > maxAgeMs) { entries.delete(k); changed = true; }
    while (entries.size > maxEntries) { entries.delete(entries.keys().next().value); changed = true; }
    if (changed) scheduleWrite();
  }

  function enqueue(payload) {
    if (!payload || !payload.receiptId) throw new Error('payload ต้องมี receiptId');
    payload = JSON.parse(JSON.stringify(payload));
    const cur = entries.get(payload.receiptId);
    if (cur) { cur.payload = payload; cur.tries = 0; cur.nextAt = 0; }
    else entries.set(payload.receiptId, { payload, tries: 0, nextAt: 0, addedAt: clock() });
    prune();
    scheduleWrite();
    return entries.get(payload.receiptId);
  }

  // รายการที่ถึงเวลาส่ง (เก่าสุดก่อน)
  function ready(at = clock(), max = 20) {
    const out = [];
    for (const e of entries.values()) { if (e.nextAt <= at) out.push(e); if (out.length >= max) break; }
    return out;
  }

  // ลบเมื่อส่งสำเร็จ — ถ้ามีการ enqueue ใหม่ระหว่างส่ง (payload เปลี่ยน) ให้เก็บไว้ส่งรอบหน้า
  function done(receiptId, sentPayload) {
    const cur = entries.get(receiptId);
    if (!cur) return false;
    if (sentPayload !== undefined && cur.payload !== sentPayload) return false;
    entries.delete(receiptId);
    scheduleWrite();
    return true;
  }

  function fail(receiptId, at = clock()) {
    const cur = entries.get(receiptId);
    if (!cur) return null;
    cur.tries += 1;
    cur.nextAt = at + backoffMs(cur.tries);
    scheduleWrite();
    return cur;
  }

  function resetBackoff() {
    let n = 0;
    for (const e of entries.values()) if (e.nextAt || e.tries) { e.nextAt = 0; e.tries = 0; n++; }
    if (n) scheduleWrite();
    return n;
  }

  function nextDueAt(at = clock()) {
    let min = Infinity;
    for (const e of entries.values()) if (e.nextAt > at && e.nextAt < min) min = e.nextAt;
    return min === Infinity ? null : min;
  }

  const api = { load, flush, enqueue, ready, done, fail, resetBackoff, nextDueAt, size: () => entries.size, get: (id) => entries.get(id) || null, file };
  return api;
}

module.exports = { createOutbox, backoffMs, BACKOFF_BASE_MS, BACKOFF_MAX_MS, MAX_ENTRIES };

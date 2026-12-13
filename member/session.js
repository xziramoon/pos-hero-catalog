'use strict';
// ยืนยันสมาชิกที่จอลูกค้า — ตัวคุมสถานะ (ไม่พึ่ง Electron; เวลา/ตัวจับเวลา/เครือข่ายส่งเข้ามา เทสต์ได้)
//
//   ตะกร้ามีของ (cartActive) → ขอ session จาก Worker → จอลูกค้าโชว์ QR (state 'qr')
//   ลูกค้าสแกนด้วย LINE + กดยืนยัน → poll เห็น confirmed → จอขึ้น "✓ ส่งเข้า LINE" (ไม่โชว์ชื่อ — คนอื่นในร้านเห็นจอ)
//   หรือแคชเชียร์พิมพ์เบอร์โทรลูกค้า (confirmByPhone) → ยืนยันแล้วทันที ผลเหมือนสแกน QR
//   บิลพิมพ์ → consume() คืน sessionId ให้แนบกับบิล → ผลส่ง (onResult) → "ส่งเข้า LINE แล้ว"
//
// กันบิลผิดคน: ยืนยันแล้วแต่ตะกร้าว่าง (ลูกค้าเลิกซื้อ) เกิน idleCancelMs โดยไม่มีบิล → ยกเลิกเอง
//             แคชเชียร์กดยกเลิกเองได้ (cancel) · QR บนจอหมุนใหม่ก่อนหมดอายุ (รูปถ่าย QR เก่าใช้ไม่ได้)

const POLL_MS = 2500;
const ROTATE_EARLY_MS = 20 * 1000;     // ขอ QR ใหม่ก่อนหมดอายุ 20 วิ
const IDLE_CANCEL_MS = 90 * 1000;      // ยืนยันแล้ว ตะกร้าว่างนานเท่านี้ไม่มีบิล → ยกเลิก
const QR_IDLE_HIDE_MS = 5 * 1000;      // ตะกร้าว่างนานเท่านี้ (ยังไม่มีใครยืนยัน) → ซ่อน QR
const SENT_SHOW_MS = 8 * 1000;
const QUEUED_AFTER_MS = 15 * 1000;     // ส่งไม่ทันใน 15 วิ (เน็ตหลุด) → บอกว่าจะเข้า LINE ทีหลัง
const RETRY_CREATE_MS = 15 * 1000;
const STALE_BILL_MS = 60 * 1000;       // ใบเสร็จภาพที่ไฟล์เก่ากว่านี้ = ของค้าง ไม่เกี่ยวกับลูกค้าคนปัจจุบัน
const BILL_SLACK_MS = 10 * 1000;       // บิลต้องพิมพ์หลังลูกค้ายืนยัน (เผื่อรอบถามสถานะ/นาฬิกาคลาดเล็กน้อย)

function createSessionManager({ client, getConfig, showOverlay, log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let s = { phase: 'off' }; // off | creating | waiting | confirmed | sending
  let cartActive = false;
  let pollT = null, rotateT = null, idleT = null, flashT = null, retryT = null;
  let gen = 0; // กันผลของคำขอเก่ามาทับสถานะใหม่

  const cfgOk = () => { try { const c = getConfig(); return !!(c && c.enabled && c.displayConfirm && c.branch && c.workerUrl && c.shopKey && c.liffId); } catch (e) { return false; } };
  const phoneOk = () => { try { const c = getConfig(); return !!(c && c.enabled && c.displayConfirm && c.branch && c.workerUrl && c.shopKey); } catch (e) { return false; } };
  const show = (m) => { try { showOverlay(m); } catch (e) { /* จอพังไม่กระทบ */ } };
  const urlFor = (id) => `https://liff.line.me/${getConfig().liffId}/j?s=${encodeURIComponent(id)}`;
  function clearAll() { for (const t of [pollT, rotateT, idleT, retryT]) if (t) clearTimer(t); pollT = rotateT = idleT = retryT = null; }

  function reset(hide = true) { clearAll(); gen++; s = { phase: 'off' }; if (hide) show({ state: 'none' }); }

  async function create() {
    if (!cfgOk() || !cartActive) return;
    const my = ++gen;
    s = { phase: 'creating' };
    const r = await client.createSession({ posId: getConfig().posId || null });
    if (my !== gen) return;
    if (r.kind !== 'ok' || !r.data || !r.data.sessionId) {
      log('session create failed: ' + (r.error || r.status));
      s = { phase: 'off' }; show({ state: 'none' });
      retryT = setTimer(() => { retryT = null; if (s.phase === 'off' && cartActive) create().catch(() => {}); }, RETRY_CREATE_MS);
      return;
    }
    s = { phase: 'waiting', id: r.data.sessionId, expiresAt: r.data.expiresAt };
    show({ state: 'qr', url: urlFor(s.id) });
    schedulePoll();
    const wait = Math.max(10000, (s.expiresAt || now() + 180000) - now() - ROTATE_EARLY_MS);
    rotateT = setTimer(() => { rotateT = null; if (s.phase === 'waiting') { const old = s.id; reset(false); client.cancelSession(old).catch(() => {}); create().catch(() => {}); } }, wait);
  }

  function schedulePoll() {
    if (pollT) clearTimer(pollT);
    pollT = setTimer(() => { pollT = null; poll().catch(() => {}); }, POLL_MS);
  }

  async function poll() {
    if (s.phase !== 'waiting') return;
    const my = gen, id = s.id;
    const r = await client.sessionStatus(id);
    if (my !== gen || s.phase !== 'waiting' || s.id !== id) return;
    const st = r.kind === 'ok' && r.data ? r.data.status : null;
    if (st === 'confirmed') {
      if (rotateT) { clearTimer(rotateT); rotateT = null; }
      s = { phase: 'confirmed', id, nickname: r.data.nickname || 'ลูกค้า', at: now() };
      log(`session ${id} confirmed by ${s.nickname}`);
      show({ state: 'confirmed' });
      if (!cartActive) armIdleCancel();
      return;
    }
    if (st === 'expired' || st === 'cancelled' || st === 'missing' || st === 'used') { reset(false); create().catch(() => {}); return; }
    schedulePoll(); // waiting หรือเน็ตสะดุด → ถามต่อ
  }

  function armIdleCancel() {
    if (idleT) clearTimer(idleT);
    idleT = setTimer(() => {
      idleT = null;
      if (s.phase === 'confirmed' && !cartActive) { log(`session ${s.id} cancelled: cart idle without a bill`); const id = s.id; reset(); client.cancelSession(id).catch(() => {}); }
    }, IDLE_CANCEL_MS);
  }

  return {
    // จาก custdisplay: true = มีรายการ/กำลังจ่าย (ลูกค้าอยู่หน้าเคาน์เตอร์)
    setCartActive(active) {
      active = !!active;
      if (active === cartActive) return;
      cartActive = active;
      if (active) {
        if (idleT) { clearTimer(idleT); idleT = null; }
        if (s.phase === 'off') create().catch(() => {});
      } else if (s.phase === 'waiting' || s.phase === 'creating') {
        // ตะกร้าว่าง: รอสั้น ๆ (หน้าจ่ายเงิน→ขอบคุณ→ว่าง) แล้วซ่อน QR + ยกเลิก
        if (idleT) clearTimer(idleT);
        idleT = setTimer(() => { idleT = null; if (!cartActive && (s.phase === 'waiting' || s.phase === 'creating')) { const id = s.id; reset(); if (id) client.cancelSession(id).catch(() => {}); } }, QR_IDLE_HIDE_MS);
      } else if (s.phase === 'confirmed') armIdleCancel();
    },
    // บิลพิมพ์ → sessionId ของลูกค้าที่ยืนยันแล้ว (ใช้ครั้งเดียว) หรือ null
    // billAt = เวลาที่ไฟล์บิลถูกเขียน (ถ้ารู้): บิลค้างเก่า/บิลที่พิมพ์ก่อนยืนยัน ไม่แตะสถานะเลย
    consume({ billAt } = {}) {
      if (billAt !== undefined && (billAt < now() - STALE_BILL_MS || (s.phase === 'confirmed' && billAt < s.at - BILL_SLACK_MS))) return null;
      if (s.phase === 'waiting') { // บิลออกแต่ไม่มีใครยืนยัน → QR นี้เป็นของลูกค้าคนนี้ หมุนใหม่ให้คนต่อไป
        const old = s.id; reset(false); client.cancelSession(old).catch(() => {}); show({ state: 'none' });
        if (cartActive) create().catch(() => {});
        return null;
      }
      if (s.phase !== 'confirmed') return null;
      const { id, nickname } = s;
      clearAll(); gen++;
      s = { phase: 'sending', id, nickname };
      show({ state: 'sending' });
      flashT = setTimer(() => { flashT = null; if (s.phase === 'sending' && s.id === id) { show({ state: 'queued', hideAfterMs: SENT_SHOW_MS }); s = { phase: 'off' }; if (cartActive) create().catch(() => {}); } }, QUEUED_AFTER_MS);
      return { sessionId: id, nickname };
    },
    // ผลจาก Worker หลังส่งบิลที่แนบ sessionId (member = response.member)
    onResult(sessionId, member) {
      if (s.phase !== 'sending' || s.id !== sessionId) return; // แสดงไป "queued" แล้ว หรือเป็นของเก่า
      if (flashT) { clearTimer(flashT); flashT = null; }
      const nickname = (member && member.nickname) || s.nickname;
      let state = 'sent';
      if (!member || !member.bound) state = 'queued';
      else if (member.reason === 'review') state = 'review';
      // เกินโควตา/ยังไม่เป็นเพื่อน: ยังบอกลูกค้าว่าเรียบร้อย (ใบเสร็จอยู่ใน "ใบเสร็จของฉัน")
      show({ state, hideAfterMs: SENT_SHOW_MS });
      s = { phase: 'off' };
      if (cartActive) setTimer(() => { if (s.phase === 'off' && cartActive) create().catch(() => {}); }, SENT_SHOW_MS);
    },
    // แคชเชียร์พิมพ์เบอร์ลูกค้า → { ok:true, nickname } (ให้แคชเชียร์เช็กว่าถูกคน) | { ok:false, reason: not_found|bad_phone|limited|auth|offline|not_ready }
    // QR ที่รออยู่/คนที่ยืนยันไว้ก่อนหน้าที่ยังไม่ใช้กับบิล ถูกแทนที่ (Worker ยกเลิกฝั่งมันให้แล้ว) · ไม่ log เบอร์
    async confirmByPhone(phone) {
      if (!phoneOk()) return { ok: false, reason: 'not_ready' };
      const r = await client.sessionByPhone({ posId: getConfig().posId || null, phone });
      const d = r.data || {};
      if (r.kind === 'ok' && d.status === 'ok' && d.sessionId) {
        clearAll(); gen++;
        s = { phase: 'confirmed', id: d.sessionId, nickname: d.nickname || 'ลูกค้า', at: now(), via: 'phone' };
        log(`session ${s.id} confirmed by phone (${s.nickname})`);
        show({ state: 'confirmed' });
        if (!cartActive) armIdleCancel();
        return { ok: true, nickname: s.nickname };
      }
      if (r.kind === 'ok') return { ok: false, reason: d.status || 'error' };
      return { ok: false, reason: r.kind === 'auth' ? 'auth' : 'offline', error: r.error };
    },
    cancel() { const id = s.id; const had = s.phase !== 'off'; reset(); if (id) client.cancelSession(id).catch(() => {}); return had; },
    configChanged() { if (!cfgOk()) { if (s.phase !== 'off') this.cancel(); } else if (cartActive && s.phase === 'off') create().catch(() => {}); },
    state() { return { phase: s.phase, nickname: s.nickname || null, sessionId: s.id || null }; },
    shutdown() { if (flashT) clearTimer(flashT); const id = s.id; reset(); if (id) client.cancelSession(id).catch(() => {}); }
  };
}

module.exports = { createSessionManager, POLL_MS, IDLE_CANCEL_MS, QR_IDLE_HIDE_MS, QUEUED_AFTER_MS, SENT_SHOW_MS };

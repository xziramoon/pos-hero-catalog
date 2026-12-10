'use strict';
// ยืนยันสมาชิกที่จอลูกค้า: ตัวคุมสถานะ (member/session.js) — นาฬิกาปลอม + Worker ปลอม
const assert = require('assert');
const S = require('../member/session');

// ---- นาฬิกา/ตัวจับเวลาปลอม ----
function clock() {
  let t = 1000000, seq = 0; const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].fn(); await flush();
      }
      t = end; await flush();
    }
  };
}
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

function setup({ cfg = {}, createOk = true } = {}) {
  const c = clock();
  const overlays = [], calls = [];
  let seq = 0, status = {};
  const client = {
    createOk,
    async createSession() { calls.push('create'); if (!client.createOk) return { kind: 'retry', error: 'offline' }; const id = 'SESS' + String(++seq).padStart(6, 'A').replace(/[^A-Z2-9]/g, 'A'); status[id] = { status: 'waiting' }; return { kind: 'ok', data: { sessionId: id, expiresAt: c.now() + 180000 } }; },
    async sessionStatus(id) { calls.push('status:' + id); return { kind: 'ok', data: status[id] || { status: 'missing' } }; },
    async cancelSession(id) { calls.push('cancel:' + id); return { kind: 'ok', data: { ok: true } }; }
  };
  const config = { enabled: true, displayConfirm: true, branch: 'W', workerUrl: 'https://w', shopKey: 'k', liffId: 'LIFF-1', ...cfg };
  const m = S.createSessionManager({ client, getConfig: () => config, showOverlay: (o) => overlays.push(o), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { c, m, overlays, calls, client, status, config, last: () => overlays[overlays.length - 1] };
}

let n = 0;
const run = async (name, fn) => { await fn(); n++; console.log('PASS ' + name); };

(async () => {
  await run('ตั้งค่าไม่ครบ / ปิดยืนยันที่จอ → ไม่ทำอะไร', async () => {
    for (const cfg of [{ displayConfirm: false }, { liffId: '' }, { enabled: false }]) {
      const x = setup({ cfg }); x.m.setCartActive(true); await flush();
      assert.deepStrictEqual(x.calls, []); assert.strictEqual(x.overlays.length, 0);
    }
  });

  await run('ลูกค้ามา → QR → ยืนยัน → บิล → ส่งเข้า LINE แล้ว', async () => {
    const x = setup();
    x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId;
    assert.strictEqual(x.last().state, 'qr'); assert.strictEqual(x.last().url, 'https://liff.line.me/LIFF-1/j?s=' + id);
    await x.c.advance(S.POLL_MS); assert.ok(x.calls.includes('status:' + id)); assert.strictEqual(x.m.state().phase, 'waiting');
    x.status[id] = { status: 'confirmed', nickname: 'พี่เอ' };
    await x.c.advance(S.POLL_MS);
    assert.deepStrictEqual(x.last(), { state: 'confirmed', nickname: 'พี่เอ' });
    const pollsAfter = x.calls.length; await x.c.advance(S.POLL_MS * 3);
    assert.strictEqual(x.calls.length, pollsAfter, 'ยืนยันแล้วเลิก poll');
    const got = x.m.consume();
    assert.deepStrictEqual(got, { sessionId: id, nickname: 'พี่เอ' });
    assert.strictEqual(x.last().state, 'sending');
    assert.strictEqual(x.m.consume(), null, 'ใช้ครั้งเดียว');
    x.m.onResult(id, { bound: true, pushed: true, nickname: 'พี่เอ' });
    assert.strictEqual(x.last().state, 'sent'); assert.strictEqual(x.last().hideAfterMs, S.SENT_SHOW_MS);
    assert.strictEqual(x.m.state().phase, 'off');
  });

  await run('เกินโควตา/ไม่เป็นเพื่อน → ยังขึ้น "ส่งแล้ว" (อยู่ในใบเสร็จของฉัน); ยอดไม่ตรง → review; ไม่ผูก → queued', async () => {
    for (const [member, want] of [[{ bound: true, pushed: false, reason: 'quota' }, 'sent'], [{ bound: true, reason: 'review' }, 'review'], [{ bound: false, reason: 'no_session' }, 'queued'], [null, 'queued']]) {
      const x = setup(); x.m.setCartActive(true); await flush();
      const id = x.m.state().sessionId; x.status[id] = { status: 'confirmed', nickname: 'บี' }; await x.c.advance(S.POLL_MS);
      x.m.consume(); x.m.onResult(id, member);
      assert.strictEqual(x.last().state, want, JSON.stringify(member));
    }
  });

  await run('เน็ตหลุดตอนส่งบิล → 15 วิ บอก "จะเข้า LINE เมื่อเน็ตกลับมา", ผลมาทีหลังไม่ทับ', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId; x.status[id] = { status: 'confirmed', nickname: 'ซี' }; await x.c.advance(S.POLL_MS);
    x.m.consume(); await x.c.advance(S.QUEUED_AFTER_MS);
    assert.strictEqual(x.overlays.filter((o) => o.state === 'queued').length, 1);
    const before = x.overlays.length; x.m.onResult(id, { bound: true, pushed: true });
    assert.ok(!x.overlays.slice(before).some((o) => o.state === 'sent'), 'ไม่ขึ้นซ้ำ');
  });

  await run('ตะกร้าว่าง (ยังไม่มีใครยืนยัน) → ซ่อน QR + ยกเลิก session', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId;
    x.m.setCartActive(false); await x.c.advance(S.QR_IDLE_HIDE_MS - 1);
    assert.strictEqual(x.last().state, 'qr', 'ยังไม่ซ่อนทันที (หน้าจ่าย→ขอบคุณ→ว่าง)');
    await x.c.advance(1);
    assert.strictEqual(x.last().state, 'none'); assert.ok(x.calls.includes('cancel:' + id));
  });

  await run('ตะกร้าว่างแป๊บเดียวแล้วมีรายการต่อ → QR เดิม', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId;
    x.m.setCartActive(false); await x.c.advance(2000); x.m.setCartActive(true); await x.c.advance(S.QR_IDLE_HIDE_MS);
    assert.strictEqual(x.m.state().sessionId, id); assert.ok(!x.calls.includes('cancel:' + id));
  });

  await run('ยืนยันแล้วแต่เลิกซื้อ (ตะกร้าว่างเกิน 90 วิ ไม่มีบิล) → ยกเลิก กันบิลคนถัดไปเข้า LINE ผิดคน', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId; x.status[id] = { status: 'confirmed', nickname: 'ดี' }; await x.c.advance(S.POLL_MS);
    x.m.setCartActive(false); await x.c.advance(S.IDLE_CANCEL_MS - 1);
    assert.strictEqual(x.m.state().phase, 'confirmed', 'บิลมาช้าได้ (หน้าขอบคุณ→ว่าง ก่อนบิลพิมพ์)');
    await x.c.advance(1);
    assert.strictEqual(x.m.state().phase, 'off'); assert.strictEqual(x.last().state, 'none'); assert.ok(x.calls.includes('cancel:' + id));
    assert.strictEqual(x.m.consume(), null);
  });

  await run('บิลออกแต่ไม่มีใครยืนยัน → หมุน QR ใหม่ให้ลูกค้าคนต่อไป', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId;
    assert.strictEqual(x.m.consume(), null); await flush();
    assert.ok(x.calls.includes('cancel:' + id)); assert.notStrictEqual(x.m.state().sessionId, id); assert.strictEqual(x.last().state, 'qr');
  });

  await run('QR หมุนใหม่ก่อนหมดอายุ (รูปถ่าย QR เก่าใช้ไม่ได้)', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId;
    await x.c.advance(180000 - 20000);
    assert.ok(x.calls.includes('cancel:' + id)); assert.notStrictEqual(x.m.state().sessionId, id); assert.strictEqual(x.m.state().phase, 'waiting');
  });

  await run('Worker ตอบว่าหมดอายุ/ถูกยกเลิก → ขอใหม่', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId; x.status[id] = { status: 'expired' };
    await x.c.advance(S.POLL_MS);
    assert.notStrictEqual(x.m.state().sessionId, id); assert.strictEqual(x.m.state().phase, 'waiting');
  });

  await run('ขอ session ไม่ได้ (เน็ตหลุด) → ไม่โชว์ QR, ลองใหม่ทีหลัง', async () => {
    const x = setup({ createOk: false }); x.m.setCartActive(true); await flush();
    assert.strictEqual(x.m.state().phase, 'off'); assert.ok(!x.overlays.some((o) => o.state === 'qr'));
    x.client.createOk = true; await x.c.advance(15000);
    assert.strictEqual(x.m.state().phase, 'waiting'); assert.strictEqual(x.last().state, 'qr');
  });

  await run('แคชเชียร์ยกเลิก / ปิดระบบระหว่างทาง', async () => {
    const x = setup(); x.m.setCartActive(true); await flush();
    const id = x.m.state().sessionId; x.status[id] = { status: 'confirmed', nickname: 'อี' }; await x.c.advance(S.POLL_MS);
    assert.strictEqual(x.m.cancel(), true); await flush();
    assert.strictEqual(x.m.state().phase, 'off'); assert.ok(x.calls.includes('cancel:' + id)); assert.strictEqual(x.last().state, 'none');
    x.m.setCartActive(false); x.m.setCartActive(true); await flush();
    assert.strictEqual(x.m.state().phase, 'waiting');
    x.config.enabled = false; x.m.configChanged(); await flush();
    assert.strictEqual(x.m.state().phase, 'off'); assert.strictEqual(x.last().state, 'none');
  });

  await run('ตะกร้าว่างระหว่างรอขอ session → คำตอบที่มาทีหลังไม่โชว์ QR', async () => {
    const x = setup();
    let release; x.client.createSession = () => new Promise((r) => { release = () => r({ kind: 'ok', data: { sessionId: 'LATEAAAAAA', expiresAt: x.c.now() + 180000 } }); });
    x.m.setCartActive(true); await flush();
    x.m.setCartActive(false); await x.c.advance(S.QR_IDLE_HIDE_MS);
    release(); await flush();
    assert.ok(!x.overlays.some((o) => o.state === 'qr'), JSON.stringify(x.overlays));
  });

  console.log(`\n${n} member session tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';
// เฝ้าโฟลเดอร์ที่ "ตัวช่วยสิทธิ์ผู้ดูแล" (spool-relay.ps1) คัดลอกไฟล์ spool ของบิลมาไว้ แล้วอ่านเป็นบิล — ไม่พึ่ง Electron
// ตัวช่วยเขียนทับสำเนาซ้ำจนกว่า Windows จะลบไฟล์ต้นฉบับ → รอให้ไฟล์ "นิ่ง" (ไม่เปลี่ยน settleMs) ค่อยอ่านเป็นบิลสมบูรณ์
const fs = require('fs');
const path = require('path');

// "14-09-2566 18:59" (พ.ศ./ค.ศ. ก็ได้) → มิลลิวินาที (เวลาท้องถิ่น) หรือ null
function parseBillDate(s) {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  let y = Number(m[3]); if (y > 2400) y -= 543;
  const d = new Date(y, Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]));
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}

// maxBillAgeMs > 0: บิลที่ "วันที่บนบิล" เก่ากว่านี้ (หรือล้ำอนาคตเกิน 2 ชม.) ไม่เข้าคิว — กันบิลเก่าที่ค้างใน spool
// (หรือแคชเชียร์พิมพ์ซ้ำบิลเก่า) ไปแย่งผูกลูกค้า/ส่งเข้า LINE ; 0 = ปิด
function createBillSource({ dir, readBill, now = Date.now, settleMs = 1200, ttlMs = 15 * 60 * 1000, keepFilesMs = 30 * 60 * 1000, maxBillAgeMs = 0, readImage = null, onImage = null, heartbeatFile = null }) {
  // dir เป็นฟังก์ชันได้: ติดตั้ง/ถอดตัวส่งต่อขณะโปรแกรมเปิดอยู่ โฟลเดอร์บิลเปลี่ยนตาม
  const dirNow = typeof dir === 'function' ? dir : () => dir;
  const beatNow = () => (heartbeatFile && heartbeatFile()) || path.join(dirNow(), 'heartbeat.txt');
  const state = new Map(); // ชื่อไฟล์ → { sig, changedAt, bill, queued }
  let queue = [];          // [{ bill, at }]  ยังไม่ถูกใช้
  let reprints = [];       // [{ bill, at }]  บิลพิมพ์ซ้ำ (เลขเดิม) — take() ไม่คืนให้ (กันคูปองซ้ำ) แต่ระบบสมาชิกขอดูได้ด้วย takeReprints()
  const seenBillNos = [];  // กันบิลเดียวกันถูกใช้ซ้ำ (พิมพ์ซ้ำ)
  let last = null;         // บิลล่าสุดที่อ่านได้ (ให้หน้าตั้งค่าแสดง)
  let stale = 0;           // จำนวนบิลเก่าที่ข้าม (ดูในหน้าตั้งค่า/log)
  const seenImages = [];   // hash ของใบเสร็จภาพที่ส่งให้ onImage ไปแล้ว (POS พิมพ์บิลเดียวกันสองงาน = ครั้งเดียว)

  function poll() {
    let names;
    const from = dirNow();
    try { names = fs.readdirSync(from).filter((n) => /\.SPL$/i.test(n)); } catch (e) { return; }
    const t = now();
    for (const n of names) {
      const full = path.join(from, n);
      let st; try { st = fs.statSync(full); } catch (e) { continue; }
      const sig = st.size + ':' + st.mtimeMs;
      let s = state.get(n);
      if (!s) { s = { sig: '', changedAt: t, bill: null, queued: false }; state.set(n, s); }
      if (s.sig !== sig) {
        s.sig = sig; s.changedAt = t; s.queued = false;
        s.bill = null; s.image = null;
        if (st.size > 200) {
          let buf = null; try { buf = fs.readFileSync(full); } catch (e) { buf = null; }
          if (buf) { try { s.bill = readBill(buf); } catch (e) { s.bill = null; } }
          // อ่านเป็นตัวหนังสือไม่ได้ = อาจเป็นใบเสร็จภาพ — แยกช่องทาง ไม่เข้าคิวบิล (คูปอง/เซียมซีไม่เห็น)
          if (buf && !s.bill && readImage) { try { s.image = readImage(buf); } catch (e) { s.image = null; } }
        }
      }
      if (!s.queued && s.bill && t - s.changedAt >= settleMs) {
        s.queued = true;
        let tooOld = false;
        if (maxBillAgeMs > 0) { const bt = parseBillDate(s.bill.date); tooOld = bt !== null && (t - bt > maxBillAgeMs || bt - t > 2 * 3600 * 1000); if (tooOld) stale++; }
        if (tooOld) { /* บิลเก่า: ข้าม */ } else if (!(s.bill.billNo && seenBillNos.includes(s.bill.billNo))) {
          queue.push({ bill: s.bill, at: t });
          last = { ...s.bill, at: t };
        } else reprints.push({ bill: s.bill, at: t });
      }
      if (!s.queued && s.image && t - s.changedAt >= settleMs) {
        s.queued = true;
        if (!seenImages.includes(s.image.hash)) {
          seenImages.push(s.image.hash); if (seenImages.length > 200) seenImages.shift();
          try { if (onImage) onImage({ ...s.image, capturedAt: st.mtimeMs }); } catch (e) { /* ผู้รับพัง = ข้าม */ }
        }
      }
      if (st.mtimeMs && t - st.mtimeMs > keepFilesMs) { try { fs.unlinkSync(full); state.delete(n); } catch (e) { /* ignore */ } }
    }
    for (const n of [...state.keys()]) if (!names.includes(n)) state.delete(n);
    queue = queue.filter((q) => t - q.at <= ttlMs);
    reprints = reprints.filter((q) => t - q.at <= ttlMs).slice(-20);
  }

  return {
    poll,
    // ไฟล์ที่ยังเปลี่ยนอยู่/ยังไม่นิ่ง (กำลังพิมพ์) — ให้ผู้เรียกรอสั้น ๆ ก่อนออกคูปอง
    unsettled() { const t = now(); let c = 0; for (const s of state.values()) if (s.bill && !s.queued && t - s.changedAt < settleMs + 500) c++; return c; },
    // เอาบิลที่ยังไม่ถูกใช้ออกมาไม่เกิน max ใบ (เก่าสุดก่อน) และจำเลขที่บิลไว้กันซ้ำ
    take(max = 5) {
      const out = queue.splice(0, max).map((q) => q.bill);
      for (const b of out) if (b.billNo) { seenBillNos.push(b.billNo); if (seenBillNos.length > 200) seenBillNos.shift(); }
      return out;
    },
    pending() { return queue.length; },
    staleSkipped() { return stale; },
    // บิลพิมพ์ซ้ำที่ยังไม่มีใครขอ (เก่าสุดก่อน) — ใช้ครั้งเดียว
    takeReprints(max = 3) { return reprints.splice(0, max).map((q) => q.bill); },
    last() { return last; },
    heartbeatAgeMs() { try { return Math.max(0, now() - fs.statSync(beatNow()).mtimeMs); } catch (e) { return Infinity; } }
  };
}

module.exports = { createBillSource, parseBillDate };

'use strict';
// QR โอนเงินท้ายใบเสร็จ (กรณีไปส่งสินค้าแล้วลูกค้าขอโอน)
// แคชเชียร์กดเตรียมที่หน้าต่าง "QR ล็อกยอด" → บิลถัดไปที่ POS พิมพ์จะมี QR ยอดนั้นต่อท้าย (ก่อนตัดกระดาษ)
// ใช้ครั้งเดียว และหมดอายุเองถ้าไม่มีบิลมา (กัน QR ค้างไปโผล่ในบิลลูกค้าคนอื่น)
const DEFAULT_TTL_MS = 10 * 60 * 1000;

function createReceiptQr(now = Date.now) {
  let armed = null;
  return {
    arm({ payload, amount, ttlMs = DEFAULT_TTL_MS }) {
      if (!payload || !amount) throw new Error('ไม่มีข้อมูล QR');
      armed = { payload: String(payload), amount: String(amount), expiresAt: now() + ttlMs };
      return { amount: armed.amount, expiresAt: armed.expiresAt };
    },
    // ดูโดยไม่ล้าง — ล้างด้วย clear() หลังส่งเครื่องพิมพ์สำเร็จเท่านั้น (พิมพ์พลาดต้องไม่ทำให้ QR หาย)
    peek() {
      if (armed && now() > armed.expiresAt) armed = null;
      return armed ? { payload: armed.payload, amount: armed.amount, expiresAt: armed.expiresAt } : null;
    },
    clear() { armed = null; }
  };
}

module.exports = { createReceiptQr, shared: createReceiptQr(), DEFAULT_TTL_MS };

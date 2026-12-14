'use strict';
// ระบบสมาชิก LINE: ตรรกะล้วน (receipt-core, config) + คิวออฟไลน์ (outbox)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../member/receipt-core');
const K = require('../member/config');
const { createOutbox, backoffMs } = require('../member/outbox');

let n = 0;
function t(name, fn) { fn(); n++; console.log('ok -', name); }

// ---------- token / receiptId ----------
t('makeToken ใช้ ALPHABET กันอ่านผิด ยาว 6', () => {
  for (let i = 0; i < 200; i++) { const s = C.makeToken(); assert.strictEqual(s.length, 6); assert.ok(/^[A-HJ-NP-Z2-9]+$/.test(s), s); }
  assert.strictEqual(C.makeToken(6, () => 0), 'AAAAAA');
});
t('makeReceiptId / parseReceiptId ไป-กลับ', () => {
  const id = C.makeReceiptId('W', 'WR251210-15', 'ABC234');
  assert.strictEqual(id, 'W-WR251210-15-ABC234');
  assert.deepStrictEqual(C.parseReceiptId(id), { branch: 'W', billNo: 'WR251210-15', token: 'ABC234' });
  assert.deepStrictEqual(C.parseReceiptId(' w-wr251210-15-abc234 '), { branch: 'W', billNo: 'WR251210-15', token: 'ABC234' });
});
t('receiptId ผิดรูปแบบ → throw / null', () => {
  assert.throws(() => C.makeReceiptId('X', 'WR1-1', 'ABC234'));
  assert.throws(() => C.makeReceiptId('W', 'ab c', 'ABC234'));
  assert.throws(() => C.makeReceiptId('W', 'WR251210-15', 'ABC10O')); // 0/O/1 ไม่อยู่ใน ALPHABET
  for (const bad of ['', null, 'W-ABC234', 'X-WR1-15-ABC234', 'W-WR1-15-ABC23', 'W-WR1 15-ABC234', 'W-<x>-ABC234']) assert.strictEqual(C.parseReceiptId(bad), null, String(bad));
});

// ---------- ตรวจยอด ----------
const bill = (o = {}) => ({ items: [{ name: 'ก', unit: 100, qty: 2, total: 200 }, { name: 'ข', unit: 50.5, qty: 1, total: 50.5 }], total: 250.5, payment: 'cash', billNo: 'WR251210-15', date: '10-12-2569 10:30', ...o });
t('checkTotals: ตรง / มีส่วนลด / คลาด ±0.01', () => {
  assert.strictEqual(C.checkTotals(bill()).mismatch, false);
  assert.strictEqual(C.checkTotals(bill({ discount: 20.5, total: 230 })).mismatch, false);
  assert.strictEqual(C.checkTotals(bill({ discount: -20.5, total: 230 })).mismatch, false); // บางบิลพิมพ์ส่วนลดติดลบ
  assert.strictEqual(C.checkTotals(bill({ total: 250.51 })).mismatch, false);
  const r = C.checkTotals(bill({ total: 260 }));
  assert.strictEqual(r.mismatch, true); assert.strictEqual(r.reason, 'sum_differs'); assert.strictEqual(r.sum, 250.5);
});
t('checkTotals: ข้อมูลไม่พอ = mismatch', () => {
  assert.strictEqual(C.checkTotals(bill({ items: [] })).mismatch, true);
  assert.strictEqual(C.checkTotals(bill({ total: null })).mismatch, true);
  assert.strictEqual(C.checkTotals(bill({ items: [{ name: 'x', total: NaN }] })).mismatch, true);
  assert.strictEqual(C.checkTotals(null).mismatch, true);
});
t('cleanThaiName: ล้างตัวขยะ/สระอำแตก/เว้นวรรคก่อนวรรณยุกต์ แต่ไม่เดาวรรณยุกต์ที่หาย', () => {
  assert.strictEqual(C.cleanThaiName('เกสร นํ\ufffdามันปาล์มถุง 1ลิตร'), 'เกสร นำมันปาล์มถุง 1ลิตร');
  assert.ok(!C.cleanThaiName('ผึ\ufffdง').includes('\ufffd'));
  assert.strictEqual(C.cleanThaiName('โอเลย ์ไวท'), 'โอเลย์ไวท');
  assert.strictEqual(C.cleanThaiName('  ซอส   ภูเขาทอง  '), 'ซอส ภูเขาทอง');
  assert.strictEqual(C.cleanThaiName(null), '');
  assert.strictEqual(C.cleanThaiName('A\u0000B'), 'AB');
});
t('billToPayload: ชื่อสินค้าถูกล้าง และใช้ชื่อจากแคตตาล็อกเมื่อมี resolveName', () => {
  const b = bill({ items: [{ name: 'สบู่ นํ\ufffdาผึ\ufffdง', unit: 10, qty: 1, total: 10 }], total: 10 });
  const o = { receiptId: 'W-WR251210-15-ABC234', branch: 'W', issuedAt: 1 };
  assert.strictEqual(C.billToPayload(b, o).items[0].name, 'สบู่ นำผึง');
  assert.strictEqual(C.billToPayload(b, { ...o, resolveName: () => 'สบู่น้ำผึ้ง' }).items[0].name, 'สบู่น้ำผึ้ง');
  assert.strictEqual(C.billToPayload(b, { ...o, resolveName: () => null }).items[0].name, 'สบู่ นำผึง');
  assert.strictEqual(C.billToPayload(b, { ...o, resolveName: () => { throw new Error('x'); } }).items[0].name, 'สบู่ นำผึง');
});
t('billToPayload', () => {
  const p = C.billToPayload(bill({ payment: 'weird', rawLines: ['a', 'b'] }), { receiptId: 'W-WR251210-15-ABC234', branch: 'W', issuedAt: 1000 });
  assert.strictEqual(p.payment, 'other');
  assert.strictEqual(p.subtotal, 250.5); assert.strictEqual(p.discount, 0); assert.strictEqual(p.mismatch, false);
  assert.deepStrictEqual(p.rawLines, ['a', 'b']); assert.strictEqual(p.received, null);
  assert.strictEqual(p.items.length, 2); assert.strictEqual(p.billNo, 'WR251210-15');
});

// ---------- แต้ม ----------
t('calcPoints: 25 บาท/แต้ม ปัดลง', () => {
  assert.strictEqual(C.calcPoints({ total: 249.99 }), 9);
  assert.strictEqual(C.calcPoints({ total: 250 }), 10);
  assert.strictEqual(C.calcPoints({ total: 24 }), 0);
  assert.strictEqual(C.calcPoints({ total: 1000 }, { bahtPerPoint: 10 }), 100);
  assert.strictEqual(C.calcPoints({ total: 1000 }, { bahtPerPoint: 0 }), 40); // ค่าเสีย → ค่าเริ่มต้น
});
t('calcPoints: mismatch / void / ยกเว้นวิธีจ่าย / ขั้นต่ำ = 0', () => {
  assert.strictEqual(C.calcPoints({ total: 500, mismatch: true }), 0);
  assert.strictEqual(C.calcPoints({ total: 500, status: 'void' }), 0);
  assert.strictEqual(C.calcPoints({ total: 500, payment: 'welfare' }, { excludePayments: ['welfare'] }), 0);
  assert.strictEqual(C.calcPoints({ total: 500, payment: 'cash' }, { excludePayments: ['welfare'] }), 20);
  assert.strictEqual(C.calcPoints({ total: 90 }, { minBillForPoints: 100 }), 0);
  assert.strictEqual(C.calcPoints({ total: -100 }), 0);
});

// ---------- ลิงก์ QR ----------
t('receiptUrl: liff เปิดผ่าน liff.line.me', () => {
  assert.strictEqual(C.receiptUrl('W-WR1-15-ABC234', { liffId: '2001234567-AbCdEfGh' }), 'https://liff.line.me/2001234567-AbCdEfGh/r?id=W-WR1-15-ABC234');
  assert.strictEqual(C.receiptUrl('W-WR1-15-ABC234', { liffId: '' }), null);
  assert.strictEqual(C.receiptUrl('W-WR1-15-ABC234', { liffId: 'a/b?c' }), null);
});
t('receiptUrl: chat เปิดแชท OA พร้อมข้อความ', () => {
  const u = C.receiptUrl('W-WR1-15-ABC234', { qrMode: 'chat', oaId: 'abc1234' });
  assert.strictEqual(u, 'https://line.me/R/oaMessage/%40abc1234/?' + encodeURIComponent('ใบเสร็จ W-WR1-15-ABC234'));
  assert.strictEqual(C.receiptUrl('x', { qrMode: 'chat', oaId: '@abc1234' }), 'https://line.me/R/oaMessage/%40abc1234/?' + encodeURIComponent('ใบเสร็จ x'));
  assert.strictEqual(C.receiptUrl('x', { qrMode: 'chat', oaId: '' }), null);
});

// ---------- บิลพิมพ์ซ้ำ ----------
t('receiptForBill: บิลเดิม = receiptId เดิม, เก่าเกิน keepDays ถูกตัด', () => {
  const DAY = 86400000;
  const a = C.receiptForBill({}, { branch: 'W', billNo: 'WR1-15', now: 0 });
  assert.strictEqual(a.reused, false); assert.ok(C.parseReceiptId(a.receiptId));
  const b = C.receiptForBill(a.map, { branch: 'W', billNo: 'WR1-15', now: DAY });
  assert.strictEqual(b.reused, true); assert.strictEqual(b.receiptId, a.receiptId);
  const k = C.receiptForBill(b.map, { branch: 'K', billNo: 'WR1-15', now: DAY });
  assert.notStrictEqual(k.receiptId, a.receiptId); assert.ok(k.receiptId.startsWith('K-'));
  const later = C.receiptForBill(k.map, { branch: 'W', billNo: 'WR1-16', now: 12 * DAY });
  assert.strictEqual(Object.keys(later.map).length, 1); // รายการเก่าเกิน 10 วันถูกตัด
});

// ---------- config / ปุ่มลัด ----------
t('normalizePhone: รับรูปแบบที่คนพิมพ์จริง ปฏิเสธที่ผิด (ตรงกับ Worker)', () => {
  const R = require('../member/receipt-core');
  for (const s of ['0812345678', '081-234-5678', '081 234 5678', '(081)2345678', '+66812345678', '66812345678', '๐๘๑๒๓๔๕๖๗๘']) assert.strictEqual(R.normalizePhone(s), '0812345678', s);
  for (const s of ['', null, undefined, '12345', '0212345678', '081234567', '08123456789', 'abcdefghij']) assert.strictEqual(R.normalizePhone(s), null, String(s));
});
t('phoneHotkey: ค่าเริ่มต้น Ctrl+Alt+P, ตั้งเองได้, ผิด→กลับค่าเริ่มต้น, ว่าง=ปิด', () => {
  assert.strictEqual(K.normalizeConfig(null).phoneHotkey, 'Ctrl+Alt+P');
  assert.strictEqual(K.normalizeConfig({ phoneHotkey: 'ctrl+alt+f9' }).phoneHotkey, 'Ctrl+Alt+F9');
  assert.strictEqual(K.normalizeConfig({ phoneHotkey: 'F9' }).phoneHotkey, 'Ctrl+Alt+P');
  assert.strictEqual(K.normalizeConfig({ phoneHotkey: '' }).phoneHotkey, '');
});
t('normalizeHotkey: ต้องมี Ctrl/Alt', () => {
  assert.deepStrictEqual(K.normalizeHotkey('ctrl+alt+m'), { ok: true, accelerator: 'Ctrl+Alt+M' });
  assert.deepStrictEqual(K.normalizeHotkey('Alt+F9'), { ok: true, accelerator: 'Alt+F9' });
  assert.deepStrictEqual(K.normalizeHotkey(''), { ok: true, accelerator: '' });
  assert.strictEqual(K.normalizeHotkey('F9').error, 'needs_modifier');
  assert.strictEqual(K.normalizeHotkey('Shift+M').error, 'needs_modifier');
  assert.strictEqual(K.normalizeHotkey('Ctrl+Alt').error, 'needs_key');
  assert.strictEqual(K.normalizeHotkey('Ctrl+Hyper+M').error, 'bad_modifier');
  assert.strictEqual(K.normalizeHotkey('Ctrl+ก').error, 'bad_key');
  for (const e of ['needs_modifier', 'needs_key', 'bad_modifier', 'bad_key']) assert.ok(K.HOTKEY_ERRORS_TH[e]);
});
t('normalizeConfig: ค่าเริ่มต้นปิด, ค่าเสียถูกทิ้ง', () => {
  const d = K.normalizeConfig(undefined);
  assert.strictEqual(d.enabled, false); assert.strictEqual(d.saveBills, false); assert.strictEqual(d.printBillHotkey, 'Ctrl+Alt+R'); assert.strictEqual(d.qrMode, 'liff');
  const c = K.normalizeConfig({ enabled: 'yes', branch: 'Z', workerUrl: 'http://x.dev/', qrMode: 'x', displaySeconds: 5, printBillHotkey: 'F9' });
  assert.strictEqual(c.enabled, false); assert.strictEqual(c.branch, ''); assert.strictEqual(c.workerUrl, ''); assert.strictEqual(c.displaySeconds, 60); assert.strictEqual(c.printBillHotkey, 'Ctrl+Alt+R');
  const ok = K.normalizeConfig({ enabled: true, branch: 'K', workerUrl: 'https://m.example.workers.dev/', printBillHotkey: '' });
  assert.strictEqual(ok.workerUrl, 'https://m.example.workers.dev'); assert.strictEqual(ok.printBillHotkey, '');
});
t('readiness: บอกสิ่งที่ยังขาด', () => {
  const r = K.readiness(K.normalizeConfig({ enabled: true }));
  assert.strictEqual(r.ready, false); assert.ok(r.missing.includes('Shop Key') && r.missing.includes('LIFF ID'));
  const full = K.normalizeConfig({ enabled: true, branch: 'W', workerUrl: 'https://a.b', shopKey: 'k', liffId: '123456-abc' });
  assert.strictEqual(K.readiness(full).ready, true);
  assert.strictEqual(K.readiness({ ...full, enabled: false }).ready, false);
  assert.deepStrictEqual(K.readiness({ ...full, qrMode: 'chat' }).missing, []); // ไม่พิมพ์ QR = ไม่ต้องใช้ OA ID
  assert.deepStrictEqual(K.readiness({ ...full, qrMode: 'chat', printQr: true, displayConfirm: false }).missing, ['LINE OA ID']);
  assert.deepStrictEqual(K.readiness({ ...full, liffId: '' }).missing, ['LIFF ID']); // ยืนยันที่จอต้องใช้ LIFF
  assert.deepStrictEqual(K.readiness({ ...full, liffId: '', displayConfirm: false }).missing, []);
  const d0 = K.normalizeConfig({});
  assert.strictEqual(d0.printQr, false); assert.strictEqual(d0.displayConfirm, true);
});

// ---------- outbox ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'member-outbox-'));
t('outbox: enqueue/ready/fail/done + เก็บลงไฟล์', () => {
  let now = 1000;
  const file = path.join(tmp, 'a', 'member-outbox.json');
  const ob = createOutbox(file, { now: () => now }).load();
  ob.enqueue({ receiptId: 'R1', total: 1 });
  ob.enqueue({ receiptId: 'R2', total: 2 });
  ob.enqueue({ receiptId: 'R1', total: 11 }); // ซ้ำ = แทนที่
  assert.strictEqual(ob.size(), 2);
  assert.deepStrictEqual(ob.ready().map((e) => e.payload.total), [11, 2]);
  ob.fail('R1');
  assert.deepStrictEqual(ob.ready().map((e) => e.payload.receiptId), ['R2']);
  assert.strictEqual(ob.nextDueAt(), 1000 + backoffMs(1));
  now += 2000;
  assert.strictEqual(ob.ready().length, 2);
  ob.flush();
  const again = createOutbox(file, { now: () => now }).load();
  assert.strictEqual(again.size(), 2); assert.strictEqual(again.get('R1').tries, 1);
  const sent = again.get('R2').payload;
  again.enqueue({ receiptId: 'R2', total: 22 }); // มีของใหม่ระหว่างส่ง
  assert.strictEqual(again.done('R2', sent), false);
  assert.strictEqual(again.done('R2'), true);
  assert.strictEqual(again.size(), 1);
  again.resetBackoff(); assert.strictEqual(again.get('R1').tries, 0);
});
t('outbox: ทิ้งใบเก่าเกินอายุ/เกินจำนวน, ไฟล์เสียไม่ทำให้พัง', () => {
  let now = 0;
  const file = path.join(tmp, 'b.json');
  const ob = createOutbox(file, { now: () => now, maxEntries: 3, maxAgeMs: 100 }).load();
  for (let i = 1; i <= 5; i++) ob.enqueue({ receiptId: 'R' + i });
  assert.strictEqual(ob.size(), 3); assert.strictEqual(ob.get('R1'), null);
  now = 200; ob.enqueue({ receiptId: 'R9' });
  assert.strictEqual(ob.size(), 1);
  assert.throws(() => ob.enqueue({}));
  fs.writeFileSync(file, '{not json');
  const ob2 = createOutbox(file).load();
  assert.strictEqual(ob2.size(), 0);
  assert.ok(fs.readdirSync(tmp).some((f) => f.startsWith('b.json.corrupt-')));
});
backoffMs(0) === 0 || assert.fail('backoff 0');
assert.strictEqual(backoffMs(20), 5 * 60 * 1000);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nmember-core: ${n} tests passed`);

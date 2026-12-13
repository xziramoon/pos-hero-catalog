// ตรรกะล้วนของ Worker สมาชิก + ลายเซ็น LINE + Flex — node test/core.test.mjs
import assert from 'assert';
import * as C from '../src/core.js';
import { verifySignature, sign, apiBase } from '../src/line.js';
import { receiptFlex, receiptMessage } from '../src/flex.js';
import { liffPage } from '../src/liff-page.js';

let n = 0;
async function t(name, fn) { await fn(); n++; console.log('ok -', name); }
const NOW = Date.UTC(2026, 11, 10, 7, 0);
const good = (o = {}) => ({ receiptId: 'W-WR251210-15-ABC234', branch: 'W', billNo: 'WR251210-15', issuedAt: NOW - 1000, items: [{ name: 'ก', unit: 100, qty: 2, total: 200 }, { name: 'ข', unit: 50.5, qty: 1, total: 50.5 }], total: 250.5, payment: 'cash', ...o });

await t('parseReceiptId', () => {
  assert.deepStrictEqual(C.parseReceiptId('w-wr251210-15-abc234'), { receiptId: 'W-WR251210-15-ABC234', branch: 'W', billNo: 'WR251210-15', token: 'ABC234' });
  for (const bad of ['', 'X-WR1-15-ABC234', 'W-WR1-15-ABC10O', 'W-<b>-ABC234', null]) assert.strictEqual(C.parseReceiptId(bad), null);
});
await t('validateReceipt: ผ่าน + คำนวณ mismatch ใหม่ฝั่ง Worker', () => {
  const v = C.validateReceipt(good({ mismatch: false }), { keyBranch: 'W', now: NOW });
  assert.ok(v.ok); assert.strictEqual(v.receipt.mismatch, false); assert.strictEqual(v.receipt.subtotal, 250.5);
  const lie = C.validateReceipt(good({ total: 999, mismatch: false }), { keyBranch: 'W', now: NOW });
  assert.strictEqual(lie.receipt.mismatch, true); // แอปบอกว่าตรง แต่ยอดไม่ตรงจริง
  const flagged = C.validateReceipt(good({ mismatch: true }), { keyBranch: 'W', now: NOW });
  assert.strictEqual(flagged.receipt.mismatch, true); // แอปติดธงมา = เชื่อธง
});
await t('validateReceipt: ปฏิเสธข้อมูลผิด / สาขาไม่ตรง key', () => {
  const e = (p, kb = 'W') => C.validateReceipt(p, { keyBranch: kb, now: NOW }).error;
  assert.strictEqual(e(good(), 'K'), 'wrong_branch');
  assert.strictEqual(e(good({ branch: 'K' })), 'wrong_branch');
  assert.strictEqual(e(good({ billNo: 'OTHER-1' })), 'bill_no_differs');
  assert.strictEqual(e(good({ receiptId: 'W-x' })), 'bad_receipt_id');
  assert.strictEqual(e(good({ items: 'x' })), 'bad_items');
  assert.strictEqual(e(good({ total: -1 })), 'bad_total');
  assert.strictEqual(e(null), 'bad_body');
});
await t('validateReceipt: เวลาเพี้ยน → ใช้เวลาเซิร์ฟเวอร์, ตัดข้อความยาว', () => {
  assert.strictEqual(C.validateReceipt(good({ issuedAt: NOW + 3600000 }), { keyBranch: 'W', now: NOW }).receipt.issuedAt, NOW);
  assert.strictEqual(C.validateReceipt(good({ issuedAt: NOW - 3 * C.DAY_MS }), { keyBranch: 'W', now: NOW }).receipt.issuedAt, NOW - 3 * C.DAY_MS);
  const r = C.validateReceipt(good({ items: [{ name: 'x'.repeat(500), total: 250.5 }], rawLines: ['a', 'b'] }), { keyBranch: 'W', now: NOW }).receipt;
  assert.strictEqual(r.items[0].name.length, 120); assert.strictEqual(r.rawText, 'a\nb');
});
await t('decideClaim: ครบทุกกรณี', () => {
  const base = { claimed_by: null, status: 'ok', mismatch: 0, issued_at: NOW - 1000 };
  const U = 'U1', d = (row, o = {}) => C.decideClaim(row, { userId: U, now: NOW, ...o });
  assert.strictEqual(d(null).status, 'pending');
  assert.deepStrictEqual(d(base), { status: 'claimed', isNew: true });
  assert.deepStrictEqual(d({ ...base, claimed_by: U }), { status: 'claimed', isNew: false });
  assert.strictEqual(d({ ...base, claimed_by: 'U2' }).status, 'taken');
  assert.strictEqual(d({ ...base, mismatch: 1 }).status, 'review');
  assert.strictEqual(d({ ...base, status: 'void' }).status, 'review');
  assert.strictEqual(d({ ...base, issued_at: NOW - 8 * C.DAY_MS }).status, 'expired');
  assert.strictEqual(d({ ...base, issued_at: NOW - 8 * C.DAY_MS }, { claimWindowDays: 10 }).status, 'claimed');
  assert.strictEqual(d({ ...base, claimed_by: U, issued_at: NOW - 90 * C.DAY_MS }).status, 'claimed'); // ของตัวเองดูย้อนหลังได้เสมอ
});
await t('calcPoints', () => {
  assert.strictEqual(C.calcPoints({ total: 249.99 }), 9);
  assert.strictEqual(C.calcPoints({ total: 500, mismatch: true }), 0);
  assert.strictEqual(C.calcPoints({ total: 500, payment: 'welfare' }, { excludePayments: ['welfare'] }), 0);
});
await t('parseChatCommand + thaiDateTime + baht', () => {
  assert.strictEqual(C.parseChatCommand('ใบเสร็จ W-WR251210-15-ABC234').receiptId, 'W-WR251210-15-ABC234');
  assert.strictEqual(C.parseChatCommand('  ใบเสร็จ   w-wr251210-15-abc234 ').billNo, 'WR251210-15');
  assert.strictEqual(C.parseChatCommand('สวัสดี'), null);
  assert.strictEqual(C.parseChatCommand('ใบเสร็จ hello'), null);
  assert.strictEqual(C.thaiDateTime(NOW), '10 ธ.ค. 2569 14:00');
  assert.strictEqual(C.baht(1234.5), '1,234.50');
});
await t('ลายเซ็น webhook: ถูก/ผิด/ว่าง', async () => {
  const body = '{"events":[]}';
  const s = await sign('secret123', body);
  assert.strictEqual(await verifySignature('secret123', body, s), true);
  assert.strictEqual(await verifySignature('secret123', body + ' ', s), false);
  assert.strictEqual(await verifySignature('other', body, s), false);
  assert.strictEqual(await verifySignature('secret123', body, ''), false);
  assert.strictEqual(await verifySignature('secret123', body, '!!notbase64'), false);
  assert.strictEqual(await verifySignature('', body, s), false);
});
await t('apiBase: override ได้เฉพาะ 127.0.0.1', () => {
  assert.strictEqual(apiBase({}), 'https://api.line.me');
  assert.strictEqual(apiBase({ LINE_API_BASE: 'http://127.0.0.1:8799' }), 'http://127.0.0.1:8799');
  assert.strictEqual(apiBase({ LINE_API_BASE: 'https://evil.example' }), 'https://api.line.me');
});
await t('Flex ใบเสร็จ: มีหัวใบเสร็จ, บิลยาวถูกตัด', () => {
  const v = C.receiptView({ receipt_id: 'W-WR1-15-ABC234', branch: 'W', bill_no: 'WR1-15', issued_at: NOW, items_json: JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ name: 'สินค้า ' + i, unit: 1, qty: 1, total: 1 }))), subtotal: 40, discount: 5, total: 35, payment: 'cash' });
  const f = receiptFlex(v, { liffUrl: 'https://liff.line.me/x/r?id=1' });
  const s = JSON.stringify(f);
  assert.ok(s.includes('ใบเสร็จรับเงิน'));
  assert.ok(s.includes('…และอีก 15 รายการ'));
  assert.ok(s.includes('-5.00'));
  assert.ok(s.length < 30000, 'flex size ' + s.length);
  assert.strictEqual(f.contents.footer.contents[0].action.uri, 'https://liff.line.me/x/r?id=1');
});
await t('หน้า LIFF: ใส่ LIFF ID แบบกัน </script>', () => {
  const h = liffPage({ liffId: '</script><b>' });
  assert.ok(!h.includes('</script><b>'));
  assert.ok(h.includes('ใบเสร็จรับเงิน'));
});

await t('session: สถานะตามเวลา', () => {
  const base = { status: 'open', created_at: NOW, expires_at: NOW + C.SESSION_WAIT_MS, confirmed_at: null, used_at: null };
  assert.strictEqual(C.sessionState(null, NOW), 'missing');
  assert.strictEqual(C.sessionState(base, NOW), 'waiting');
  assert.strictEqual(C.sessionState(base, NOW + C.SESSION_WAIT_MS + 1), 'expired');
  assert.strictEqual(C.sessionState({ ...base, confirmed_at: NOW }, NOW + C.SESSION_WAIT_MS + 1), 'confirmed'); // ยืนยันแล้วอยู่ได้นานกว่า
  assert.strictEqual(C.sessionState({ ...base, confirmed_at: NOW }, NOW + C.SESSION_CONFIRMED_MS + 1), 'expired');
  assert.strictEqual(C.sessionState({ ...base, used_at: NOW }, NOW), 'used');
  assert.strictEqual(C.sessionState({ ...base, status: 'cancelled' }, NOW), 'cancelled');
});
await t('session: ยืนยัน / คนอื่นแย่ง / ผูกบิล', () => {
  const base = { status: 'open', branch: 'W', created_at: NOW, expires_at: NOW + C.SESSION_WAIT_MS, confirmed_at: null, used_at: null, line_user_id: null };
  const conf = { ...base, confirmed_at: NOW, line_user_id: 'UA' };
  assert.strictEqual(C.decideConfirm(base, { userId: 'UA', now: NOW }), 'ok');
  assert.strictEqual(C.decideConfirm(conf, { userId: 'UA', now: NOW }), 'ok');
  assert.strictEqual(C.decideConfirm(conf, { userId: 'UB', now: NOW }), 'taken');
  assert.strictEqual(C.decideConfirm({ ...conf, used_at: NOW }, { userId: 'UA', now: NOW }), 'used');
  assert.strictEqual(C.decideConfirm({ ...conf, used_at: NOW }, { userId: 'UB', now: NOW }), 'taken');
  assert.strictEqual(C.decideConfirm(base, { userId: 'UA', now: NOW + C.SESSION_WAIT_MS + 1 }), 'expired');
  assert.strictEqual(C.canBind(conf, { branch: 'W', now: NOW + 60 * 60 * 1000 }), true); // outbox ส่งช้า 1 ชม. ยังผูกได้
  assert.strictEqual(C.canBind(conf, { branch: 'K', now: NOW }), false);
  assert.strictEqual(C.canBind(base, { branch: 'W', now: NOW }), false);
  assert.strictEqual(C.canBind({ ...conf, used_at: NOW }, { branch: 'W', now: NOW }), false);
  assert.strictEqual(C.canBind(conf, { branch: 'W', now: NOW + C.SESSION_BIND_MS + 1 }), false);
});
await t('newId / monthKey / cleanNickname', () => {
  for (let i = 0; i < 100; i++) assert.ok(C.SESSION_ID_RE.test(C.newId()));
  assert.strictEqual(C.monthKey(Date.UTC(2026, 11, 31, 16, 59)), '2026-12');
  assert.strictEqual(C.monthKey(Date.UTC(2026, 11, 31, 17, 0)), '2027-01'); // เที่ยงคืนเวลาไทย
  assert.strictEqual(C.cleanNickname('  สม   ชาย '), 'สม ชาย');
  assert.strictEqual(C.cleanNickname('', 'LINE Name'), 'LINE Name');
  assert.strictEqual(C.cleanNickname('', ''), 'ลูกค้า');
  assert.strictEqual(C.cleanNickname('x'.repeat(50)).length, 30);
});
await t('validateReceipt: sessionId รับเฉพาะรูปแบบถูก', () => {
  assert.strictEqual(C.validateReceipt(good({ sessionId: 'ABCDEFGH23' }), { keyBranch: 'W', now: NOW }).receipt.sessionId, 'ABCDEFGH23');
  assert.strictEqual(C.validateReceipt(good({ sessionId: 'bad' }), { keyBranch: 'W', now: NOW }).receipt.sessionId, null);
});


await t('normalizePhone: รับรูปแบบที่คนพิมพ์จริง ปฏิเสธที่ผิด', () => {
  for (const s of ['0812345678', '081-234-5678', '081 234 5678', '(081)2345678', '+66812345678', '66812345678', '๐๘๑๒๓๔๕๖๗๘']) assert.strictEqual(C.normalizePhone(s), '0812345678', s);
  for (const s of ['', null, undefined, '12345', '0212345678', '081234567', '08123456789', 'abcdefghij', '+1 555 123 4567']) assert.strictEqual(C.normalizePhone(s), null, String(s));
});
await t('maskPhone: โชว์แค่ 3 ตัวหน้า 4 ตัวท้าย', () => {
  assert.strictEqual(C.maskPhone('0812345678'), '081-xxx-5678');
  assert.strictEqual(C.maskPhone(null), null);
  assert.strictEqual(C.maskPhone('123'), null);
});
await t('LIFF: มีหน้าสมาชิก/ช่องเบอร์ และสคริปต์ในหน้า parse ได้', () => {
  const h = liffPage({ liffId: 'x' });
  assert.ok(h.includes('type="tel"') && h.includes('/member/api/register'));
  new Function(h.split('<script>')[1].split('</script>')[0]); // ไม่ throw = syntax ถูก
});

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(100, 7)]).toString('base64');
const img = (o = {}) => ({ kind: 'image', receiptId: 'W-IMG-AAAA1111BBBB2222-ABC234', branch: 'W', billNo: 'IMG-AAAA1111BBBB2222', issuedAt: NOW - 1000, image: PNG, sessionId: 'SESSAAAA22', ...o });
const val = (p, keyBranch = 'W') => C.validateReceipt(p, { keyBranch, now: NOW });
await t('บิลรูป: ผ่านเมื่อมี PNG + session ; ไม่มียอด/รายการก็ได้', () => {
  const v = val(img());
  assert.strictEqual(v.ok, true, v.error);
  assert.strictEqual(v.receipt.kind, 'image'); assert.strictEqual(v.receipt.total, 0); assert.deepStrictEqual(v.receipt.items, []); assert.strictEqual(v.receipt.mismatch, false); assert.strictEqual(v.receipt.image, PNG);
});
await t('บิลรูป: ปฏิเสธรูปเสีย/ใหญ่เกิน, ไม่มี session, สาขาผิด', () => {
  assert.strictEqual(val(img({ image: Buffer.from('not a png').toString('base64') })).error, 'bad_image');
  assert.strictEqual(val(img({ image: undefined })).error, 'bad_image');
  assert.strictEqual(val(img({ image: PNG + '!!' })).error, 'bad_image');
  assert.strictEqual(val(img({ image: PNG.slice(0, 12) + 'A'.repeat(1000 * 1024) })).error, 'bad_image');
  assert.strictEqual(val(img({ sessionId: undefined })).error, 'no_session');
  assert.strictEqual(val(img(), 'K').error, 'wrong_branch');
});
await t('receiptView/ข้อความ: บิลรูปส่งเป็นรูป, หมดอายุเป็นข้อความ, บิลเดิมเป็น Flex', () => {
  const row = { receipt_id: 'W-IMG-X-ABC234', branch: 'W', bill_no: 'IMG-X', issued_at: NOW, items_json: '[]', total: 0, image_key: 'K'.repeat(24), has_image: 1 };
  const v = C.receiptView(row);
  assert.strictEqual(v.kind, 'image'); assert.strictEqual(v.imageKey, 'K'.repeat(24)); assert.strictEqual(v.total, null);
  const m = receiptMessage(v, { origin: 'https://w.example' });
  assert.deepStrictEqual(m, { type: 'image', originalContentUrl: 'https://w.example/member/img/' + 'K'.repeat(24) + '.png', previewImageUrl: 'https://w.example/member/img/' + 'K'.repeat(24) + '.png' });
  const gone = C.receiptView({ ...row, has_image: 0 });
  assert.strictEqual(gone.imageKey, null); assert.strictEqual(receiptMessage(gone, { origin: 'https://w.example' }).type, 'text');
  assert.strictEqual(receiptMessage(C.receiptView({ ...row, image_key: null, total: 5 }), { origin: 'https://w.example' }).type, 'flex');
});

console.log(`\nmember worker core: ${n} tests passed`);

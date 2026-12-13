'use strict';
// ระบบสมาชิก LINE ต่อกับเส้นทางพิมพ์จริง (fortune-main.handleBatch) — ของปลอมทั้งหมด: ไม่โหลด electron ไม่แตะเครื่องพิมพ์/เน็ต
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const cp = require('child_process');
const { EventEmitter } = require('events');

const CUT = Buffer.from([0x1b, 0x64, 0x02, 0x1d, 0x56, 0x41, 0x00]);
const countCuts = (b) => { let k = 0, i = -1; while ((i = b.indexOf(CUT, i + 1)) !== -1) k++; return k; };
const endsWithCut = (b) => b.subarray(b.length - CUT.length).equals(CUT);
const count = (b, s) => b.toString('latin1').split(s).length - 1;

// ---- ของปลอม ----
const spawnReal = cp.spawn;
const sent = [];
cp.execFile = (file, args, opts, cb) => { const i = args.indexOf('-FilePath'); sent.push(fs.readFileSync(args[i + 1])); cb(null, '', ''); };
cp.spawn = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stdout.setEncoding = () => {}; c.stderr = new EventEmitter(); c.kill = () => {}; return c; };
const fakeRenderer = {
  renderAll: async () => new Array(100).fill(Buffer.from('SLP')),
  renderSingle: async () => Buffer.from('SLP'),
  renderPayQr: async () => Buffer.from('PQR'),
  renderCoupon: async () => Buffer.from('CPN'),
  closeAll() {}
};
const electronStub = { BrowserWindow: class {}, Notification: class { show() {} }, ipcMain: { handle() {}, on() {} }, clipboard: {}, shell: {}, screen: {} };
const origLoad = Module._load;
Module._load = function (req, parent) {
  if (req === 'electron') return electronStub;
  if (req === './slip-renderer' && parent && /fortune-main\.js$/.test(parent.filename)) return fakeRenderer;
  return origLoad.apply(this, arguments);
};
const fm = require('../fortune/fortune-main');
const member = require('../member');

// ---- EMF จำลองของบิล POS ----
const emfRec = (type, body) => { const b = Buffer.alloc(8 + body.length); b.writeUInt32LE(type, 0); b.writeUInt32LE(b.length, 4); body.copy(b, 8); return b; };
const emfTxt = (x, y, str) => { const ids = [...str].map((c) => c.charCodeAt(0)); const body = Buffer.alloc(68 + ids.length * 2);
  body.writeInt32LE(x, 28); body.writeInt32LE(y, 32); body.writeUInt32LE(ids.length, 36); body.writeUInt32LE(76, 40); ids.forEach((v, i) => body.writeUInt16LE(v, 68 + i * 2)); return emfRec(84, body); };
function billFile(billNo, total, lines) {
  const recs = []; let y = 100;
  for (const [name, unit, qty] of lines) { recs.push(emfTxt(4, y, name)); y += 30; recs.push(emfTxt(4, y, unit.toFixed(2) + ' X ' + qty)); recs.push(emfTxt(481, y, (unit * qty).toFixed(2))); y += 30; }
  recs.push(emfTxt(4, y, lines.length + ' รายการ'), emfTxt(481, y, total.toFixed(2))); y += 30;
  recs.push(emfTxt(4, y, 'เลขที่:' + billNo));
  const hdr = Buffer.alloc(96); hdr.write(' EMF', 32, 'latin1');
  return Buffer.concat([Buffer.alloc(44), emfRec(1, hdr), ...recs, emfRec(14, Buffer.alloc(12)), Buffer.alloc(3000)]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fileNo = 0;
async function putBill(dir, billNo, total, lines) {
  fs.mkdirSync(path.join(dir, 'bills'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bills', 'FP' + (++fileNo) + '.SPL'), billFile(billNo, total, lines));
  await sleep(30); fm._getBillSrc().poll(); await sleep(30); fm._getBillSrc().poll();
}
let jobId = 5000;
const batch = (docs) => fm._handleBatch(docs.map((doc) => ({ id: ++jobId, doc })));

// ---- ตั้งค่าแต่ละเคส ----
// เคสพิมพ์ QR (ทางสำรอง) — ปิดยืนยันที่จอ
const MEMBER_ON = { enabled: true, branch: 'W', workerUrl: 'https://member.example.workers.dev', shopKey: 'k'.repeat(32), liffId: '1234567890-TestLiff', printQr: true, displayConfirm: false };
// ค่าเริ่มต้นใหม่: ไม่พิมพ์ QR, ยืนยันที่จอลูกค้า
const MEMBER_DISPLAY = { enabled: true, branch: 'W', workerUrl: 'https://member.example.workers.dev', shopKey: 'k'.repeat(32), liffId: '1234567890-TestLiff' };
let renders = [], failRender = false, fetchCalls = [], fetchStatus = 200, overlays = [], sessionConfirmed = false, pushOk = true;
const fakeFetch = async (url, o) => {
  const body = o && o.body ? JSON.parse(o.body) : null;
  fetchCalls.push({ url, o, body });
  let data = { ok: fetchStatus < 300, error: 'x', message: 'ข้อความ' };
  if (fetchStatus < 300 && url.endsWith('/member/api/sessions')) data = { sessionId: 'SESSAAAA22', expiresAt: Date.now() + 180000 };
  else if (fetchStatus < 300 && url.endsWith('/member/api/sessions/by-phone')) data = body.phone === '0812345678' ? { status: 'ok', sessionId: 'SESSPHON22', nickname: 'พี่เอ' } : { status: 'not_found' };
  else if (fetchStatus < 300 && url.endsWith('/member/api/sessions/SESSAAAA22')) data = sessionConfirmed ? { status: 'confirmed', nickname: 'พี่เอ' } : { status: 'waiting' };
  else if (fetchStatus < 300 && url.endsWith('/member/api/receipts')) data = { ok: true, receiptId: body.receiptId, member: body.sessionId ? { bound: true, pushed: pushOk, nickname: 'พี่เอ', reason: pushOk ? null : 'quota' } : null };
  return { ok: fetchStatus < 300, status: fetchStatus, json: async () => data };
};

function setup({ fortune = {}, memberCfg = null } = {}) {
  sent.length = 0; renders = []; failRender = false; fetchCalls = []; fetchStatus = 200; overlays = []; sessionConfirmed = false; pushOk = true;
  try { member.shutdown(); } catch (e) { /* ignore */ }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-flow-'));
  fs.writeFileSync(path.join(dir, 'fortune-settings.json'), JSON.stringify({ mode: 'on', docFilter: 'document', printerName: 'TestPrinter', ...fortune }));
  if (memberCfg) fs.writeFileSync(path.join(dir, 'member-config.json'), JSON.stringify(memberCfg));
  const app = { getPath: () => dir, isPackaged: false, getVersion: () => 't' };
  member.init({ app, log: () => {}, fetch: fakeFetch, showOverlay: (m) => overlays.push(m), relayDir: path.join(dir, 'relay'), renderQr: async (c) => { renders.push(c); if (failRender) throw new Error('render boom'); return Buffer.from('MQR'); } });
  fm.init({ app, member, getMainWindow: () => null, buildRaster: () => Buffer.alloc(0), getCatalogItems: () => [], billDir: path.join(dir, 'bills'), billSettleMs: 5 });
  return dir;
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const ITEMS = [['ซีอิ๊วขาว', 45, 2], ['น้ำมันพืช', 60, 1]];

let n = 0;
const run = async (name, fn) => { await fn(); n++; console.log('PASS ' + name); };

(async () => {
  await run('ปิดระบบสมาชิก (ค่าเริ่มต้น) → พิมพ์เหมือนเดิม ไม่มี QR ไม่ดึงบิล', async () => {
    const dir = setup();
    await putBill(dir, 'WR251210-15', 150, ITEMS);
    await batch(['document']);
    assert.strictEqual(sent.length, 1); assert.strictEqual(count(sent[0], 'MQR'), 0);
    assert.strictEqual(countCuts(sent[0]), 1); assert.ok(endsWithCut(sent[0]));
    assert.strictEqual(fm._getBillSrc().pending(), 1, 'บิลไม่ถูกดึงไปไหน');
    assert.ok(!fs.existsSync(path.join(dir, 'member-receipts.json')));
  });

  await run('เปิด + ตั้งค่าไม่ครบ → เหมือนปิด', async () => {
    const dir = setup({ memberCfg: { enabled: true, branch: 'W' } });
    await putBill(dir, 'WR251210-15', 150, ITEMS);
    await batch(['document']);
    assert.strictEqual(count(sent[0], 'MQR'), 0); assert.strictEqual(member.wantsBills(), false);
  });

  await run('เปิด → เซียมซี + QR รับใบเสร็จ ก่อนตัดครั้งเดียว, เข้าคิวส่ง, จำบิลไว้', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    await putBill(dir, 'WR251210-15', 150, ITEMS);
    await batch(['document']);
    const b = sent[0];
    assert.ok(b.indexOf('SLP') >= 0 && b.indexOf('MQR') > b.indexOf('SLP'), 'QR ต่อท้ายเซียมซี');
    assert.strictEqual(countCuts(b), 1); assert.ok(endsWithCut(b));
    assert.strictEqual(renders.length, 1);
    assert.ok(/^https:\/\/liff\.line\.me\/1234567890-TestLiff\/r\?id=W-WR251210-15-[A-Z2-9]{6}$/.test(renders[0].url), renders[0].url);
    assert.ok(renders[0].lines.includes('ใบเสร็จรับเงิน'));
    const map = readJson(path.join(dir, 'member-receipts.json'));
    assert.strictEqual(Object.keys(map)[0], 'W:WR251210-15');
    await sleep(150); // drain ส่งขึ้น Worker
    const call = fetchCalls.find((c) => c.url.endsWith('/member/api/receipts'));
    assert.ok(call, 'ส่งขึ้น Worker'); assert.strictEqual(call.o.headers['X-Shop-Key'], 'k'.repeat(32));
    assert.strictEqual(call.body.total, 150); assert.strictEqual(call.body.items.length, 2); assert.strictEqual(call.body.mismatch, false);
    assert.strictEqual(member.getState().pending, 0, 'ส่งสำเร็จ = ออกจากคิว');
  });

  await run('บิลพิมพ์ซ้ำ (เลขเดิม) → QR เดิม, ไม่ส่งซ้ำ', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    await putBill(dir, 'WR251210-20', 150, ITEMS);
    await batch(['document']);
    const first = renders[0].url;
    await sleep(150); const sends = fetchCalls.length;
    sent.length = 0;
    await putBill(dir, 'WR251210-20', 150, ITEMS); // พิมพ์ซ้ำ
    await batch(['document']);
    assert.strictEqual(renders.length, 2); assert.strictEqual(renders[1].url, first, 'QR เดิม');
    assert.strictEqual(count(sent[0], 'MQR'), 1);
    await sleep(150); assert.strictEqual(fetchCalls.length, sends, 'ไม่ส่งบิลซ้ำ');
  });

  await run('ยอดไม่ตรง → ไม่พิมพ์ QR แต่ยังส่งขึ้น Worker (ติดธง mismatch)', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    await putBill(dir, 'WR251210-30', 999, ITEMS);
    await batch(['document']);
    assert.strictEqual(count(sent[0], 'MQR'), 0); assert.strictEqual(countCuts(sent[0]), 1);
    await sleep(150);
    const call = fetchCalls.find((c) => c.url.endsWith('/member/api/receipts'));
    assert.ok(call && call.body.mismatch === true);
  });

  await run('สร้าง QR พลาด → เซียมซี + ตัดกระดาษยังทำงาน', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    failRender = true;
    await putBill(dir, 'WR251210-40', 150, ITEMS);
    await batch(['document']);
    assert.strictEqual(sent.length, 1); assert.ok(sent[0].indexOf('SLP') >= 0);
    assert.strictEqual(count(sent[0], 'MQR'), 0); assert.strictEqual(countCuts(sent[0]), 1); assert.ok(endsWithCut(sent[0]));
  });

  await run('โมดูลสมาชิกพังทั้งก้อน (throw) → เซียมซี + ตัดกระดาษยังทำงาน', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    const orig = member.partForBills;
    member.partForBills = async () => { throw new Error('member crashed'); };
    try {
      await putBill(dir, 'WR251210-41', 150, ITEMS);
      await batch(['document']);
      assert.strictEqual(sent.length, 1); assert.ok(sent[0].indexOf('SLP') >= 0); assert.strictEqual(countCuts(sent[0]), 1);
    } finally { member.partForBills = orig; }
  });

  await run('นอกช่วงวันที่เซียมซี (ตัดอย่างเดียว) → QR รับใบเสร็จ + QR โอนเงิน + ตัดครั้งเดียว', async () => {
    const rq = require('../fortune/receipt-qr').shared;
    const dir = setup({ fortune: { startDate: '2000-01-01', endDate: '2000-01-02' }, memberCfg: MEMBER_ON });
    rq.arm({ payload: 'P', amount: '150.00' });
    await putBill(dir, 'WR251210-50', 150, ITEMS);
    await batch(['document']);
    const b = sent[0];
    assert.strictEqual(count(b, 'SLP'), 0);
    assert.ok(b.indexOf('MQR') >= 0 && b.indexOf('PQR') > b.indexOf('MQR'), 'QR ใบเสร็จ แล้วตามด้วย QR โอน');
    assert.strictEqual(countCuts(b), 1); assert.ok(endsWithCut(b));
    assert.strictEqual(rq.peek(), null); rq.clear();
  });

  await run('ไม่มีบิลที่อ่านได้ → ไม่มี QR, ตัดปกติ', async () => {
    setup({ memberCfg: MEMBER_ON });
    await batch(['document']);
    assert.strictEqual(count(sent[0], 'MQR'), 0); assert.strictEqual(countCuts(sent[0]), 1);
  });

  await run('ปิดพิมพ์ QR → ยังส่งใบเสร็จขึ้น Worker', async () => {
    const dir = setup({ memberCfg: { ...MEMBER_ON, printQr: false } });
    await putBill(dir, 'WR251210-60', 150, ITEMS);
    await batch(['document']);
    assert.strictEqual(count(sent[0], 'MQR'), 0);
    await sleep(150); assert.ok(fetchCalls.some((c) => c.url.endsWith('/member/api/receipts')));
  });

  await run('เน็ตหลุด/Shop Key ผิด → ค้างในคิว; ข้อมูลผิด (400) → ทิ้ง', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    fetchStatus = 503;
    await putBill(dir, 'WR251210-70', 150, ITEMS);
    await batch(['document']); await sleep(150);
    assert.strictEqual(member.getState().pending, 1); assert.strictEqual(member.getState().lastSend.ok, false);
    fetchStatus = 401; member.applyConfig({}); await sleep(150);
    assert.strictEqual(member.getState().pending, 1); assert.strictEqual(member.getState().lastSend.error, 'Shop Key ไม่ถูกต้อง');
    fetchStatus = 400; member.applyConfig({}); await sleep(150);
    assert.strictEqual(member.getState().pending, 0);
  });

  await run('ค่าตั้ง: ปุ่มลัดไม่มี Ctrl/Alt ถูกปฏิเสธ, Shop Key ไม่ส่งกลับหน้าจอ, เว้นว่าง = คงเดิม', async () => {
    const dir = setup({ memberCfg: MEMBER_ON });
    const bad = member.applyConfig({ noPaperHotkey: 'F9' });
    assert.strictEqual(bad.ok, false); assert.ok(/Ctrl หรือ Alt/.test(bad.error));
    const ok = member.applyConfig({ noPaperHotkey: 'ctrl+shift+k', shopKey: '' });
    assert.strictEqual(ok.ok, true); assert.strictEqual(ok.state.config.noPaperHotkey, 'Ctrl+Shift+K');
    assert.strictEqual(ok.state.config.shopKey, undefined); assert.strictEqual(ok.state.config.hasShopKey, true);
    assert.strictEqual(readJson(path.join(dir, 'member-config.json')).shopKey, 'k'.repeat(32));
    assert.strictEqual(member.applyConfig({ enabled: false }).state.ready, false);
  });

  await run('ค่าเริ่มต้นใหม่: ไม่พิมพ์ QR — ลูกค้ายืนยันที่จอ แล้วบิลเข้า LINE', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    member.onCart({ type: 'cart', items: [{ id: 'a' }], total: 150 }); await sleep(30);
    const qr = overlays.find((o) => o.state === 'qr');
    assert.ok(qr && qr.url === 'https://liff.line.me/1234567890-TestLiff/j?s=SESSAAAA22', JSON.stringify(overlays));
    sessionConfirmed = true;
    await sleep(2700); // poll ทุก 2.5 วิ
    assert.ok(overlays.some((o) => o.state === 'confirmed'), JSON.stringify(overlays));
    assert.ok(!overlays.some((o) => 'nickname' in o), 'จอลูกค้าห้ามโชว์ชื่อ: ' + JSON.stringify(overlays));
    member.onCart({ type: 'pay', due: 150 });
    await putBill(dir, 'WR251210-90', 150, ITEMS);
    await batch(['document']);
    assert.strictEqual(count(sent[0], 'MQR'), 0, 'ไม่พิมพ์ QR'); assert.strictEqual(countCuts(sent[0]), 1); assert.ok(endsWithCut(sent[0]));
    await sleep(200);
    const call = fetchCalls.find((c) => c.url.endsWith('/member/api/receipts'));
    assert.ok(call && call.body.sessionId === 'SESSAAAA22' && call.body.billNo === 'WR251210-90', JSON.stringify(call && call.body));
    assert.ok(overlays.some((o) => o.state === 'sending'));
    assert.strictEqual(overlays[overlays.length - 1].state, 'sent');
    const st = member.getState();
    assert.strictEqual(st.lastMember.pushed, true); assert.strictEqual(st.lastMember.nickname, 'พี่เอ');
  });

  await run('ยืนยันที่จอแล้ว บิลถัดไปของคนอื่นไม่ติดไป (session ใช้ครั้งเดียว)', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    member.onCart({ type: 'cart', items: [{ id: 'a' }], total: 150 }); await sleep(30);
    sessionConfirmed = true; await sleep(2700);
    await putBill(dir, 'WR251210-91', 150, ITEMS); await batch(['document']); await sleep(200);
    sent.length = 0;
    await putBill(dir, 'WR251210-92', 150, ITEMS); await batch(['document']); await sleep(200);
    const second = fetchCalls.filter((c) => c.url.endsWith('/member/api/receipts')).find((c) => c.body.billNo === 'WR251210-92');
    assert.ok(second && !second.body.sessionId, JSON.stringify(second && second.body));
  });

  await run('บิลพิมพ์ซ้ำห้ามผูกกับลูกค้าที่เพิ่งยืนยัน — บิลใหม่ใบถัดไปได้ไป', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    await putBill(dir, 'WR251210-95', 150, ITEMS); await batch(['document']); await sleep(200); // บิลเดิมออกไปแล้ว
    member.onCart({ type: 'cart', items: [{ id: 'a' }], total: 150 }); await sleep(30);
    sessionConfirmed = true; await sleep(2700);
    fetchCalls.length = 0;
    await putBill(dir, 'WR251210-95', 150, ITEMS); await batch(['document']); await sleep(200); // พิมพ์ซ้ำ (เลขเดิม)
    const rep = fetchCalls.filter((c) => c.url.endsWith('/member/api/receipts') && c.body.billNo === 'WR251210-95');
    assert.ok(rep.every((c) => !c.body.sessionId), 'บิลพิมพ์ซ้ำต้องไม่แนบ session: ' + JSON.stringify(rep.map((c) => c.body.sessionId)));
    await putBill(dir, 'WR251210-96', 150, ITEMS); await batch(['document']); await sleep(200);
    const fresh = fetchCalls.find((c) => c.url.endsWith('/member/api/receipts') && c.body.billNo === 'WR251210-96');
    assert.ok(fresh && fresh.body.sessionId === 'SESSAAAA22', 'บิลใหม่ต้องได้ session: ' + JSON.stringify(fresh && fresh.body.sessionId));
  });

  await run('พิมพ์เบอร์สมาชิกที่เคาน์เตอร์ → จอขึ้น "ส่งเข้า LINE" (ไม่มีชื่อ) → บิลแนบ session จากเบอร์', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    member.onCart({ type: 'cart', items: [{ id: 'a' }], total: 150 }); await sleep(30);
    assert.ok(overlays.some((o) => o.state === 'qr'), 'มี QR รออยู่ก่อน');
    const bad = await member.submitPhone('12345');
    assert.strictEqual(bad.ok, false); assert.ok(/10 หลัก/.test(bad.message));
    assert.ok(!fetchCalls.some((c) => c.url.endsWith('/by-phone')), 'เบอร์ผิดรูปแบบไม่ยิงขึ้น Worker');
    const nf = await member.submitPhone('0899999999');
    assert.strictEqual(nf.ok, false); assert.ok(/ไม่พบเบอร์/.test(nf.message));
    assert.notStrictEqual(overlays[overlays.length - 1].state, 'confirmed', 'ไม่พบ = ไม่เปลี่ยนจอ');
    const ok = await member.submitPhone('081-234-5678');
    assert.deepStrictEqual(ok, { ok: true, nickname: 'พี่เอ' }); // แคชเชียร์เห็นชื่อ
    assert.deepStrictEqual(overlays[overlays.length - 1], { state: 'confirmed' }); // จอลูกค้าไม่เห็น
    assert.ok(fetchCalls.filter((c) => c.url.endsWith('/by-phone')).pop().body.phone === '0812345678', 'ส่งเบอร์ที่ทำให้เป็นรูปแบบมาตรฐานแล้ว');
    member.onCart({ type: 'pay', due: 150 });
    await putBill(dir, 'WR251210-93', 150, ITEMS); await batch(['document']); await sleep(200);
    const call = fetchCalls.find((c) => c.url.endsWith('/member/api/receipts'));
    assert.ok(call && call.body.sessionId === 'SESSPHON22', JSON.stringify(call && call.body));
    assert.strictEqual(overlays[overlays.length - 1].state, 'sent');
    assert.ok(!overlays.some((o) => 'nickname' in o), 'จอลูกค้าห้ามโชว์ชื่อ: ' + JSON.stringify(overlays));
    assert.ok(!JSON.stringify(call.body).includes('0812345678'), 'เบอร์ไม่ติดไปกับบิล');
  });

  await run('ปิดยืนยันที่จอ/ระบบปิด → พิมพ์เบอร์ไม่ได้ ไม่ยิง Worker', async () => {
    setup({ memberCfg: MEMBER_ON }); // displayConfirm: false
    const r = await member.submitPhone('0812345678');
    assert.strictEqual(r.ok, false); assert.ok(/ปิดอยู่|ไม่ครบ/.test(r.message));
    assert.ok(!fetchCalls.some((c) => c.url.endsWith('/by-phone')));
  });

  await run('เน็ตหลุดตอนพิมพ์เบอร์ → บอกแคชเชียร์ ไม่ค้าง', async () => {
    setup({ memberCfg: MEMBER_DISPLAY });
    fetchStatus = 503;
    const r = await member.submitPhone('0812345678');
    assert.strictEqual(r.ok, false); assert.ok(/เชื่อมต่อ/.test(r.message), r.message);
  });

  const slip = (hash, extra = {}) => ({ width: 568, height: 100, rows: Buffer.alloc(71 * 100), headerBottom: 59, hash, capturedAt: Date.now(), ...extra });
  const uploads = () => fetchCalls.filter((c) => c.url.endsWith('/member/api/receipts'));

  await run('ใบเสร็จภาพ: มีสมาชิก → ส่งรูปพร้อม sessionId ครั้งเดียว ไม่พิมพ์ QR', async () => {
    const dir = setup({ memberCfg: { ...MEMBER_DISPLAY, printQr: true } });
    await member.submitPhone('0812345678');
    assert.deepStrictEqual(await member.onReceiptImage(slip('AAAA1111BBBB2222')), { sent: true });
    await sleep(120);
    assert.strictEqual(uploads().length, 1);
    const p = uploads()[0].body;
    assert.strictEqual(p.kind, 'image'); assert.strictEqual(p.sessionId, 'SESSPHON22'); assert.strictEqual(p.billNo, 'IMG-AAAA1111BBBB2222'); assert.strictEqual(p.branch, 'W');
    assert.ok(/^W-IMG-AAAA1111BBBB2222-[A-Z2-9]{6}$/.test(p.receiptId), p.receiptId);
    assert.deepStrictEqual([...Buffer.from(p.image, 'base64').subarray(0, 4)], [137, 80, 78, 71]);
    assert.strictEqual(renders.length, 0);
    assert.strictEqual(member.getState().lastMember.pushed, true);
    assert.ok(fs.existsSync(path.join(dir, 'member-receipts.json')));
  });

  await run('ใบเสร็จภาพ: ไม่มีสมาชิก / ปิดระบบ → ไม่อัปโหลดอะไร', async () => {
    setup({ memberCfg: MEMBER_DISPLAY });
    assert.deepStrictEqual(await member.onReceiptImage(slip('CCCC')), { sent: false, reason: 'no_member' });
    setup();
    assert.deepStrictEqual(await member.onReceiptImage(slip('CCCC')), { sent: false, reason: 'off' });
    await sleep(120); assert.strictEqual(uploads().length, 0);
  });

  await run('ใบเสร็จภาพ: รูปใหญ่เกิน → ไม่ส่ง และการยืนยันยังอยู่สำหรับบิลถัดไป', async () => {
    setup({ memberCfg: MEMBER_DISPLAY });
    await member.submitPhone('0812345678');
    const big = slip('DDDD', { height: 15000, rows: require('crypto').randomBytes(71 * 15000) });
    assert.deepStrictEqual(await member.onReceiptImage(big), { sent: false, reason: 'too_big' });
    assert.strictEqual(member.getState().session.phase, 'confirmed');
  });

  await run('ตัวช่วยอ่านบิลไม่ทำงาน → สถานะและเมนูถาดบอก', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    member.shutdown();
    let ok = false;
    member.init({ app: { getPath: () => dir }, log: () => {}, fetch: fakeFetch, billHelperOk: () => ok });
    assert.strictEqual(member.getState().helperOk, false);
    assert.ok(/ตัวอ่านบิลไม่ทำงาน/.test(member.trayItems()[0].label));
    ok = true;
    assert.strictEqual(member.getState().helperOk, true);
    assert.ok(!/ตัวอ่านบิล/.test(member.trayItems()[0].label));
  });

  // งานพิมพ์ภาพจำลอง: แถบชื่อร้าน + หัว "ใบเสร็จรับเงิน" จากแม่แบบจริง + เนื้อหา
  function rasterJob(seed) {
    const zlib = require('zlib'), tpl = require('../member/receipt-header.json');
    const rb = 71, band = (h, v) => Buffer.alloc(rb * h, v);
    const rows = Buffer.concat([band(12, 0x18), band(10, 0), Buffer.from(tpl.rows, 'base64'), band(10, 0), band(30, seed)]);
    const z = zlib.deflateSync(rows), head = Buffer.alloc(17);
    head.set([0x1d, 0x38, 0x4c]); head.writeUInt32LE(10 + z.length, 3); head.set([0x30, 0x70, 49, 1, 1, 49], 7);
    head.writeUInt16LE(568, 13); head.writeUInt16LE(rows.length / rb, 15);
    return Buffer.concat([head, z, Buffer.from([0x1d, 0x28, 0x4c, 2, 0, 0x30, 0x32]), Buffer.from([0x1b, 0x4a, 0, 0x1b, 0x4a, 0xc1]), Buffer.alloc(0)]);
  }
  async function printRaster(dir, seed) {
    fs.mkdirSync(path.join(dir, 'bills'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'bills', 'RS' + (++fileNo) + '.SPL'), rasterJob(seed));
    await sleep(30); fm._getBillSrc().poll(); await sleep(30); fm._getBillSrc().poll(); await sleep(150);
  }

  await run('ครบเส้นทาง: ไฟล์พิมพ์ภาพ → ส่งรูปเข้า LINE แม้ปิดโหมดเซียมซี (ไม่ผ่าน handleBatch ไม่ตัดกระดาษ)', async () => {
    const dir = setup({ fortune: { mode: 'off' }, memberCfg: MEMBER_DISPLAY });
    await member.submitPhone('0812345678');
    await printRaster(dir, 0x33);
    assert.strictEqual(uploads().length, 1); assert.strictEqual(uploads()[0].body.kind, 'image');
    assert.strictEqual(sent.length, 0, 'ไม่ส่งอะไรเข้าเครื่องพิมพ์');
    assert.strictEqual(fm._getBillSrc().pending(), 0, 'ไม่เข้าคิวคูปอง');
  });

  // ---- ไม่พิมพ์กระดาษ (ผ่านตัวส่งต่อ) ----
  const rdir = (dir) => path.join(dir, 'relay');
  const beat = (dir) => fs.writeFileSync(path.join(rdir(dir), 'heartbeat.txt'), '1');
  function installRelay(dir) {
    fs.mkdirSync(path.join(rdir(dir), 'held'), { recursive: true }); fs.mkdirSync(path.join(rdir(dir), 'copies'), { recursive: true });
    fs.writeFileSync(path.join(rdir(dir), 'config.json'), JSON.stringify({ posPrinter: 'TestPrinter', realPrinter: 'TestPrinter real' }));
    beat(dir);
  }
  const armFile = (dir) => path.join(rdir(dir), 'arm.json');
  async function holdJob(dir, id, buf) {
    try { fs.unlinkSync(armFile(dir)); } catch (e) { /* ตัวส่งต่อใช้คำสั่งแล้ว */ }
    fs.writeFileSync(path.join(rdir(dir), 'held', id + '.job'), buf);
    const v = path.join(rdir(dir), 'verdict', id + '.txt');
    for (let i = 0; i < 100 && !fs.existsSync(v); i++) { beat(dir); await sleep(50); }
    return fs.readFileSync(v, 'utf8');
  }

  await run('ไม่พิมพ์: ต้องมีสมาชิกยืนยันและตัวส่งต่อทำงาน ; ยกเลิกสมาชิก = ยกเลิกคำสั่ง', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    assert.deepStrictEqual(member.setNoPaper(true), { ok: false, reason: 'no_member' });
    await member.submitPhone('0812345678');
    assert.deepStrictEqual(member.setNoPaper(true), { ok: false, reason: 'no_relay' });
    installRelay(dir);
    assert.deepStrictEqual(member.setNoPaper(true), { ok: true });
    assert.ok(fs.existsSync(armFile(dir)));
    assert.deepStrictEqual(overlays[overlays.length - 1], { state: 'confirmed', noPaper: true });
    assert.deepStrictEqual(member.setNoPaper(false), { ok: true });
    assert.ok(!fs.existsSync(armFile(dir)), 'toggle off');
    member.setNoPaper(true);
    member.cancelSession();
    assert.ok(!fs.existsSync(armFile(dir)), 'cancel must disarm');
  });

  await run('ไม่พิมพ์: ช่องเบอร์แบบ Ctrl+Enter ; ไม่มีตัวส่งต่อ = บอกว่าจะพิมพ์ตามปกติ', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY });
    assert.deepStrictEqual(await member.submitPhone('0812345678', { noPaper: true }), { ok: true, nickname: 'พี่เอ', noPaper: false });
    installRelay(dir);
    assert.deepStrictEqual(await member.submitPhone('0812345678', { noPaper: true }), { ok: true, nickname: 'พี่เอ', noPaper: true });
    assert.ok(fs.existsSync(armFile(dir)));
    await member.submitPhone('0812345678');
    assert.ok(!fs.existsSync(armFile(dir)), 'a plain Enter goes back to printing');
  });

  await run('ไม่พิมพ์: LINE รับแล้ว → drop', async () => {
    const dir = setup({ fortune: { mode: 'off' }, memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678', { noPaper: true });
    assert.strictEqual(await holdJob(dir, '001', rasterJob(0x41)), 'drop');
    assert.strictEqual(uploads().length, 1); assert.strictEqual(uploads()[0].body.kind, 'image');
    assert.ok(overlays.some((o) => o.state === 'sent' && o.noPaper), 'display says no paper');
    assert.ok(!overlays.some((o) => o.state === 'printed'));
    assert.strictEqual(sent.length, 0);
  });

  await run('ไม่พิมพ์: ส่งเข้าแชทไม่ได้ (เกินโควตา) → print และจอบอกว่าพิมพ์ให้แทน', async () => {
    const dir = setup({ fortune: { mode: 'off' }, memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678', { noPaper: true }); pushOk = false;
    assert.strictEqual(await holdJob(dir, '002', rasterJob(0x42)), 'print');
    assert.strictEqual(overlays[overlays.length - 1].state, 'printed');
  });

  await run('ไม่พิมพ์: งานที่กักไม่ใช่ใบเสร็จ → print และยังรอบิลจริงอยู่', async () => {
    const dir = setup({ fortune: { mode: 'off' }, memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678', { noPaper: true });
    assert.strictEqual(await holdJob(dir, '003', Buffer.from('not a receipt')), 'print');
    assert.ok(fs.existsSync(armFile(dir)), 'armed again for the real bill');
    assert.strictEqual(uploads().length, 0);
    assert.strictEqual(await holdJob(dir, '004', rasterJob(0x43)), 'drop');
  });

  // ร้านจริง: คำสั่งเปิดลิ้นชักมาเป็นงานแยกก่อนบิล → ตัวเฝ้าคิวเห็นเป็นงาน "document" อีกงาน
  await run('ไม่พิมพ์: โหมดเซียมซีต้องไม่พิมพ์สลิป/ตัดกระดาษให้งานของบิลนั้น ; ยกเลิกแล้วกลับมาปกติ', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678', { noPaper: true });
    await batch(['document']);
    assert.strictEqual(sent.length, 0, 'no slip, no cut while this sale is paperless');
    member.setNoPaper(false);
    await batch(['document']);
    assert.strictEqual(sent.length, 1); assert.ok(endsWithCut(sent[0]));
    // ตัวเฝ้าคิวเห็นงานลิ้นชักช้ากว่าที่บิลถูกทิ้งไปแล้ว ก็ยังต้องไม่พิมพ์
    sent.length = 0;
    await member.submitPhone('0812345678', { noPaper: true });
    assert.strictEqual(await holdJob(dir, '005', rasterJob(0x46)), 'drop');
    await batch(['document']);
    assert.strictEqual(sent.length, 0, 'late drawer job of a dropped bill');
  });

  await run('ไม่พิมพ์ไม่สำเร็จ (ต้องพิมพ์แทน) → ตัดกระดาษให้ตามปกติ', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678', { noPaper: true }); pushOk = false;
    assert.strictEqual(await holdJob(dir, '006', rasterJob(0x47)), 'print');
    await batch(['document']);
    assert.strictEqual(sent.length, 1); assert.ok(endsWithCut(sent[0]));
  });

  await run('ไม่พิมพ์: relay.log บอกว่า POS Hero สั่ง/ยกเลิกเมื่อไร', async () => {
    const dir = setup({ memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    const logText = () => { try { return fs.readFileSync(path.join(rdir(dir), 'relay.log'), 'utf8'); } catch (e) { return ''; } };
    member.cancelSession();
    assert.strictEqual(logText(), '', 'nothing to cancel = no line');
    await member.submitPhone('0812345678', { noPaper: true });
    assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d POS Hero: สั่งไม่พิมพ์บิลหน้า\r\n$/.test(logText()), JSON.stringify(logText()));
    member.setNoPaper(false);
    assert.ok(/POS Hero: ยกเลิกคำสั่งไม่พิมพ์\r\n$/.test(logText()), JSON.stringify(logText()));
  });

  await run('ปุ่มติดตั้ง/คืนค่าตัวส่งต่อ: สคริปต์ต้องถูกรันจริง แม้โฟลเดอร์มีเว้นวรรค ภาษาไทย และ \'', async () => {
    if (process.platform !== 'win32') return;
    const scripts = fs.mkdtempSync(path.join(os.tmpdir(), "relay ปุ่ม a'b-"));
    for (const n of ['setup-relay.ps1', 'remove-relay.ps1']) fs.writeFileSync(path.join(scripts, n), "Set-Content -LiteralPath \"$PSCommandPath.ran\" -Value ok\r\n");
    const handlers = {}, realSpawn = require('child_process').spawn;
    member.shutdown();
    // cp.spawn ถูกแทนด้วยของปลอมทั้งไฟล์นี้ — ที่นี่ต้องใช้ตัวจริงเพื่อให้รู้ว่าคำสั่งรันได้
    member.init({ app: { getPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'member-ipc-')), isPackaged: false, getVersion: () => 't' }, log: () => {}, fetch: fakeFetch, relayDir: path.join(os.tmpdir(), 'no-relay-here'), relayScripts: scripts, spawn: spawnReal, ipcMain: { handle: (n, fn) => { handlers[n] = fn; }, on() {} } });
    for (const [ipc, script] of [['member:relay-install', 'setup-relay.ps1'], ['member:relay-remove', 'remove-relay.ps1']]) {
      assert.deepStrictEqual(await handlers[ipc](), { ok: true });
      const mark = path.join(scripts, script + '.ran');
      for (let k = 0; k < 200 && !fs.existsSync(mark); k++) await sleep(100);
      assert.ok(fs.existsSync(mark), script + ' did not run');
    }
  });

  await run('ติดตั้งตัวส่งต่อแล้ว → อ่านบิลจากสำเนาของตัวส่งต่อ ไม่ใช่โฟลเดอร์ตัวช่วยเดิม (ไม่ส่งซ้ำ)', async () => {
    const dir = setup({ fortune: { mode: 'off' }, memberCfg: MEMBER_DISPLAY }); installRelay(dir);
    await member.submitPhone('0812345678');
    await printRaster(dir, 0x44); // โฟลเดอร์ตัวช่วยเดิม
    assert.strictEqual(uploads().length, 0, 'old helper folder is ignored while the relay is installed');
    fs.writeFileSync(path.join(rdir(dir), 'copies', 'c1.SPL'), rasterJob(0x45)); beat(dir);
    for (let i = 0; i < 3; i++) { await sleep(40); fm._getBillSrc().poll(); }
    await sleep(150);
    assert.strictEqual(uploads().length, 1);
    assert.strictEqual(fm.billHelperOk(), true, 'relay heartbeat counts as the bill reader');
  });

  await run('ครบเส้นทาง: ปิดระบบสมาชิก → ไม่ถอดภาพ ไม่อัปโหลด', async () => {
    const dir = setup();
    await printRaster(dir, 0x35);
    assert.strictEqual(uploads().length, 0);
  });

  member.shutdown();
  console.log(`\n${n} member flow tests passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

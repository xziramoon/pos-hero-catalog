// เทสต์ Worker สมาชิกแบบรันจริงในเครื่อง (wrangler dev) + LINE ปลอมที่ 127.0.0.1 — ไม่ต้อง login Cloudflare / ไม่แตะ LINE จริง
//   node test/member-smoke.mjs
// ค่าทดสอบส่งด้วย --var เท่านั้น (ไม่มีค่าจริงในไฟล์นี้)
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { sign } from '../src/line.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8788, LINE_PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'test-channel-secret';
const KEY_W = 'test-shop-key-W-xxxxxxxxxxxxxxxx', KEY_K = 'test-shop-key-K-xxxxxxxxxxxxxxxx';
const CHANNEL = '1234567890';
const ADMIN = 'test-admin-key-xxxxxxxxxxxxxxxxxxxx';
const USERS = { 'tok-A': 'U' + 'a'.repeat(32), 'tok-B': 'U' + 'b'.repeat(32), 'tok-C': 'U' + 'c'.repeat(32), 'tok-D': 'U' + 'd'.repeat(32), 'tok-E': 'U' + 'e'.repeat(32) };
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  → ' + JSON.stringify(detail).slice(0, 400))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ทุกคำขอมีเวลาจำกัด — เทสต์ต้องไม่ค้าง
const fetch = (url, o = {}) => globalThis.fetch(url, { signal: AbortSignal.timeout(15000), ...o });

// ---- LINE ปลอม ----
const replies = [], pushes = [];
const line = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.url === '/oauth2/v2.1/verify') {
      const p = new URLSearchParams(body);
      const sub = USERS[p.get('id_token')];
      if (!sub || p.get('client_id') !== CHANNEL) { res.writeHead(400); res.end('{"error":"invalid_request"}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sub, aud: CHANNEL, exp: Math.floor(Date.now() / 1000) + 600, name: 'ทดสอบ' }));
      return;
    }
    if (req.url === '/v2/bot/message/push') {
      const b = JSON.parse(body); pushes.push({ auth: req.headers.authorization, body: b });
      if (b.to === USERS['tok-C']) { res.writeHead(400); res.end('{"message":"not a friend"}'); return; } // C ยังไม่ได้เพิ่มเพื่อน
      res.writeHead(200); res.end('{}'); return;
    }
    if (req.url === '/v2/bot/message/reply') { replies.push({ auth: req.headers.authorization, body: JSON.parse(body) }); res.writeHead(200); res.end('{}'); return; }
    res.writeHead(404); res.end();
  });
});
await new Promise((r) => line.listen(LINE_PORT, '127.0.0.1', r));

// ---- wrangler dev ----
const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'member-smoke-'));
const vars = { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 'test-access-token', LINE_LOGIN_CHANNEL_ID: CHANNEL, LIFF_ID: '1234567890-TestLiff', SHOP_KEY_W: KEY_W, SHOP_KEY_K: KEY_K, ADMIN_KEY: ADMIN, OA_ID: '@testoa', LINE_API_BASE: `http://127.0.0.1:${LINE_PORT}` };
const args = [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist, '--log-level', 'warn'];
for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
const dev = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
let devLog = ''; dev.stdout.on('data', (d) => { devLog += d; }); dev.stderr.on('data', (d) => { devLog += d; });
async function waitUp() {
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + '/health')).ok) return true; } catch (e) { /* not yet */ } await sleep(500); }
  return false;
}

// Windows: workerd ที่ wrangler เปิดอาจหลุดจาก process tree → ปิดเฉพาะ workerd ที่รันจากโฟลเดอร์นี้ด้วย
function stop() {
  try {
    if (process.platform !== 'win32') { dev.kill(); return; }
    spawnSync('taskkill', ['/pid', String(dev.pid), '/T', '/F'], { stdio: 'ignore' });
    const mine = path.join(ROOT, 'node_modules').replace(/'/g, "''");
    spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='workerd.exe'" | Where-Object { $_.CommandLine -like '*${mine}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { stdio: 'ignore' });
  } catch (e) { /* ignore */ } finally { line.close(); }
}

try {
  if (await fetch(BASE + '/health').then(() => true, () => false)) throw new Error('พอร์ต ' + PORT + ' มีโปรแกรมอื่นใช้อยู่ — ปิดก่อนแล้วรันใหม่');
  if (!(await waitUp())) { console.log(devLog); throw new Error('wrangler dev did not start'); }
  const post = (p, body, headers = {}) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const bill = (o = {}) => ({ receiptId: 'W-WR251210-15-ABC234', branch: 'W', billNo: 'WR251210-15', issuedAt: Date.now(), items: [{ name: 'ซีอิ๊วขาว', unit: 45, qty: 2, total: 90 }, { name: 'น้ำมันพืช', unit: 60, qty: 1, total: 60 }], total: 150, payment: 'cash', received: 200, change: 50, ...o });

  check('health', (await fetch(BASE + '/health')).ok);

  // POS Hero → บิล
  check('ไม่มี Shop Key = 401', (await post('/member/api/receipts', bill())).status === 401);
  check('Shop Key สาขาอื่น = 400 wrong_branch', (await (await post('/member/api/receipts', bill(), { 'X-Shop-Key': KEY_K })).json()).error === 'wrong_branch');
  const r1 = await (await post('/member/api/receipts', bill(), { 'X-Shop-Key': KEY_W })).json();
  check('ส่งบิลสำเร็จ', r1.ok && r1.receiptId === 'W-WR251210-15-ABC234' && r1.existing === false, r1);
  const r2 = await (await post('/member/api/receipts', bill({ receiptId: 'W-WR251210-15-ZZZ999' }), { 'X-Shop-Key': KEY_W })).json();
  check('บิลเลขเดิม = คืนใบเดิม', r2.existing === true && r2.receiptId === 'W-WR251210-15-ABC234', r2);
  const rm = await (await post('/member/api/receipts', bill({ receiptId: 'W-WR251210-16-MMM234', billNo: 'WR251210-16', total: 999 }), { 'X-Shop-Key': KEY_W })).json();
  check('ยอดไม่ตรง → mismatch', rm.ok && rm.mismatch === true, rm);
  check('JSON เสีย = 400', (await post('/member/api/receipts', '{bad', { 'X-Shop-Key': KEY_W })).status === 400);

  // LIFF → claim
  const claim = (receiptId, idToken) => post('/member/api/claim', { receiptId, idToken }).then(async (r) => ({ status: r.status, j: await r.json() }));
  check('ID token ปลอม = 401', (await claim('W-WR251210-15-ABC234', 'tok-fake')).status === 401);
  const a1 = await claim('W-WR251210-15-ABC234', 'tok-A');
  check('A รับใบเสร็จ', a1.j.status === 'claimed' && a1.j.isNew === true && a1.j.receipt.items.length === 2 && a1.j.receipt.total === 150 && a1.j.receipt.change === 50, a1.j);
  const a2 = await claim('W-WR251210-15-ABC234', 'tok-A');
  check('A เปิดซ้ำ = เห็นได้ ไม่ใหม่', a2.j.status === 'claimed' && a2.j.isNew === false, a2.j);
  const b1 = await claim('W-WR251210-15-ABC234', 'tok-B');
  check('B บิลเดียวกัน = มีผู้รับแล้ว ไม่เห็นรายการ', b1.j.status === 'taken' && !b1.j.receipt && b1.j.message === 'บิลนี้มีผู้รับไปแล้ว', b1.j);
  check('token ผิด = pending', (await claim('W-WR251210-15-ABC235', 'tok-B')).j.status === 'pending');
  check('mismatch = review', (await claim('W-WR251210-16-MMM234', 'tok-B')).j.status === 'review');

  // rate limit: B พลาดไปแล้ว 2 ครั้ง (taken + pending) → อีก 18 ครั้งถึงเพดาน 20
  for (let i = 0; i < 18; i++) await claim('W-WR251210-99-AAAAAA', 'tok-B');
  check('ลองผิดเกิน 20 ครั้ง/ชม. = limited', (await claim('W-WR251210-16-MMM234', 'tok-B')).j.status === 'limited');

  // LINE webhook
  const hook = async (events, sig) => { const body = JSON.stringify({ events }); return post('/line/webhook', body, { 'X-Line-Signature': sig === undefined ? await sign(SECRET, body) : sig }); };
  check('webhook ลายเซ็นผิด = 401', (await hook([], 'AAAA')).status === 401);
  await post('/member/api/receipts', bill({ receiptId: 'K-KL251210-3-CHT234', branch: 'K', billNo: 'KL251210-3' }), { 'X-Shop-Key': KEY_K });
  const before = replies.length;
  const hr = await hook([
    { type: 'message', replyToken: 'rt1', source: { type: 'user', userId: USERS['tok-A'] }, message: { type: 'text', text: 'ใบเสร็จ K-KL251210-3-CHT234' } },
    { type: 'message', replyToken: 'rt2', source: { type: 'user', userId: USERS['tok-A'] }, message: { type: 'text', text: 'สวัสดีครับ' } },
    { type: 'follow', replyToken: 'rt3', source: { type: 'user', userId: USERS['tok-A'] } }
  ]);
  check('webhook ลายเซ็นถูก = 200', hr.status === 200);
  await sleep(500);
  const got = replies.slice(before);
  const flex = got.find((x) => x.body.replyToken === 'rt1');
  check('โหมดแชท: ตอบ Flex ใบเสร็จ', flex && flex.body.messages[0].type === 'flex' && flex.auth === 'Bearer test-access-token' && JSON.stringify(flex.body).includes('ซีอิ๊วขาว'), got);
  check('ข้อความอื่น: ไม่ตอบ', !got.some((x) => x.body.replyToken === 'rt2'));
  check('follow: ตอบต้อนรับ', got.some((x) => x.body.replyToken === 'rt3'));

  // ---- ยืนยันสมาชิกที่จอลูกค้า → บิลเข้า LINE ----
  const shop = (p, body, key = KEY_W) => post(p, body || {}, { 'X-Shop-Key': key }).then(async (r) => ({ status: r.status, j: await r.json() }));
  const sget = (id, key = KEY_W) => fetch(BASE + '/member/api/sessions/' + id, { headers: { 'X-Shop-Key': key } }).then(async (r) => ({ status: r.status, j: await r.json() }));
  const confirm = (sessionId, idToken, extra = {}) => post('/member/api/sessions/confirm', { sessionId, idToken, ...extra }).then(async (r) => ({ status: r.status, j: await r.json() }));
  check('ขอ session ไม่มี Shop Key = 401', (await post('/member/api/sessions', {})).status === 401);
  const s1 = (await shop('/member/api/sessions', { posId: 'pos1' })).j;
  check('POS ขอ session ได้', /^[A-Z2-9]{10}$/.test(s1.sessionId) && s1.expiresAt > Date.now(), s1);
  check('สถานะ = waiting', (await sget(s1.sessionId)).j.status === 'waiting');
  check('สาขาอื่นดู session ไม่เห็น', (await sget(s1.sessionId, KEY_K)).j.status === 'missing');
  const c0 = await confirm(s1.sessionId, 'tok-A');
  check('สมาชิกใหม่ต้องยินยอมก่อน', c0.j.status === 'need_consent' && c0.j.suggestedName === 'ทดสอบ', c0.j);
  check('ยังไม่ยินยอม = ยังไม่ยืนยัน', (await sget(s1.sessionId)).j.status === 'waiting');
  const c1 = await confirm(s1.sessionId, 'tok-A', { consent: true, nickname: 'พี่เอ' });
  check('ยินยอมแล้ว = ยืนยัน', c1.j.status === 'ok' && c1.j.nickname === 'พี่เอ' && c1.j.oaId === '@testoa', c1.j);
  const st1 = (await sget(s1.sessionId)).j;
  check('POS เห็นชื่อลูกค้า', st1.status === 'confirmed' && st1.nickname === 'พี่เอ', st1);
  check('คนอื่นยืนยัน QR เดียวกัน = taken', (await confirm(s1.sessionId, 'tok-C', { consent: true })).j.status === 'taken');
  check('session ปลอม = expired', (await confirm('ZZZZZZZZZZ', 'tok-A')).j.status === 'expired');
  const pushBefore = pushes.length;
  const rb = (await shop('/member/api/receipts', bill({ receiptId: 'W-WR251210-80-SES234', billNo: 'WR251210-80', sessionId: s1.sessionId }))).j;
  check('บิลพร้อม session → ผูก + ส่งเข้าแชท', rb.member && rb.member.bound && rb.member.pushed && rb.member.nickname === 'พี่เอ', rb);
  const pu = pushes.slice(pushBefore);
  check('push ไปที่ลูกค้า A เป็น Flex ใบเสร็จ', pu.length === 1 && pu[0].body.to === USERS['tok-A'] && pu[0].body.messages[0].type === 'flex' && JSON.stringify(pu[0].body).includes('ซีอิ๊วขาว'), pu);
  check('session ใช้แล้ว', (await sget(s1.sessionId)).j.status === 'used');
  const rb2 = (await shop('/member/api/receipts', bill({ receiptId: 'W-WR251210-81-SES235', billNo: 'WR251210-81', sessionId: s1.sessionId }))).j;
  check('session เดิมใช้กับบิลที่สองไม่ได้', rb2.member && rb2.member.bound === false && pushes.length === pushBefore + 1, rb2);
  // สมาชิกเดิม: ไม่ต้องยินยอมซ้ำ
  const s2 = (await shop('/member/api/sessions', { posId: 'pos1' })).j;
  check('สมาชิกเดิมยืนยันได้ทันที', (await confirm(s2.sessionId, 'tok-A')).j.status === 'ok');
  // ขอ session ใหม่ของเครื่องเดียวกัน → อันเก่าที่ยังไม่ยืนยันถูกยกเลิก
  const s3 = (await shop('/member/api/sessions', { posId: 'pos2' })).j;
  await shop('/member/api/sessions', { posId: 'pos2' });
  check('QR ใหม่ของเครื่องเดียวกันแทนอันเก่า', (await sget(s3.sessionId)).j.status === 'cancelled');
  const s4 = (await shop('/member/api/sessions', { posId: 'pos3' })).j;
  await shop('/member/api/sessions/' + s4.sessionId + '/cancel');
  check('ยกเลิก session', (await confirm(s4.sessionId, 'tok-A')).j.status === 'expired');
  // ลูกค้า C ยังไม่ได้เพิ่มเพื่อน: push ล้ม → คืนโควตา, บิลยังอยู่ในใบเสร็จของฉัน
  const usage0 = (await (await fetch(BASE + '/member/admin/push', { headers: { 'X-Admin-Key': ADMIN } })).json());
  const s5 = (await shop('/member/api/sessions', { posId: 'pos4' })).j;
  await confirm(s5.sessionId, 'tok-C', { consent: true, nickname: 'ซี' });
  const rb5 = (await shop('/member/api/receipts', bill({ receiptId: 'W-WR251210-82-SES236', billNo: 'WR251210-82', sessionId: s5.sessionId }))).j;
  check('push ล้ม (ไม่ใช่เพื่อน) → ผูกแต่ไม่ได้ส่ง', rb5.member.bound && !rb5.member.pushed && rb5.member.pushStatus === 400, rb5);
  const usage1 = (await (await fetch(BASE + '/member/admin/push', { headers: { 'X-Admin-Key': ADMIN } })).json());
  check('push ล้มไม่กินโควตา', usage1.used === usage0.used, [usage0, usage1]);
  // ---- เบอร์โทร: ลูกค้าผูกเบอร์ใน LINE → แคชเชียร์พิมพ์เบอร์ที่เคาน์เตอร์ (ไม่ต้องสแกน QR) ----
  const reg = (idToken, body = {}) => post('/member/api/register', { idToken, ...body }).then(async (r) => ({ status: r.status, j: await r.json() }));
  const byPhone = (phone, posId = 'pos6', key = KEY_W) => shop('/member/api/sessions/by-phone', { posId, phone }, key);
  check('register ID token ปลอม = 401', (await reg('x')).status === 401);
  const ra = await reg('tok-A', { phone: '081-234-5678' });
  check('A ผูกเบอร์ (พิมพ์มีขีด) ได้ + โชว์แบบปิดบัง', ra.j.status === 'ok' && ra.j.hasPhone && ra.j.phoneMasked === '081-xxx-5678' && !JSON.stringify(ra.j).includes('0812345678'), ra.j);
  check('C ใช้เบอร์ซ้ำกับ A = phone_taken', (await reg('tok-C', { phone: '0812345678' })).j.status === 'phone_taken');
  check('เบอร์ผิดรูปแบบ = bad_phone', (await reg('tok-C', { phone: '123' })).j.status === 'bad_phone');
  check('เบอร์ +66 / เลขไทย รับได้ (A เดิม)', (await reg('tok-A', { phone: '+66812345678' })).j.status === 'ok');
  const rd0 = await reg('tok-D');
  check('คนใหม่เปิดหน้าสมาชิก = need_consent', rd0.j.status === 'need_consent', rd0.j);
  const rd1 = await reg('tok-D', { consent: true, nickname: 'ดี', phone: '091 111 2222' });
  check('สมัครผ่านหน้าสมาชิกพร้อมเบอร์ (ไม่ต้องมี QR)', rd1.j.status === 'ok' && rd1.j.hasPhone && rd1.j.nickname === 'ดี', rd1.j);
  check('ไม่มี Shop Key = 401', (await post('/member/api/sessions/by-phone', { phone: '0812345678' })).status === 401);
  check('เบอร์ผิดรูปแบบจาก POS = bad_phone', (await byPhone('12345')).j.status === 'bad_phone');
  check('เบอร์ที่ไม่ได้สมัคร = not_found', (await byPhone('0899999999')).j.status === 'not_found');
  const bp = (await byPhone('081-234-5678')).j;
  check('แคชเชียร์พิมพ์เบอร์ → session ยืนยันแล้ว + ชื่อให้แคชเชียร์เช็ก', bp.status === 'ok' && /^[A-Z2-9]{10}$/.test(bp.sessionId) && bp.nickname === 'พี่เอ', bp);
  check('สถานะ session จากเบอร์ = confirmed', (await sget(bp.sessionId)).j.status === 'confirmed');
  const pbp = pushes.length;
  const rbp = (await shop('/member/api/receipts', bill({ receiptId: 'W-WR251210-84-PHN234', billNo: 'WR251210-84', sessionId: bp.sessionId }))).j;
  check('บิลที่แนบ session จากเบอร์ → ผูก + push เข้า LINE ของ A', rbp.member && rbp.member.bound && rbp.member.pushed && pushes.length === pbp + 1 && pushes[pushes.length - 1].body.to === USERS['tok-A'], rbp);
  const bq = (await byPhone('0911112222', 'pos7')).j;
  check('สมาชิกที่สมัครผ่านหน้าสมาชิกก็ค้นด้วยเบอร์เจอ', bq.status === 'ok' && bq.nickname === 'ดี', bq);
  const bq2 = (await byPhone('0812345678', 'pos7')).j;
  check('พิมพ์เบอร์ใหม่ที่เครื่องเดิม → แทนคนเดิมที่ยังไม่ถูกใช้', bq2.status === 'ok' && (await sget(bq.sessionId)).j.status === 'cancelled', bq2);
  const sq = (await shop('/member/api/sessions', { posId: 'pos8' })).j;
  const bq3 = (await byPhone('0911112222', 'pos8')).j;
  check('พิมพ์เบอร์ตอน QR รออยู่ → QR เดิมถูกยกเลิก', bq3.status === 'ok' && (await sget(sq.sessionId)).j.status === 'cancelled', bq3);
  check('สาขา K ใช้เบอร์ของลูกค้าเดียวกันได้ (สมาชิกใช้ร่วมกัน)', (await byPhone('0911112222', 'k1', KEY_K)).j.status === 'ok');
  // ยืนยัน QR ครั้งแรกพร้อมเบอร์ (ผ่านฟอร์มสมัครบนจอ)
  const sE = (await shop('/member/api/sessions', { posId: 'pos9' })).j;
  check('ยืนยัน QR + เบอร์ซ้ำกับคนอื่น = phone_taken (ยังไม่สร้างสมาชิก)', (await confirm(sE.sessionId, 'tok-E', { consent: true, nickname: 'อี', phone: '0812345678' })).j.status === 'phone_taken');
  // ค้นเบอร์ไม่เจอบ่อยเกิน → limited (กันไล่เดาเบอร์) — อยู่ท้ายสุดของส่วนนี้ เพราะจะล็อกการค้นของสาขา W ทั้งชั่วโมง
  let lim = null;
  for (let i = 0; i < 45; i++) { const r = (await byPhone('0888' + String(100000 + i).slice(-6), 'pos10')).j; if (r.status === 'limited') { lim = i; break; } }
  check('ค้นไม่เจอเกิน 40 ครั้ง/ชม. = limited', lim !== null && lim >= 38 && lim <= 42, lim);
  check('limited แล้วเบอร์ที่มีจริงก็ค้นไม่ได้ชั่วคราว', (await byPhone('0812345678', 'pos10')).j.status === 'limited');

  // เพดานโควตา
  check('แอดมิน key ผิด = 401', (await fetch(BASE + '/member/admin/push', { headers: { 'X-Admin-Key': 'nope' } })).status === 401);
  const capSet = await (await post('/member/admin/push', { cap: usage1.used }, { 'X-Admin-Key': ADMIN })).json();
  check('ตั้งเพดาน = ใช้ไปแล้ว', capSet.cap === usage1.used, capSet);
  const s6 = (await shop('/member/api/sessions', { posId: 'pos5' })).j;
  await confirm(s6.sessionId, 'tok-A');
  const pb6 = pushes.length;
  const rb6 = (await shop('/member/api/receipts', bill({ receiptId: 'W-WR251210-83-SES237', billNo: 'WR251210-83', sessionId: s6.sessionId }))).j;
  check('เกินเพดาน → ไม่ส่ง แต่ผูกบิลไว้', rb6.member.bound && !rb6.member.pushed && rb6.member.reason === 'quota' && pushes.length === pb6, rb6);
  // ใบเสร็จของฉัน
  const mine = await (await post('/member/api/my-receipts', { idToken: 'tok-A' })).json();
  const ids = (mine.receipts || []).map((r) => r.receiptId);
  check('ใบเสร็จของฉัน (A) มีบิลที่ส่ง + บิลที่เกินโควตา', mine.member && mine.member.nickname === 'พี่เอ' && ids.includes('W-WR251210-80-SES234') && ids.includes('W-WR251210-83-SES237') && !ids.includes('W-WR251210-82-SES236'), mine);
  check('ใบเสร็จของฉัน ID token ปลอม = 401', (await post('/member/api/my-receipts', { idToken: 'x' })).status === 401);
  const own = await claim('W-WR251210-83-SES237', 'tok-A');
  check('เปิดใบเสร็จที่ผูกจากจอได้', own.j.status === 'claimed' && own.j.receipt.total === 150, own.j);

  // หน้า LIFF
  const page = await fetch(BASE + '/member/liff/r?id=x');
  const html = await page.text();
  check('หน้า LIFF', page.ok && html.includes('1234567890-TestLiff') && html.includes('static.line-scdn.net/liff'));
  check('หน้า LIFF มีหน้า "สมาชิก" (เบอร์โทร)', html.includes("r.name === 'me'") && html.includes('/member/api/register') && html.includes('type="tel"'));
  check('path อื่น = 404', (await fetch(BASE + '/nope')).status === 404);

  // ---- ใบเสร็จแบบรูป ----
  const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(400 * 1024, 7)]); // ใหญ่กว่าเพดาน body เดิม (256 KB)
  await post('/member/admin/push', { cap: 1000 }, { 'X-Admin-Key': ADMIN });
  const si = (await shop('/member/api/sessions', { posId: 'img1' })).j;
  await confirm(si.sessionId, 'tok-A');
  const imgBill = { kind: 'image', receiptId: 'W-IMG-AAAA1111BBBB2222-ABC234', branch: 'W', billNo: 'IMG-AAAA1111BBBB2222', issuedAt: Date.now(), image: PNG.toString('base64'), sessionId: si.sessionId };
  const pbi = pushes.length;
  const ri = (await shop('/member/api/receipts', imgBill)).j;
  check('บิลรูป → ผูก + push', ri.member && ri.member.bound && ri.member.pushed && pushes.length === pbi + 1, ri);
  const msg = pushes[pushes.length - 1].body.messages[0];
  check('push เป็นข้อความรูป', msg.type === 'image' && /\/member\/img\/[A-Z2-9]{24}\.png$/.test(msg.originalContentUrl) && msg.previewImageUrl === msg.originalContentUrl, msg);
  const imgPath = new URL(msg.originalContentUrl || BASE).pathname;
  const got1 = await fetch(BASE + imgPath);
  check('เปิดรูปได้ ไบต์ตรง', got1.status === 200 && got1.headers.get('content-type') === 'image/png' && Buffer.from(await got1.arrayBuffer()).equals(PNG), got1.status);
  check('คีย์มั่ว = 404', (await fetch(BASE + '/member/img/' + 'A'.repeat(24) + '.png')).status === 404);
  const ri2 = (await shop('/member/api/receipts', imgBill)).j;
  check('ส่งซ้ำ (outbox) = ใบเดิม ไม่ push ซ้ำ รูปยังอยู่', ri2.existing === true && pushes.length === pbi + 1 && (await fetch(BASE + imgPath)).status === 200, ri2);
  const ri3 = (await shop('/member/api/receipts', { ...imgBill, receiptId: 'W-IMG-CCCC-ABC234', billNo: 'IMG-CCCC', sessionId: 'ZZZZZZZZZZ' })).j;
  check('session ใช้ไม่ได้ → ไม่ผูก ไม่ push', ri3.member && ri3.member.bound === false && pushes.length === pbi + 1, ri3);
  // บิลเดิมที่ครั้งแรกผูกไม่ได้ (รูปถูกลบ) ส่งมาใหม่พร้อมการยืนยันที่ใช้ได้ → ต้องได้รูป ไม่ใช่ "หมดอายุ"
  const si2 = (await shop('/member/api/sessions', { posId: 'img2' })).j;
  await confirm(si2.sessionId, 'tok-A');
  const ri4 = (await shop('/member/api/receipts', { ...imgBill, receiptId: 'W-IMG-CCCC-DEF234', billNo: 'IMG-CCCC', sessionId: si2.sessionId })).j;
  const msg4 = pushes[pushes.length - 1].body.messages[0];
  check('บิลเดิมผูกได้ครั้งที่สอง → push เป็นรูปและเปิดได้', ri4.member && ri4.member.bound && msg4.type === 'image' && (await fetch(BASE + new URL(msg4.originalContentUrl).pathname)).status === 200, msg4);
  const ci = await claim(imgBill.receiptId, 'tok-A');
  check('เจ้าของเปิดใบเสร็จรูปได้', ci.j.status === 'claimed' && ci.j.receipt.kind === 'image' && ci.j.receipt.imageKey && ci.j.receipt.total === null, ci.j);
  check('คนอื่น = taken', (await claim(imgBill.receiptId, 'tok-D')).j.status === 'taken');
  const mine2 = await (await post('/member/api/my-receipts', { idToken: 'tok-A' })).json();
  const mi = (mine2.receipts || []).find((r) => r.receiptId === imgBill.receiptId);
  check('ใบเสร็จของฉันมีบิลรูป (ไม่มียอด)', mi && mi.image === true && mi.total === null && !mi.review, mine2);
  check('body ใหญ่ที่เส้นทางอื่น = 413', (await post('/member/api/claim', { x: 'a'.repeat(300 * 1024) })).status === 413);
  check('หน้า LIFF รองรับใบเสร็จรูป', html.includes('/member/img/') && html.includes('ดูรูป'));
} catch (e) {
  failed++; console.log('FAIL', e && e.stack);
} finally {
  stop();
  try { fs.rmSync(persist, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);

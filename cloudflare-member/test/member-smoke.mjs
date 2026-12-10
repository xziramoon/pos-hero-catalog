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
const USERS = { 'tok-A': 'U' + 'a'.repeat(32), 'tok-B': 'U' + 'b'.repeat(32) };
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  → ' + JSON.stringify(detail).slice(0, 400))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ทุกคำขอมีเวลาจำกัด — เทสต์ต้องไม่ค้าง
const fetch = (url, o = {}) => globalThis.fetch(url, { signal: AbortSignal.timeout(15000), ...o });

// ---- LINE ปลอม ----
const replies = [];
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
    if (req.url === '/v2/bot/message/reply') { replies.push({ auth: req.headers.authorization, body: JSON.parse(body) }); res.writeHead(200); res.end('{}'); return; }
    res.writeHead(404); res.end();
  });
});
await new Promise((r) => line.listen(LINE_PORT, '127.0.0.1', r));

// ---- wrangler dev ----
const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'member-smoke-'));
const vars = { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 'test-access-token', LINE_LOGIN_CHANNEL_ID: CHANNEL, LIFF_ID: '1234567890-TestLiff', SHOP_KEY_W: KEY_W, SHOP_KEY_K: KEY_K, LINE_API_BASE: `http://127.0.0.1:${LINE_PORT}` };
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

  // หน้า LIFF
  const page = await fetch(BASE + '/member/liff/r?id=x');
  const html = await page.text();
  check('หน้า LIFF', page.ok && html.includes('1234567890-TestLiff') && html.includes('static.line-scdn.net/liff'));
  check('path อื่น = 404', (await fetch(BASE + '/nope')).status === 404);
} catch (e) {
  failed++; console.log('FAIL', e && e.stack);
} finally {
  stop();
  try { fs.rmSync(persist, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);

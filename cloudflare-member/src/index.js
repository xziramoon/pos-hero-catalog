// Worker ระบบสมาชิก อึ้งลักเส็ง บน LINE OA — แยกจาก cloudflare-inbox (ระบบรับเงิน) โดยตั้งใจ
// deploy ตัวนี้ไม่แตะ Inbox เลย ถ้าตัวนี้พัง ระบบรับเงินยังทำงานปกติ
//
//   GET  /health
//   POST /member/api/receipts   header X-Shop-Key   POS Hero ส่งบิล → { receiptId, existing }
//                               (มี sessionId = ลูกค้ายืนยันที่จอแล้ว → ผูกบิล + ส่งเข้าแชท)
//   POST /member/api/sessions            X-Shop-Key  POS ขอ QR ยืนยันสมาชิกบนจอลูกค้า
//   GET  /member/api/sessions/:id        X-Shop-Key  POS ถามว่าลูกค้ายืนยันหรือยัง
//   POST /member/api/sessions/:id/cancel X-Shop-Key
//   POST /member/api/sessions/by-phone   X-Shop-Key  { posId, phone } แคชเชียร์พิมพ์เบอร์ลูกค้า → ผูกบิลเหมือนสแกน QR
//   POST /member/api/sessions/confirm    { sessionId, idToken, consent, nickname, phone }  หน้า LIFF
//   POST /member/api/register            { idToken, consent, nickname, phone }  หน้า LIFF "สมาชิก" (สมัคร/ใส่เบอร์)
//   POST /member/api/claim      { receiptId, idToken }  หน้า LIFF รับใบเสร็จ
//   POST /member/api/my-receipts { idToken, before }    หน้า LIFF ใบเสร็จของฉัน
//   GET/POST /member/admin/push  X-Admin-Key  ดู/ตั้งเพดานส่งเข้าแชทต่อเดือน
//   POST /line/webhook          LINE (ตรวจ X-Line-Signature)
//   GET  /member/liff/*         หน้า LIFF
//   GET  /member/img/<key>.png  รูปใบเสร็จ (คีย์สุ่ม 24 ตัว — LINE ต้องดึงได้โดยไม่ login)
//
// Secrets (wrangler secret put … ห้ามอยู่ใน repo):
//   LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN, LINE_LOGIN_CHANNEL_ID, LIFF_ID, SHOP_KEY_W, SHOP_KEY_K, ADMIN_KEY
//   OA_ID (ไม่ลับ ไม่บังคับ: ใช้ทำปุ่ม "เพิ่มเพื่อน")
import { Member } from './member-do.js';
import { validateReceipt, parseReceiptId, parseChatCommand, CLAIM_MESSAGES, CONFIRM_MESSAGES, BRANCHES, SESSION_ID_RE } from './core.js';
import { verifySignature, verifyIdToken, reply, push } from './line.js';
import { receiptMessage } from './flex.js';
import { liffPage } from './liff-page.js';

export { Member };

const MAX_BODY = 256 * 1024;
const MAX_RECEIPT_BODY = 1024 * 1024; // บิลรูปแนบ PNG (base64) มาด้วย
const json = (data, status = 200, extra) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }
});
const err = (status, error, message) => json({ error, message }, status);

function store(env) { return env.MEMBER.get(env.MEMBER.idFromName('ueng-lak-seng')); }
async function rpc(env, op, args) {
  const res = await store(env).fetch('https://member/rpc', { method: 'POST', body: JSON.stringify({ op, args }) });
  if (!res.ok) throw new Error('rpc ' + op + ' ' + res.status);
  return res.json();
}

async function readBody(request, max = MAX_BODY) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > max) return { tooBig: true };
  const text = await request.text();
  if (text.length > max) return { tooBig: true };
  return { text };
}

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(x, y);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// Shop Key แยกต่อสาขา → คืนรหัสสาขาของ key นี้ หรือ null
function branchForKey(env, key) {
  for (const b of Object.keys(BRANCHES)) {
    const k = env['SHOP_KEY_' + b];
    if (k && k.length >= 24 && sameSecret(key, k)) return b;
  }
  return null;
}

function liffUrlFor(env, receiptId) {
  return env.LIFF_ID ? `https://liff.line.me/${env.LIFF_ID}/r?id=${encodeURIComponent(receiptId)}` : null;
}

// ---- POS Hero ส่งบิล ----
async function postReceipt(request, env) {
  const keyBranch = branchForKey(env, request.headers.get('X-Shop-Key') || '');
  if (!keyBranch) return err(401, 'bad_shop_key', 'Shop Key ไม่ถูกต้อง');
  const body = await readBody(request, MAX_RECEIPT_BODY);
  if (body.tooBig) return err(413, 'too_big', 'บิลใหญ่เกิน');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ใช่ JSON'); }
  const v = validateReceipt(p, { keyBranch, now: Date.now() });
  if (!v.ok) return err(400, v.error, 'ข้อมูลบิลไม่ถูกต้อง');
  const out = await rpc(env, 'putReceipt', v.receipt);
  // ลูกค้ายืนยันที่จอแล้ว → ส่งใบเสร็จเข้าแชท (จองโควตาไว้แล้วใน DO; ส่งไม่สำเร็จ = คืนโควตา)
  let member = null;
  if (out.member && out.member.bound) {
    let pushed = false, pushStatus = null;
    if (out.member.push && out.member.receipt) {
      const r = await push(env, out.member.userId, [receiptMessage(out.member.receipt, { origin: new URL(request.url).origin, liffUrl: liffUrlFor(env, out.member.receipt.receiptId) })]);
      pushed = r.ok; pushStatus = r.status;
      if (!r.ok) await rpc(env, 'releasePush', {}).catch(() => {});
    }
    member = { bound: true, nickname: out.member.nickname, pushed, pushStatus, reason: pushed ? null : (out.member.reason || 'push_failed') };
  } else if (out.member) member = { bound: false, reason: out.member.reason };
  return json({ ok: true, receiptId: out.receiptId, existing: out.existing, mismatch: out.mismatch, member });
}

// ---- POS Hero: session ยืนยันสมาชิกที่จอลูกค้า ----
async function sessionRoute(request, env, path) {
  const branch = branchForKey(env, request.headers.get('X-Shop-Key') || '');
  if (!branch) return err(401, 'bad_shop_key', 'Shop Key ไม่ถูกต้อง');
  if (path === '/member/api/sessions' && request.method === 'POST') {
    const body = await readBody(request);
    let p = {}; try { p = body.text ? JSON.parse(body.text) : {}; } catch (e) { p = {}; }
    const posId = typeof p.posId === 'string' ? p.posId.slice(0, 40) : null;
    return json(await rpc(env, 'createSession', { branch, posId }));
  }
  if (path === '/member/api/sessions/by-phone' && request.method === 'POST') {
    const body = await readBody(request);
    let p = {}; try { p = body.text ? JSON.parse(body.text) : {}; } catch (e) { p = {}; }
    const posId = typeof p.posId === 'string' ? p.posId.slice(0, 40) : null;
    return json(await rpc(env, 'sessionByPhone', { branch, posId, phone: typeof p.phone === 'string' ? p.phone.slice(0, 30) : '' }));
  }
  const m = path.match(/^\/member\/api\/sessions\/([A-Z2-9]{10})(\/cancel)?$/);
  if (!m) return err(404, 'not_found', '');
  if (m[2] && request.method === 'POST') return json(await rpc(env, 'cancelSession', { sessionId: m[1], branch }));
  if (!m[2] && request.method === 'GET') return json(await rpc(env, 'sessionStatus', { sessionId: m[1], branch }));
  return err(405, 'method', '');
}

// ---- หน้า LIFF: ลูกค้ายืนยันที่จอลูกค้า ----
async function postConfirm(request, env) {
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', '');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ถูกต้อง'); }
  const user = await verifyIdToken(env, p && p.idToken);
  if (!user) return err(401, 'bad_id_token', 'เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่');
  const sessionId = String(p.sessionId || '').trim().toUpperCase();
  if (!SESSION_ID_RE.test(sessionId)) return json({ status: 'expired', message: CONFIRM_MESSAGES.expired });
  const out = await rpc(env, 'confirmSession', {
    sessionId, userId: user.userId, lineName: user.name, consent: p.consent === true,
    nickname: typeof p.nickname === 'string' ? p.nickname : '', phone: typeof p.phone === 'string' ? p.phone.slice(0, 30) : '',
    ip: request.headers.get('CF-Connecting-IP') || ''
  });
  return json({ ...out, message: CONFIRM_MESSAGES[out.status] || CLAIM_MESSAGES[out.status] || null, oaId: env.OA_ID || null });
}

// ---- หน้า LIFF "สมาชิก": สมัคร / ใส่เบอร์โทร (ไม่ต้องมี QR) ----
async function postRegister(request, env) {
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', '');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ถูกต้อง'); }
  const user = await verifyIdToken(env, p && p.idToken);
  if (!user) return err(401, 'bad_id_token', 'เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่');
  const out = await rpc(env, 'registerMember', {
    userId: user.userId, lineName: user.name, consent: p.consent === true,
    nickname: typeof p.nickname === 'string' ? p.nickname : '', phone: typeof p.phone === 'string' ? p.phone.slice(0, 30) : '',
    ip: request.headers.get('CF-Connecting-IP') || ''
  });
  return json({ ...out, message: CONFIRM_MESSAGES[out.status] || null, oaId: env.OA_ID || null });
}

async function postMyReceipts(request, env) {
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', '');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ถูกต้อง'); }
  const user = await verifyIdToken(env, p && p.idToken);
  if (!user) return err(401, 'bad_id_token', 'เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่');
  return json(await rpc(env, 'myReceipts', { userId: user.userId, before: p.before, limit: p.limit }));
}

// ---- แอดมิน: เพดานส่งเข้าแชท ----
async function adminPush(request, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 24 || !sameSecret(request.headers.get('X-Admin-Key') || '', env.ADMIN_KEY)) return err(401, 'bad_admin_key', '');
  if (request.method === 'POST') {
    let p; try { p = JSON.parse((await readBody(request)).text); } catch (e) { return err(400, 'bad_json', ''); }
    const cap = Number(p && p.cap);
    if (!Number.isInteger(cap) || cap < 0 || cap > 1000000) return err(400, 'bad_cap', '');
    await rpc(env, 'setSetting', { key: 'pushMonthlyCap', value: cap });
  }
  return json(await rpc(env, 'pushUsage', {}));
}

// ---- หน้า LIFF รับใบเสร็จ ----
async function postClaim(request, env) {
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', 'ข้อมูลใหญ่เกิน');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ถูกต้อง'); }
  const user = await verifyIdToken(env, p && p.idToken);
  if (!user) return err(401, 'bad_id_token', 'เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่');
  const id = parseReceiptId(p.receiptId);
  if (!id) return json({ status: 'pending', message: CLAIM_MESSAGES.pending });
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const out = await rpc(env, 'claim', { receiptId: id.receiptId, userId: user.userId, ip });
  return json({ ...out, message: CLAIM_MESSAGES[out.status] || null });
}

// ---- รูปใบเสร็จ ----
async function getImage(env, key) {
  const out = await rpc(env, 'image', { key });
  if (!out.png) return err(404, 'not_found', 'ไม่พบรูปใบเสร็จ');
  const bytes = Uint8Array.from(atob(out.png), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}

// ---- LINE webhook ----
async function handleEvent(env, ev, origin) {
  if (ev.type === 'follow') {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'ขอบคุณที่เพิ่มเพื่อน อึ้งลักเส็ง 黄六盛 🙏\nตอนจ่ายเงินที่ร้าน สแกน QR บนจอลูกค้า หรือบอกเบอร์โทรกับพนักงาน ใบเสร็จจะเข้าแชทนี้เลย' }]);
  }
  if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return null;
  const userId = ev.source && ev.source.type === 'user' ? ev.source.userId : null;
  if (!userId) return null;
  const id = parseChatCommand(ev.message.text);
  if (!id) return null; // ข้อความอื่น: ไม่ตอบ ให้แอดมินตอบเองใน LINE OA Manager
  const out = await rpc(env, 'claim', { receiptId: id.receiptId, userId, ip: '' });
  if (out.status === 'claimed') return reply(env, ev.replyToken, [receiptMessage(out.receipt, { origin, liffUrl: liffUrlFor(env, out.receipt.receiptId) })]);
  return reply(env, ev.replyToken, [{ type: 'text', text: CLAIM_MESSAGES[out.status] || 'ไม่พบใบเสร็จ' }]);
}

async function postWebhook(request, env, ctx) {
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', '');
  const ok = await verifySignature(env.LINE_CHANNEL_SECRET, body.text, request.headers.get('X-Line-Signature') || '');
  if (!ok) return err(401, 'bad_signature', '');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', ''); }
  const events = Array.isArray(p.events) ? p.events.slice(0, 20) : [];
  // ตอบ LINE 200 ทันที แล้วจัดการ event ต่อเบื้องหลัง (LINE รอไม่นาน)
  const work = Promise.all(events.map((ev) => handleEvent(env, ev, new URL(request.url).origin).catch((e) => console.warn('[member] event failed', e && e.message))));
  if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
  return json({ ok: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/' || path === '/health') return json({ ok: true, name: 'POS Hero member' });
      if (path === '/line/webhook' && request.method === 'POST') return postWebhook(request, env, ctx);
      if (path === '/member/api/receipts' && request.method === 'POST') return postReceipt(request, env);
      if (path === '/member/api/claim' && request.method === 'POST') return postClaim(request, env);
      if (path === '/member/api/sessions/confirm' && request.method === 'POST') return postConfirm(request, env);
      if (path === '/member/api/register' && request.method === 'POST') return postRegister(request, env);
      if (path === '/member/api/sessions' || path.startsWith('/member/api/sessions/')) return sessionRoute(request, env, path);
      if (path === '/member/api/my-receipts' && request.method === 'POST') return postMyReceipts(request, env);
      if (path === '/member/admin/push') return adminPush(request, env);
      const img = request.method === 'GET' && path.match(/^\/member\/img\/([A-Z2-9]{24})\.png$/);
      if (img) return getImage(env, img[1]);
      if ((path === '/member/liff' || path.startsWith('/member/liff/')) && request.method === 'GET') {
        return new Response(liffPage({ liffId: env.LIFF_ID || '' }), {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
        });
      }
      return err(404, 'not_found', 'ไม่พบหน้านี้');
    } catch (e) {
      console.error('[member] error', e && e.stack);
      return err(500, 'server_error', 'เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง');
    }
  }
};

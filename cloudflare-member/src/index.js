// Worker ระบบสมาชิก อึ้งลักเส็ง บน LINE OA — แยกจาก cloudflare-inbox (ระบบรับเงิน) โดยตั้งใจ
// deploy ตัวนี้ไม่แตะ Inbox เลย ถ้าตัวนี้พัง ระบบรับเงินยังทำงานปกติ
//
//   GET  /health
//   POST /member/api/receipts   header X-Shop-Key   POS Hero ส่งบิล → { receiptId, existing }
//   POST /member/api/claim      { receiptId, idToken }  หน้า LIFF รับใบเสร็จ
//   POST /line/webhook          LINE (ตรวจ X-Line-Signature)
//   GET  /member/liff/*         หน้า LIFF
//
// Secrets (wrangler secret put … ห้ามอยู่ใน repo):
//   LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN, LINE_LOGIN_CHANNEL_ID, LIFF_ID, SHOP_KEY_W, SHOP_KEY_K
import { Member } from './member-do.js';
import { validateReceipt, parseReceiptId, parseChatCommand, CLAIM_MESSAGES, BRANCHES } from './core.js';
import { verifySignature, verifyIdToken, reply } from './line.js';
import { receiptFlex } from './flex.js';
import { liffPage } from './liff-page.js';

export { Member };

const MAX_BODY = 256 * 1024;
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

async function readBody(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return { tooBig: true };
  const text = await request.text();
  if (text.length > MAX_BODY) return { tooBig: true };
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
  const body = await readBody(request);
  if (body.tooBig) return err(413, 'too_big', 'บิลใหญ่เกิน');
  let p; try { p = JSON.parse(body.text); } catch (e) { return err(400, 'bad_json', 'ข้อมูลไม่ใช่ JSON'); }
  const v = validateReceipt(p, { keyBranch, now: Date.now() });
  if (!v.ok) return err(400, v.error, 'ข้อมูลบิลไม่ถูกต้อง');
  const out = await rpc(env, 'putReceipt', v.receipt);
  return json({ ok: true, ...out });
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

// ---- LINE webhook ----
async function handleEvent(env, ev) {
  if (ev.type === 'follow') {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'ขอบคุณที่เพิ่มเพื่อน อึ้งลักเส็ง 黄六盛 🙏\nสแกน QR ท้ายใบเสร็จเพื่อรับใบเสร็จในมือถือได้เลย' }]);
  }
  if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return null;
  const userId = ev.source && ev.source.type === 'user' ? ev.source.userId : null;
  if (!userId) return null;
  const id = parseChatCommand(ev.message.text);
  if (!id) return null; // ข้อความอื่น: ไม่ตอบ ให้แอดมินตอบเองใน LINE OA Manager
  const out = await rpc(env, 'claim', { receiptId: id.receiptId, userId, ip: '' });
  if (out.status === 'claimed') return reply(env, ev.replyToken, [receiptFlex(out.receipt, { liffUrl: liffUrlFor(env, out.receipt.receiptId) })]);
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
  const work = Promise.all(events.map((ev) => handleEvent(env, ev).catch((e) => console.warn('[member] event failed', e && e.message))));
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

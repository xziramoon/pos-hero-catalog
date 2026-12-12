// LINE: ตรวจลายเซ็น webhook, ตรวจ ID token จาก LIFF, Reply/Push API
// LINE_API_BASE ใช้ตอนทดสอบเท่านั้น (ชี้ไป fake server บนเครื่อง) — ค่าอื่นนอกจาก http://127.0.0.1 ถูกเมิน

const DEFAULT_API = 'https://api.line.me';

export function apiBase(env) {
  const b = env.LINE_API_BASE;
  return typeof b === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : DEFAULT_API;
}

function b64ToBytes(b64) {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (e) { return null; }
}

// X-Line-Signature = base64(HMAC-SHA256(channelSecret, rawBody)) — ใช้ crypto.subtle.verify (เทียบแบบเวลาคงที่)
export async function verifySignature(secret, rawBody, signature) {
  if (!secret || !signature) return false;
  const sig = b64ToBytes(signature);
  if (!sig || sig.length !== 32) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, sig, enc.encode(rawBody));
}

export async function sign(secret, rawBody) { // ใช้ในเทสต์
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  return btoa(String.fromCharCode(...mac));
}

// ตรวจ ID token กับ LINE → { userId, name } หรือ null — ห้ามเชื่อ userId ที่หน้าเว็บส่งมาเอง
export async function verifyIdToken(env, idToken) {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 4096 || !env.LINE_LOGIN_CHANNEL_ID) return null;
  const res = await fetch(apiBase(env) + '/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: String(env.LINE_LOGIN_CHANNEL_ID) })
  });
  if (!res.ok) return null;
  const j = await res.json().catch(() => null);
  if (!j || typeof j.sub !== 'string' || !/^U[0-9a-f]{32}$/.test(j.sub)) return null;
  if (String(j.aud) !== String(env.LINE_LOGIN_CHANNEL_ID)) return null;
  if (j.exp && j.exp * 1000 < Date.now()) return null;
  return { userId: j.sub, name: typeof j.name === 'string' ? j.name.slice(0, 60) : '' };
}

// Reply API (ไม่นับโควตา) — พลาดแค่ log ไม่ throw
export async function reply(env, replyToken, messages) {
  if (!replyToken || !env.LINE_CHANNEL_ACCESS_TOKEN) return false;
  try {
    const res = await fetch(apiBase(env) + '/v2/bot/message/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN },
      body: JSON.stringify({ replyToken, messages: messages.slice(0, 5) })
    });
    if (!res.ok) console.warn('[member] reply failed', res.status, (await res.text()).slice(0, 200));
    return res.ok;
  } catch (e) { console.warn('[member] reply error', e && e.message); return false; }
}

// Push API (นับโควตา) → { ok, status } — 400/403 มักเป็นลูกค้ายังไม่ได้เพิ่มเพื่อน/บล็อก OA
export async function push(env, to, messages) {
  if (!to || !env.LINE_CHANNEL_ACCESS_TOKEN) return { ok: false, status: 0 };
  try {
    const res = await fetch(apiBase(env) + '/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN },
      body: JSON.stringify({ to, messages: messages.slice(0, 5) })
    });
    if (!res.ok) console.warn('[member] push failed', res.status, (await res.text()).slice(0, 200));
    return { ok: res.ok, status: res.status };
  } catch (e) { console.warn('[member] push error', e && e.message); return { ok: false, status: 0 }; }
}

// โฆษณาจอลูกค้าบน Cloudflare: Durable Object `Ads` (SQLite: token + manifest + รายการไฟล์) + R2 (ตัวไฟล์)
// ให้เคาน์เตอร์ทุกเครื่องดึงคลิป/รูป + ads.json ชุดเดียวกันจากที่เดียว (ดู docs/cloud-ads.md)
//
//   GET    /ads/{key}/health
//   POST   /ads/{key}/init              header X-Ads-Write: <token>  (ครั้งแรกเท่านั้น ไม่งั้น 409)
//   GET    /ads/{key}/manifest          {rev, items, files:{name:{size,sha256}}}   ETag = rev (ส่ง If-None-Match ได้)
//   PUT    /ads/{key}/manifest          needs write token; {items:[...]}  ไฟล์ที่อ้างต้องอัปโหลดไว้ก่อน
//   PUT    /ads/{key}/file/{name}       needs write token; headers Content-Length + X-Sha256 (hex ของไฟล์)
//   GET    /ads/{key}/file/{name}       รองรับ Range
//   DELETE /ads/{key}/file/{name}       needs write token (ตัดรายการที่อ้างไฟล์นี้ออกจาก manifest ด้วย)
//
// คอมที่ร้านถือแค่ Ads Key (อ่านอย่างเดียว) ส่วน write token อยู่เฉพาะเครื่องที่อัปโหลด

const KEY_RE = /^\/ads\/([A-Za-z0-9_-]{32,128})(\/.*)?$/;
const FILE_RE = /^\/file\/(.+)$/;
const NAME_MAX = 150;
const MAX_FILE = 50 * 1024 * 1024;          // ต่อไฟล์ (ตรงกับเพดานที่เอกสารโฆษณาแนะนำไว้ ≤ 20MB พร้อมเผื่อ)
const MAX_TOTAL = 1024 * 1024 * 1024;       // รวมต่อ key
const MAX_ITEMS = 50;                       // ตรงกับ AD_MAX_ITEMS ฝั่งเคาน์เตอร์
const MAX_BODY = 64 * 1024;
const SCREENS = ['idle', 'items'];
const TYPES = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm'
};

const json = (data, status = 200, extra) => new Response(JSON.stringify(data), {
  status,
  headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra)
});
const err = (status, error, message, extra) => json(Object.assign({ error, message }, extra), status);

async function sha256Hex(input) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ชื่อไฟล์: ชื่อล้วน ไม่มี / \ ไม่ขึ้นต้นด้วยจุด นามสกุลที่อนุญาต (กฎเดียวกับ adName ฝั่งเคาน์เตอร์)
export function adName(n) {
  if (typeof n !== 'string' || !n || n.length > NAME_MAX) return null;
  if (/[\\/\u0000-\u001f]/.test(n) || n.charAt(0) === '.' || n.indexOf('..') >= 0) return null;
  const dot = n.lastIndexOf('.');
  const ext = dot < 0 ? '' : n.slice(dot).toLowerCase();
  return TYPES[ext] ? n : null;
}

// ทำความสะอาดรายการโฆษณา เก็บเฉพาะฟิลด์ที่หน้าจอลูกค้ารู้จัก
export function cleanItems(items) {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || !adName(it.file)) return null;
    const o = { file: it.file };
    if (it.seconds !== undefined) {
      const s = Number(it.seconds);
      if (!(s >= 3 && s <= 300)) return null;
      o.seconds = s;
    }
    if (it.screens !== undefined) {
      if (!Array.isArray(it.screens) || !it.screens.every(x => SCREENS.indexOf(x) >= 0)) return null;
      o.screens = it.screens;
    }
    if (it.sound !== undefined) {
      if (typeof it.sound !== 'boolean') return null;
      o.sound = it.sound;
    }
    for (const k of ['start', 'end']) {
      if (it[k] !== undefined) {
        if (typeof it[k] !== 'string' || it[k].length > 32 || isNaN(Date.parse(it[k]))) return null;
        o[k] = it[k];
      }
    }
    if (it.hours !== undefined) {
      if (typeof it.hours !== 'string' || !/^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/.test(it.hours)) return null;
      o.hours = it.hours;
    }
    out.push(o);
  }
  return out;
}

// เรียกจาก index.js ก่อนส่งต่อ inbox คืน Response หรือ null ถ้าไม่ใช่ path /ads
export async function handleAdsRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/ads' && !url.pathname.startsWith('/ads/')) return null;
  const m = url.pathname.match(KEY_RE);
  if (!m) return err(400, 'invalid_key', 'Ads Key ต้องยาว 32-128 ตัว ใช้ A-Z a-z 0-9 _ - เท่านั้น');
  if (!env.ADS) return err(500, 'not_configured', 'Worker ยังไม่ได้ผูก Durable Object ADS');
  return env.ADS.get(env.ADS.idFromName(m[1])).fetch(request);
}

export class Ads {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, size INTEGER, sha256 TEXT, updated_at INTEGER)');
  }

  kvGet(k) {
    const row = this.sql.exec('SELECT v FROM kv WHERE k = ?', k).toArray()[0];
    return row ? row.v : null;
  }
  kvSet(k, v) { this.sql.exec('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, String(v)); }
  rev() { return Number(this.kvGet('rev')) || 0; }
  bump() { const r = this.rev() + 1; this.kvSet('rev', r); return r; }
  items() { const v = this.kvGet('items'); return v ? JSON.parse(v) : []; }
  files() {
    const out = {};
    for (const r of this.sql.exec('SELECT name, size, sha256 FROM files ORDER BY name').toArray()) out[r.name] = { size: r.size, sha256: r.sha256 };
    return out;
  }
  totalSize(except) {
    return this.sql.exec('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE name != ?', except || '').one().n;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const m = url.pathname.match(KEY_RE);
    const key = m[1];
    const rest = m[2] || '/';
    try {
      const res = await this.route(request, key, rest);
      await this.drain(request);
      return res;
    } catch (e) {
      console.log(JSON.stringify({ level: 'error', where: 'ads', message: String((e && e.stack) || e) }));
      await this.drain(request);
      return err(500, 'internal', 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์ ลองใหม่อีกครั้ง');
    }
  }

  // ตอบก่อนอ่าน body จนหมดทำให้สตรีมขาด (Can't read from request stream after response has been sent)
  // → อ่านทิ้งแบบสตรีม (ไม่บัฟเฟอร์ทั้งไฟล์ลงหน่วยความจำ); ใหญ่เกินเพดานก็ยกเลิกเลย
  async drain(request) {
    if (!request.body || request.bodyUsed) return;
    const len = Number(request.headers.get('Content-Length'));
    if (len > 0 && len <= MAX_FILE + 65536) await request.body.pipeTo(new WritableStream()).catch(() => {});
    else await request.body.cancel().catch(() => {});
  }

  async route(request, key, rest) {
    const method = request.method;
    if (rest === '/health' && method === 'GET') {
      return json({ ok: true, initialized: !!this.kvGet('token'), rev: this.rev(), files: Object.keys(this.files()).length, serverTime: Date.now() });
    }
    if (rest === '/init' && method === 'POST') return this.init(request);
    if (rest === '/manifest' && method === 'GET') return this.getManifest(request);
    if (rest === '/manifest' && method === 'PUT') return this.putManifest(request);
    const fm = rest.match(FILE_RE);
    if (fm) {
      let name = null;
      try { name = adName(decodeURIComponent(fm[1])); } catch (e) { /* ชื่อเสีย */ }
      if (!name) return err(400, 'bad_name', 'ชื่อไฟล์ไม่ถูกต้อง (ห้ามมี / \\ ขึ้นต้นด้วยจุด และต้องเป็น jpg png webp gif mp4 webm)');
      if (method === 'GET') return this.getFile(request, key, name);
      if (method === 'PUT') return this.putFile(request, key, name);
      if (method === 'DELETE') return this.deleteFile(request, key, name);
      return err(405, 'method_not_allowed', 'ใช้ GET PUT หรือ DELETE เท่านั้น');
    }
    return err(404, 'not_found', 'ไม่พบ endpoint นี้ หรือใช้ method ไม่ถูกต้อง');
  }

  async authorized(request) {
    const stored = this.kvGet('token');
    const given = request.headers.get('X-Ads-Write') || '';
    if (!stored || !given) return false;
    return safeEqual(stored, await sha256Hex(given));
  }

  async init(request) {
    const token = request.headers.get('X-Ads-Write') || '';
    if (token.length < 16 || token.length > 256) return err(400, 'bad_token', 'write token ต้องยาว 16-256 ตัว');
    if (this.kvGet('token')) return err(409, 'already_initialized', 'key นี้ตั้งค่าไว้แล้ว');
    this.kvSet('token', await sha256Hex(token));
    return json({ ok: true });
  }

  getManifest(request) {
    const rev = this.rev();
    const etag = '"' + rev + '"';
    if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
    return json({ rev, items: this.items(), files: this.files() }, 200, { ETag: etag });
  }

  async putManifest(request) {
    if (!(await this.authorized(request))) return err(401, 'unauthorized', 'ต้องมี write token ที่ถูกต้อง (header X-Ads-Write)');
    const text = await request.text();
    if (text.length > MAX_BODY) return err(413, 'too_large', 'ข้อมูลใหญ่เกินไป');
    let body;
    try { body = JSON.parse(text); } catch (e) { return err(400, 'bad_json', 'อ่าน JSON ไม่ได้'); }
    const items = cleanItems(body && body.items);
    if (!items) return err(400, 'bad_items', 'รายการโฆษณาไม่ถูกต้อง (สูงสุด ' + MAX_ITEMS + ' รายการ ชื่อไฟล์ต้องปลอดภัย seconds 3-300 screens idle/items sound true/false)');
    const have = this.files();
    const missing = items.map(i => i.file).filter(f => !have[f]);
    if (missing.length) return err(400, 'missing_files', 'ยังไม่ได้อัปโหลดไฟล์เหล่านี้', { missing });
    this.kvSet('items', JSON.stringify(items));
    return json({ ok: true, rev: this.bump(), items: items.length });
  }

  async putFile(request, key, name) {
    if (!(await this.authorized(request))) return err(401, 'unauthorized', 'ต้องมี write token ที่ถูกต้อง (header X-Ads-Write)');
    if (!this.env.ADS_FILES) return err(500, 'no_r2', 'Worker ยังไม่ได้ผูก R2 bucket ADS_FILES');
    const len = Number(request.headers.get('Content-Length'));
    if (!(len > 0)) return err(411, 'length_required', 'ต้องส่ง Content-Length');
    if (len > MAX_FILE) return err(413, 'too_large', 'ไฟล์ใหญ่เกิน ' + (MAX_FILE >> 20) + ' MB');
    const sha = (request.headers.get('X-Sha256') || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) return err(400, 'bad_sha256', 'ต้องส่ง X-Sha256 เป็น hex 64 ตัว (ใช้ตรวจว่าไฟล์ไม่เพี้ยน)');
    if (this.totalSize(name) + len > MAX_TOTAL) return err(413, 'quota', 'พื้นที่โฆษณารวมเกิน ' + (MAX_TOTAL >> 20) + ' MB');
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
    let obj;
    try {
      // R2 ตรวจ sha256 ให้เอง ไม่ตรง = ไม่เก็บ (สตรีมตรงจาก request ไม่บัฟเฟอร์ทั้งไฟล์)
      obj = await this.env.ADS_FILES.put(r2key(await sha256Hex(key), name), request.body, { sha256: sha, httpMetadata: { contentType: TYPES[ext] } });
    } catch (e) {
      return err(400, 'checksum_mismatch', 'ไฟล์ที่ได้รับไม่ตรงกับ X-Sha256 หรือส่งไม่ครบ ลองอัปโหลดใหม่');
    }
    this.sql.exec('INSERT OR REPLACE INTO files (name, size, sha256, updated_at) VALUES (?, ?, ?, ?)', name, obj.size, sha, Date.now());
    return json({ ok: true, name, size: obj.size, sha256: sha, rev: this.bump() });
  }

  async getFile(request, key, name) {
    if (!this.env.ADS_FILES) return err(500, 'no_r2', 'Worker ยังไม่ได้ผูก R2 bucket ADS_FILES');
    const row = this.sql.exec('SELECT size, sha256 FROM files WHERE name = ?', name).toArray()[0];
    if (!row) return err(404, 'not_found', 'ไม่พบไฟล์นี้');
    const hasRange = !!request.headers.get('Range');
    let obj;
    try {
      obj = await this.env.ADS_FILES.get(r2key(await sha256Hex(key), name), hasRange ? { range: request.headers } : undefined);
    } catch (e) {
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + row.size } });
    }
    if (!obj) return err(404, 'not_found', 'ไม่พบไฟล์นี้');
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
    const headers = { 'Content-Type': TYPES[ext], 'Accept-Ranges': 'bytes', ETag: '"' + row.sha256 + '"', 'Cache-Control': 'no-cache' };
    if (hasRange && obj.range) {
      const off = obj.range.offset !== undefined ? obj.range.offset : Math.max(0, obj.size - obj.range.suffix);
      const length = obj.range.length !== undefined ? obj.range.length : obj.size - off;
      headers['Content-Range'] = 'bytes ' + off + '-' + (off + length - 1) + '/' + obj.size;
      headers['Content-Length'] = String(length);
      return new Response(obj.body, { status: 206, headers });
    }
    headers['Content-Length'] = String(obj.size);
    return new Response(obj.body, { status: 200, headers });
  }

  async deleteFile(request, key, name) {
    if (!(await this.authorized(request))) return err(401, 'unauthorized', 'ต้องมี write token ที่ถูกต้อง (header X-Ads-Write)');
    if (this.env.ADS_FILES) await this.env.ADS_FILES.delete(r2key(await sha256Hex(key), name));
    this.sql.exec('DELETE FROM files WHERE name = ?', name);
    const before = this.items();
    const after = before.filter(i => i.file !== name); // manifest ห้ามอ้างไฟล์ที่ไม่มีแล้ว
    if (after.length !== before.length) this.kvSet('items', JSON.stringify(after));
    return json({ ok: true, rev: this.bump(), removedFromManifest: before.length - after.length });
  }
}

function r2key(keyHash, name) { return keyHash + '/' + name; }

'use strict';
// ดึงโฆษณา (คลิป/รูป + ads.json) จาก Cloudflare มาไว้ในโฟลเดอร์ ads ของเครื่อง — ให้เคาน์เตอร์ทุกเครื่องได้ชุดเดียวกัน
// เซิร์ฟเวอร์จอลูกค้ายังเสิร์ฟจากโฟลเดอร์ในเครื่องเหมือนเดิม (LAN ไม่พึ่งอินเทอร์เน็ต) โมดูลนี้แค่ "เติมโฟลเดอร์" ให้ทันสมัย
// ตั้งค่าใน qrlock-config.json:  "adsCloud": { "url": "https://pos-hero-inbox.<ชื่อ>.workers.dev", "key": "<Ads Key>" }
// ไม่ตั้งค่า = ไม่ทำอะไรเลย (ใช้โฟลเดอร์ในเครื่องแบบเดิม)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { adName } = require('./display-server');

const STATE_FILE = '.ads-sync.json';
const MAX_FILE = 60 * 1024 * 1024;
const KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;

function readState(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8')); } catch (e) { return { etag: null, managed: {} }; }
}
function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function createAdsSync({ adsDir, getConfig, fetchImpl = fetch, log = () => {}, intervalMs = 5 * 60 * 1000 }) {
  let timer = null, running = false, stopped = true;

  function conf() {
    const c = (getConfig && getConfig()) || {};
    if (!c.url || !KEY_RE.test(String(c.key || ''))) return null;
    return { base: String(c.url).replace(/\/+$/, '') + '/ads/' + c.key };
  }

  async function download(base, name, want, dir) {
    const dest = path.join(dir, name);
    const part = dest + '.part';
    const res = await fetchImpl(base + '/file/' + encodeURIComponent(name), { cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error('download ' + name + ' -> HTTP ' + res.status);
    const h = crypto.createHash('sha256');
    let size = 0;
    const src = Readable.fromWeb(res.body);
    src.on('data', (d) => {
      size += d.length;
      h.update(d);
      if (size > MAX_FILE) src.destroy(new Error('file too large: ' + name));
    });
    try {
      await pipeline(src, fs.createWriteStream(part));
    } catch (e) { try { fs.unlinkSync(part); } catch (x) { /* ignore */ } throw e; }
    const got = h.digest('hex');
    if (got !== want.sha256 || size !== want.size) {
      try { fs.unlinkSync(part); } catch (x) { /* ignore */ }
      throw new Error('checksum mismatch: ' + name);
    }
    fs.renameSync(part, dest);
  }

  // คืน { changed, downloaded, removed } หรือโยน error (state เดิมไม่เสีย ลองใหม่รอบหน้า)
  async function syncOnce() {
    const c = conf();
    if (!c) return { changed: false, skipped: 'not configured' };
    fs.mkdirSync(adsDir, { recursive: true });
    const state = readState(adsDir);
    const res = await fetchImpl(c.base + '/manifest', { cache: 'no-store', headers: state.etag ? { 'If-None-Match': state.etag } : {} });
    if (res.status === 304) return { changed: false };
    if (!res.ok) throw new Error('manifest -> HTTP ' + res.status);
    const man = await res.json();
    if (!man || !Array.isArray(man.items) || typeof man.files !== 'object' || man.files === null) throw new Error('manifest ผิดรูปแบบ');
    if (!(man.rev > 0)) return { changed: false, skipped: 'cloud ยังไม่มีโฆษณา (ไม่ทับของในเครื่อง)' };

    const files = {};
    for (const [name, meta] of Object.entries(man.files)) {
      if (!adName(name) || !meta || !/^[0-9a-f]{64}$/.test(meta.sha256) || !(meta.size > 0)) continue; // ข้ามรายการเสีย
      files[name] = { size: meta.size, sha256: meta.sha256 };
    }
    // ข้อมูลที่ผิดทั้งก้อนห้ามทับ: ทุกชิ้นใน items ต้องมีไฟล์ใน files
    const items = man.items.filter((i) => i && files[i.file]);
    if (items.length !== man.items.length) throw new Error('manifest อ้างไฟล์ที่ไม่มี');

    const downloaded = [];
    for (const [name, meta] of Object.entries(files)) {
      const dest = path.join(adsDir, name);
      let ok = false;
      const known = state.managed[name];
      try {
        const st = fs.statSync(dest);
        if (st.size === meta.size) ok = (known && known.sha256 === meta.sha256 && known.mtimeMs === st.mtimeMs) || (await sha256File(dest)) === meta.sha256;
      } catch (e) { /* ยังไม่มีไฟล์ */ }
      if (!ok) { await download(c.base, name, meta, adsDir); downloaded.push(name); }
    }

    // ทุกไฟล์พร้อมแล้วค่อยสลับ ads.json (ไม่ให้จอเห็นรายการที่ไฟล์ยังโหลดไม่ครบ)
    writeAtomic(path.join(adsDir, 'ads.json'), JSON.stringify({ items }, null, 2) + '\n');
    const managed = {};
    for (const [name, meta] of Object.entries(files)) {
      let mtimeMs = null;
      try { mtimeMs = fs.statSync(path.join(adsDir, name)).mtimeMs; } catch (e) { /* ignore */ }
      managed[name] = { sha256: meta.sha256, size: meta.size, mtimeMs };
    }
    // ลบเฉพาะไฟล์ที่ระบบนี้เคยดึงมาเอง และ cloud เอาออกแล้ว (ไฟล์ที่เจ้าของวางเองในเครื่องไม่แตะ)
    const removed = [];
    for (const name of Object.keys(state.managed)) {
      if (!files[name] && adName(name)) { try { fs.unlinkSync(path.join(adsDir, name)); removed.push(name); } catch (e) { /* ไม่มีแล้ว */ } }
    }
    writeAtomic(path.join(adsDir, STATE_FILE), JSON.stringify({ etag: res.headers.get('etag'), managed }, null, 2));
    return { changed: true, downloaded, removed };
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const r = await syncOnce();
      if (r.changed) log('ads-sync: ดึงโฆษณาแล้ว โหลดใหม่ ' + r.downloaded.length + ' ไฟล์ ลบ ' + r.removed.length + ' ไฟล์');
    } catch (e) { log('ads-sync: ล้มเหลว (ลองใหม่รอบหน้า): ' + (e && e.message)); }
    finally { running = false; }
    if (!stopped) { timer = setTimeout(tick, intervalMs); if (timer.unref) timer.unref(); }
  }

  return {
    syncOnce,
    start() { if (!stopped) return; stopped = false; timer = setTimeout(tick, 5000); if (timer.unref) timer.unref(); },
    stop() { stopped = true; clearTimeout(timer); timer = null; },
  };
}

module.exports = { createAdsSync, STATE_FILE };

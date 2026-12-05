#!/usr/bin/env node
'use strict';
// อัปโหลดโฆษณาในโฟลเดอร์ ads ขึ้น Cloudflare ให้เคาน์เตอร์ทุกเครื่องดึงไปใช้ (ดู docs/cloud-ads.md)
//   ADS_URL=https://pos-hero-inbox.<ชื่อ>.workers.dev ADS_KEY=<Ads Key> ADS_WRITE_TOKEN=<token> node scripts/ads-push.js [--dir <โฟลเดอร์>] [--prune] [--dry]
//   --dir    โฟลเดอร์โฆษณา (ค่าเริ่มต้น: %APPDATA%\POS Hero\ads) อ่าน ads.json ในโฟลเดอร์ ถ้าไม่มีใช้ทุกไฟล์เรียงตามชื่อ
//   --prune  ลบไฟล์บน cloud ที่ไม่อยู่ในโฟลเดอร์นี้แล้ว
//   --dry    แค่แสดงว่าจะทำอะไร ไม่อัปโหลด
// write token / key อยู่ใน environment เท่านั้น (repo นี้ public ห้าม commit)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { adName, readAdsManifest } = require('../qrlock/display-server');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const URL_BASE = (process.env.ADS_URL || '').replace(/\/+$/, '');
const KEY = process.env.ADS_KEY || '';
const TOKEN = process.env.ADS_WRITE_TOKEN || '';
const DIR = opt('--dir') || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'POS Hero', 'ads');

function die(msg) { console.error('✗ ' + msg); process.exit(1); }
if (!URL_BASE || !KEY) die('ต้องตั้ง ADS_URL และ ADS_KEY (และ ADS_WRITE_TOKEN สำหรับอัปโหลด)');
const root = URL_BASE + '/ads/' + KEY;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// ส่งแบบสตรีม (ไฟล์คลิปหลายสิบ MB ไม่โหลดทั้งก้อนเข้าหน่วยความจำ)
function request(method, url, headers, file) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(text); } catch (e) { /* ไม่ใช่ JSON */ }
        resolve({ status: res.statusCode, body, text });
      });
    });
    req.on('error', reject);
    if (file) fs.createReadStream(file).on('error', reject).pipe(req); else req.end();
  });
}

(async () => {
  if (!fs.existsSync(DIR)) die('ไม่พบโฟลเดอร์ ' + DIR);
  const W = { 'X-Ads-Write': TOKEN };

  const health = await request('GET', root + '/health', {});
  if (health.status !== 200) die('เชื่อม cloud ไม่ได้ (HTTP ' + health.status + ') ตรวจ ADS_URL / ADS_KEY');
  if (!health.body.initialized) {
    if (!TOKEN) die('key นี้ยังไม่เคยตั้งค่า ต้องมี ADS_WRITE_TOKEN (ยาว 16 ตัวขึ้นไป) เพื่อตั้งครั้งแรก');
    if (flag('--dry')) console.log('[dry] จะตั้งค่า key ครั้งแรก');
    else {
      const r = await request('POST', root + '/init', W);
      if (r.status !== 200) die('ตั้งค่า key ไม่สำเร็จ: ' + r.text);
      console.log('✓ ตั้งค่า key ครั้งแรกแล้ว');
    }
  } else if (!TOKEN) die('ต้องมี ADS_WRITE_TOKEN');

  const local = readAdsManifest(DIR).items; // ads.json ถ้ามี ไม่งั้นรายชื่อไฟล์
  if (!local.length) die('ไม่พบโฆษณาในโฟลเดอร์ ' + DIR);
  const cloud = (await request('GET', root + '/manifest', {})).body || { files: {} };

  for (const it of local) {
    if (!adName(it.file)) die('ชื่อไฟล์ไม่ปลอดภัย: ' + it.file);
    const file = path.join(DIR, it.file);
    if (!fs.existsSync(file)) die('ads.json อ้างไฟล์ที่ไม่มีในโฟลเดอร์: ' + it.file);
    const sha = await sha256File(file);
    const size = fs.statSync(file).size;
    if (cloud.files[it.file] && cloud.files[it.file].sha256 === sha) { console.log('= ' + it.file + ' (เหมือนเดิม ข้าม)'); continue; }
    if (flag('--dry')) { console.log('[dry] อัปโหลด ' + it.file + ' (' + Math.round(size / 1024) + ' KB)'); continue; }
    const r = await request('PUT', root + '/file/' + encodeURIComponent(it.file), Object.assign({ 'X-Sha256': sha, 'Content-Length': String(size) }, W), file);
    if (r.status !== 200) die('อัปโหลด ' + it.file + ' ไม่สำเร็จ (HTTP ' + r.status + '): ' + r.text);
    console.log('↑ ' + it.file + ' (' + Math.round(size / 1024) + ' KB)');
  }

  if (flag('--dry')) { console.log('[dry] จะตั้งรายการ ' + local.length + ' ชิ้น'); return; }
  const res = await fetch(root + '/manifest', { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, W), body: JSON.stringify({ items: local }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) die('ตั้งรายการโฆษณาไม่สำเร็จ: ' + JSON.stringify(body));
  console.log('✓ ตั้งรายการโฆษณา ' + body.items + ' ชิ้นแล้ว (rev ' + body.rev + ')');

  if (flag('--prune')) {
    const keep = new Set(local.map((i) => i.file));
    for (const name of Object.keys(cloud.files)) {
      if (keep.has(name)) continue;
      const r = await request('DELETE', root + '/file/' + encodeURIComponent(name), W);
      console.log((r.status === 200 ? '✗ ลบบน cloud: ' : '! ลบไม่สำเร็จ: ') + name);
    }
  }
})().catch((e) => die(e.message));

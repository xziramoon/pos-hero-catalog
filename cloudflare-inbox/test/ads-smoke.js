// Ads smoke test against a running worker (default: wrangler dev on http://127.0.0.1:8787).
//   BASE=https://pos-hero-inbox.<you>.workers.dev node test/ads-smoke.js
// ใช้ Ads Key สุ่มของตัวเอง ไม่แตะข้อมูลร้านจริง
const crypto = require('crypto');
const BASE = (process.env.BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const rnd = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const KEY = 'AdsSmoke' + rnd(32);
const TOKEN = 'tok-' + rnd(32);
const root = `${BASE}/ads/${KEY}`;
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); };
const W = { 'X-Ads-Write': TOKEN };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const putFile = (name, bytes, headers) => fetch(`${root}/file/${encodeURIComponent(name)}`, {
  method: 'PUT', headers: Object.assign({ 'X-Sha256': sha(bytes), 'Content-Length': String(bytes.length) }, headers || W), body: bytes
});
const putManifest = (items, headers = W) => fetch(root + '/manifest', { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify({ items }) });

(async () => {
  const h0 = await (await fetch(root + '/health')).json();
  check('health on fresh key', h0.ok === true && h0.initialized === false && h0.rev === 0, h0);
  check('short key rejected', (await fetch(`${BASE}/ads/short/health`)).status === 400);
  check('write before init is 401', (await putManifest([])).status === 401);
  check('init with short token rejected', (await fetch(root + '/init', { method: 'POST', headers: { 'X-Ads-Write': 'short' } })).status === 400);
  check('init ok', (await fetch(root + '/init', { method: 'POST', headers: W })).status === 200);
  check('second init is 409', (await fetch(root + '/init', { method: 'POST', headers: { 'X-Ads-Write': 'another-token-1234567890' } })).status === 409);

  const RK = 'AdsRace' + rnd(33);
  const race = await Promise.all([1, 2].map(i => fetch(`${BASE}/ads/${RK}/init`, { method: 'POST', headers: { 'X-Ads-Write': 'race-token-' + i + 'x'.repeat(10) } })));
  check('parallel init: one 200 and one 409', race.map(r => r.status).sort().join() === '200,409', race.map(r => r.status));

  // auth + validation
  const clip = crypto.randomBytes(5000);
  check('upload without token is 401', (await putFile('a.mp4', clip, {})).status === 401);
  check('upload with wrong token is 401', (await putFile('a.mp4', clip, { 'X-Ads-Write': 'wrong-token-1234567890' })).status === 401);
  check('bad extension rejected', (await putFile('a.exe', clip)).status === 400);
  check('path traversal rejected', (await fetch(`${root}/file/${encodeURIComponent('../x.mp4')}`, { method: 'PUT', headers: Object.assign({ 'X-Sha256': sha(clip), 'Content-Length': String(clip.length) }, W), body: clip })).status === 400);
  check('hidden file rejected', (await putFile('.hidden.mp4', clip)).status === 400);
  const badSha = await fetch(`${root}/file/a.mp4`, { method: 'PUT', headers: Object.assign({ 'X-Sha256': 'f'.repeat(64), 'Content-Length': String(clip.length) }, W), body: clip });
  check('checksum mismatch rejected (400)', badSha.status === 400 && (await badSha.json()).error === 'checksum_mismatch');
  check('file not stored after mismatch', (await fetch(`${root}/file/a.mp4`)).status === 404);
  const noSha = await fetch(`${root}/file/a.mp4`, { method: 'PUT', headers: Object.assign({ 'Content-Length': String(clip.length) }, W), body: clip });
  check('missing X-Sha256 rejected', noSha.status === 400);

  // upload + serve (Thai file name too)
  const thai = 'โปรโมชัน ไข่.mp4';
  const up = await putFile(thai, clip);
  const upBody = await up.json();
  check('upload ok', up.status === 200 && upBody.size === clip.length && upBody.sha256 === sha(clip), upBody);
  const got = await fetch(`${root}/file/${encodeURIComponent(thai)}`);
  const gotBuf = Buffer.from(await got.arrayBuffer());
  check('download equals upload', got.status === 200 && gotBuf.equals(clip) && got.headers.get('content-type') === 'video/mp4' && got.headers.get('accept-ranges') === 'bytes');
  const part = await fetch(`${root}/file/${encodeURIComponent(thai)}`, { headers: { Range: 'bytes=100-199' } });
  const partBuf = Buffer.from(await part.arrayBuffer());
  check('range 206 with correct bytes', part.status === 206 && partBuf.equals(clip.subarray(100, 200)) && part.headers.get('content-range') === `bytes 100-199/${clip.length}`, [part.status, part.headers.get('content-range')]);
  const tail = await fetch(`${root}/file/${encodeURIComponent(thai)}`, { headers: { Range: 'bytes=-50' } });
  check('suffix range works', tail.status === 206 && Buffer.from(await tail.arrayBuffer()).equals(clip.subarray(clip.length - 50)));

  // manifest
  check('manifest referencing missing file is 400', (await putManifest([{ file: 'ghost.mp4' }])).status === 400);
  check('bad seconds rejected', (await putManifest([{ file: thai, seconds: 1 }])).status === 400);
  check('bad screens rejected', (await putManifest([{ file: thai, screens: ['hack'] }])).status === 400);
  check('non-boolean sound rejected', (await putManifest([{ file: thai, sound: 'yes' }])).status === 400);
  check('manifest write needs token', (await putManifest([{ file: thai }], {})).status === 401);
  const mp = await putManifest([{ file: thai, screens: ['idle'], sound: false, evil: 'x' }]);
  const mpb = await mp.json();
  check('manifest ok and rev bumped', mp.status === 200 && mpb.rev >= 2, mpb);
  const man = await fetch(root + '/manifest');
  const manB = await man.json();
  check('manifest content (unknown fields dropped, files listed)', JSON.stringify(manB.items) === JSON.stringify([{ file: thai, screens: ['idle'], sound: false }]) && manB.files[thai].sha256 === sha(clip), manB);
  const etag = man.headers.get('etag');
  check('etag present and 304 on match', !!etag && (await fetch(root + '/manifest', { headers: { 'If-None-Match': etag } })).status === 304);

  // delete removes from manifest
  const del = await fetch(`${root}/file/${encodeURIComponent(thai)}`, { method: 'DELETE', headers: W });
  const delB = await del.json();
  check('delete ok and removed from manifest', del.status === 200 && delB.removedFromManifest === 1, delB);
  const after = await (await fetch(root + '/manifest')).json();
  check('manifest empty after delete', after.items.length === 0 && Object.keys(after.files).length === 0, after);
  check('deleted file is 404', (await fetch(`${root}/file/${encodeURIComponent(thai)}`)).status === 404);
  check('delete needs token', (await fetch(`${root}/file/${encodeURIComponent(thai)}`, { method: 'DELETE' })).status === 401);

  // other keys are isolated
  const other = await (await fetch(`${BASE}/ads/Other${rnd(34)}/manifest`)).json();
  check('other key is isolated', other.items.length === 0 && Object.keys(other.files).length === 0);

  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

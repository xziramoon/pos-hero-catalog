'use strict';
// ฝั่ง POS Hero คุยกับตัวส่งต่อผ่านไฟล์ (member/relay-client.js)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRelayClient } = require('../member/relay-client');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fresh({ installed = true, beat = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-client-'));
  if (installed) fs.writeFileSync(path.join(dir, 'config.json'), '﻿' + JSON.stringify({ posPrinter: 'EPSON', realPrinter: 'EPSON (POS Hero จริง)' }));
  if (beat) fs.writeFileSync(path.join(dir, 'heartbeat.txt'), '1');
  fs.mkdirSync(path.join(dir, 'held'));
  return dir;
}
const hold = (dir, id, text = 'bill') => fs.writeFileSync(path.join(dir, 'held', id + '.job'), text);
const verdictOf = (dir, id) => { try { return fs.readFileSync(path.join(dir, 'verdict', id + '.txt'), 'utf8'); } catch (e) { return null; } };

(async () => {
  // ติดตั้ง/ทำงานอยู่ ; อ่าน config ที่ PowerShell เขียน (มี BOM) ได้
  const dir = fresh();
  const rc = createRelayClient({ dir, decide: async () => 'drop' });
  assert.strictEqual(rc.installed(), true);
  assert.strictEqual(rc.alive(), true);
  assert.strictEqual(rc.realPrinter(), 'EPSON (POS Hero จริง)');
  assert.strictEqual(rc.copiesDir(), path.join(dir, 'copies'));
  assert.strictEqual(createRelayClient({ dir: fresh({ installed: false }), decide: async () => 'drop' }).alive(), false);
  assert.strictEqual(createRelayClient({ dir: fresh({ installed: false }), decide: async () => 'drop' }).realPrinter(), '');
  const old = fresh(); const past = new Date(Date.now() - 20000); fs.utimesSync(path.join(old, 'heartbeat.txt'), past, past);
  assert.strictEqual(createRelayClient({ dir: old, decide: async () => 'drop' }).alive(), false, 'stale heartbeat');

  // arm / disarm
  assert.strictEqual(rc.armed(), false);
  assert.strictEqual(rc.arm(60000), true);
  const a = JSON.parse(fs.readFileSync(path.join(dir, 'arm.json'), 'utf8'));
  assert.ok(a.expiresAt > Date.now() + 50000);
  assert.strictEqual(rc.armed(), true);
  rc.disarm(); assert.strictEqual(rc.armed(), false); rc.disarm();
  assert.strictEqual(createRelayClient({ dir: fresh({ beat: false }), decide: async () => 'drop' }).arm(1000), false, 'no relay → cannot arm');

  // บิลที่กัก → ถาม decide ครั้งเดียว แล้วเขียนคำตอบ
  let seen = [];
  const d2 = fresh();
  const rc2 = createRelayClient({ dir: d2, decide: async (buf) => { seen.push(buf.toString()); return 'drop'; } });
  hold(d2, '001', 'one'); rc2.poll(); rc2.poll(); await sleep(50); rc2.poll(); await sleep(50);
  assert.deepStrictEqual(seen, ['one']);
  assert.strictEqual(verdictOf(d2, '001'), 'drop');

  // อะไรก็ตามที่ไม่ใช่ 'drop' ชัด ๆ = print (พัง / ช้าเกิน / ค่าแปลก)
  for (const [id, decide] of [['e', async () => { throw new Error('x'); }], ['s', () => new Promise(() => {})], ['w', async () => 'yes'], ['t', () => { throw new Error('sync'); }]]) {
    const d = fresh(); const c = createRelayClient({ dir: d, decide, answerMs: 100 });
    hold(d, id); c.poll(); await sleep(250);
    assert.strictEqual(verdictOf(d, id), 'print', id);
  }
  console.log('relay-client: ok');
})().catch((e) => { console.error(e); process.exit(1); });

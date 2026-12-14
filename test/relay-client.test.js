'use strict';
// ฝั่ง POS Hero คุยกับตัวส่งต่อผ่านไฟล์ (member/relay-client.js)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRelayClient } = require('../member/relay-client');

function fresh({ installed = true, beat = true, version = '2', saved = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-client-'));
  if (installed) fs.writeFileSync(path.join(dir, 'config.json'), '﻿' + JSON.stringify({ posPrinter: 'EPSON', realPrinter: 'EPSON (POS Hero)' }));
  if (beat) fs.writeFileSync(path.join(dir, 'heartbeat.txt'), '1');
  if (version) fs.writeFileSync(path.join(dir, 'version.txt'), version + '\r\n');
  fs.mkdirSync(path.join(dir, 'saved'));
  for (let i = 0; i < saved; i++) fs.writeFileSync(path.join(dir, 'saved', i + '.job'), 'bill');
  return dir;
}
const client = (opts) => { const dir = fresh(opts); return { dir, rc: createRelayClient({ dir }) }; };

const { dir, rc } = client();
assert.strictEqual(rc.installed(), true);
assert.strictEqual(rc.alive(), true);
assert.strictEqual(rc.upToDate(), true);
assert.strictEqual(rc.realPrinter(), 'EPSON (POS Hero)');
assert.strictEqual(rc.copiesDir(), path.join(dir, 'copies'));
assert.strictEqual(client({ installed: false }).rc.alive(), false);
assert.strictEqual(client({ installed: false }).rc.realPrinter(), '');
const old = client(); const past = new Date(Date.now() - 20000); fs.utimesSync(path.join(old.dir, 'heartbeat.txt'), past, past);
assert.strictEqual(old.rc.alive(), false, 'stale heartbeat');
assert.strictEqual(client({ version: '' }).rc.upToDate(), false, 'relay installed by an older release');

// เปิด/ปิดโหมดเก็บบิล
rc.keep(true); assert.ok(fs.existsSync(path.join(dir, 'save.txt')));
rc.keep(false); assert.ok(!fs.existsSync(path.join(dir, 'save.txt'))); rc.keep(false);
const none = client({ installed: false }); none.rc.keep(true);
assert.ok(!fs.existsSync(path.join(none.dir, 'save.txt')), 'nothing to write without a relay');

// พิมพ์บิลล่าสุด
assert.strictEqual(rc.printLast(), 'none');
const has = client({ saved: 1 });
assert.strictEqual(has.rc.printLast(), 'ok');
assert.ok(fs.existsSync(path.join(has.dir, 'print.txt')));
assert.strictEqual(client({ saved: 1, beat: false }).rc.printLast(), 'no_relay');
console.log('relay-client: ok');

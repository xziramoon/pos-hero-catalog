'use strict';
// ช่องพิมพ์เบอร์ที่เคาน์เตอร์: Enter = พิมพ์กระดาษตามปกติ ; Ctrl+Enter = ไม่พิมพ์ (เฉพาะเครื่องที่ติดตั้งตัวส่งต่อ)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'member', 'phone-prompt.html'), 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];

async function press({ np, ctrl, reply }) {
  const calls = [], els = {};
  for (const id of ['ph', 'res', 'keys']) els[id] = { value: '', textContent: '', className: '', disabled: false, on: {}, addEventListener(t, f) { this.on[t] = f; }, focus() {}, select() {} };
  const window = { location: { search: np ? '?np=1' : '?np=' }, addEventListener() {}, phoneApi: { submit: async (v, o) => { calls.push([v, o]); return reply; }, close() {} } };
  vm.runInContext(code, vm.createContext({ window, document: { getElementById: (id) => els[id] }, setTimeout: () => 0 }));
  els.ph.value = '0812345678';
  els.ph.on.keydown({ key: 'Enter', ctrlKey: ctrl, preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  return { calls, keys: els.keys.textContent, res: els.res.textContent };
}

(async () => {
  const ok = { ok: true, nickname: 'พี่เอ' };
  let r = await press({ np: true, ctrl: false, reply: ok });
  assert.strictEqual(r.calls[0][1].noPaper, false);
  assert.ok(r.keys.includes('Ctrl+Enter'), 'both keys are shown when the relay is installed');
  r = await press({ np: true, ctrl: true, reply: { ...ok, noPaper: true } });
  assert.strictEqual(r.calls[0][1].noPaper, true);
  assert.ok(r.res.includes('ไม่พิมพ์กระดาษ'));
  r = await press({ np: true, ctrl: true, reply: { ...ok, noPaper: false } });
  assert.ok(r.res.includes('จะพิมพ์ตามปกติ'), 'relay down must be said out loud');
  r = await press({ np: false, ctrl: true, reply: ok });
  assert.strictEqual(r.calls[0][1].noPaper, false, 'no relay → Ctrl+Enter behaves like Enter');
  assert.ok(!r.keys.includes('Ctrl+Enter'));
  console.log('phone-prompt: ok');
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';
// ฝั่ง POS Hero คุยกับตัวส่งต่อเครื่องพิมพ์ (relay/pos-relay.ps1) ผ่านไฟล์ในโฟลเดอร์เดียวกัน — ไม่พึ่ง Electron
//   arm.json        POS Hero → "บิลหน้าไม่พิมพ์" (ครั้งเดียว มีวันหมดอายุ)
//   held/<id>.job   ตัวส่งต่อ → บิลที่กักไว้
//   verdict/<id>.txt POS Hero → drop (ส่งเข้า LINE แล้ว ไม่พิมพ์) | print
const fs = require('fs');
const path = require('path');

const BEAT_MS = 5000;

function createRelayClient({ dir, decide, answerMs = 8000, now = Date.now, log = () => {} }) {
  const armPath = path.join(dir, 'arm.json');
  const asked = new Set();

  const config = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { return null; } };
  const installed = () => !!config();
  const alive = () => { try { return installed() && now() - fs.statSync(path.join(dir, 'heartbeat.txt')).mtimeMs < BEAT_MS; } catch (e) { return false; } };

  function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
  }

  // จดลง relay.log ไฟล์เดียวกับตัวส่งต่อ: เห็นได้ว่าคำสั่งมาก่อนหรือหลังงานพิมพ์
  function note(text) {
    try {
      const d = new Date(now()), p = (n) => String(n).padStart(2, '0');
      const at = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      fs.appendFileSync(path.join(dir, 'relay.log'), `${at} POS Hero: ${text}\r\n`);
    } catch (e) { /* จดไม่ได้ไม่เป็นไร */ }
  }

  function answer(id, verdict) {
    try { writeAtomic(path.join(dir, 'verdict', id + '.txt'), verdict); log(`held ${id} → ${verdict}`); } catch (e) { log(`verdict ${id} failed: ${e.message}`); }
  }

  function handle(id) {
    let done = false, timer = null;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); answer(id, v === 'drop' ? 'drop' : 'print'); };
    timer = setTimeout(() => finish('print'), answerMs);
    if (timer.unref) timer.unref();
    let buf; try { buf = fs.readFileSync(path.join(dir, 'held', id + '.job')); } catch (e) { finish('print'); return; }
    new Promise((res) => res(decide(buf))).then(finish, () => finish('print'));
  }

  return {
    installed,
    alive,
    realPrinter: () => { const c = config(); return (c && c.realPrinter) || ''; },
    copiesDir: () => path.join(dir, 'copies'),
    heartbeatFile: () => path.join(dir, 'heartbeat.txt'),
    arm(ms) {
      if (!alive()) return false;
      try { writeAtomic(armPath, JSON.stringify({ expiresAt: now() + ms })); note('สั่งไม่พิมพ์บิลหน้า'); return true; } catch (e) { log('arm failed: ' + e.message); return false; }
    },
    disarm() { try { fs.unlinkSync(armPath); note('ยกเลิกคำสั่งไม่พิมพ์'); } catch (e) { /* ไม่มีคำสั่งค้าง */ } },
    armed() { try { return JSON.parse(fs.readFileSync(armPath, 'utf8')).expiresAt > now(); } catch (e) { return false; } },
    poll() {
      let names; try { names = fs.readdirSync(path.join(dir, 'held')).filter((n) => n.endsWith('.job')); } catch (e) { return; }
      for (const n of names) { const id = n.slice(0, -4); if (asked.has(id)) continue; asked.add(id); handle(id); }
      if (asked.size > 200) for (const id of [...asked].slice(0, 100)) asked.delete(id);
    }
  };
}

module.exports = { createRelayClient };

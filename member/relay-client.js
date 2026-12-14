'use strict';
// ฝั่ง POS Hero คุยกับตัวส่งต่อเครื่องพิมพ์ (relay/pos-relay.ps1) ผ่านไฟล์ในโฟลเดอร์เดียวกัน — ไม่พึ่ง Electron
//   save.txt        POS Hero เขียนซ้ำเรื่อย ๆ = "เก็บบิลไว้ ไม่ต้องพิมพ์" (หยุดเขียนเกิน 5 วิ = ตัวส่งต่อพิมพ์เองตามปกติ)
//   print.txt       POS Hero ขอให้พิมพ์บิลที่เก็บใบล่าสุด
//   saved/<id>.job  บิลที่ตัวส่งต่อเก็บไว้
//   version.txt     รุ่นของตัวส่งต่อที่ติดตั้งอยู่
const fs = require('fs');
const path = require('path');

const BEAT_MS = 5000;
const VERSION = 2;

function createRelayClient({ dir, now = Date.now, log = () => {} }) {
  const savePath = path.join(dir, 'save.txt');

  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, '');
  const config = () => { try { return JSON.parse(read('config.json')); } catch (e) { return null; } };
  const installed = () => !!config();
  const alive = () => { try { return installed() && now() - fs.statSync(path.join(dir, 'heartbeat.txt')).mtimeMs < BEAT_MS; } catch (e) { return false; } };
  const upToDate = () => { try { return Number(read('version.txt').trim()) >= VERSION; } catch (e) { return false; } };
  const hasSaved = () => { try { return fs.readdirSync(path.join(dir, 'saved')).some((n) => n.endsWith('.job')); } catch (e) { return false; } };

  return {
    installed,
    alive,
    upToDate,
    realPrinter: () => { const c = config(); return (c && c.realPrinter) || ''; },
    copiesDir: () => path.join(dir, 'copies'),
    heartbeatFile: () => path.join(dir, 'heartbeat.txt'),
    keep(on) {
      try {
        if (!on) fs.unlinkSync(savePath);
        else if (installed()) fs.writeFileSync(savePath, String(now()));
      } catch (e) { if (on) log('save flag failed: ' + e.message); }
    },
    // คืน 'ok' | 'none' (ยังไม่มีบิลเก็บไว้) | 'no_relay'
    printLast() {
      if (!alive()) return 'no_relay';
      if (!hasSaved()) return 'none';
      try { fs.writeFileSync(path.join(dir, 'print.txt'), String(now())); return 'ok'; } catch (e) { log('print request failed: ' + e.message); return 'no_relay'; }
    }
  };
}

module.exports = { createRelayClient };

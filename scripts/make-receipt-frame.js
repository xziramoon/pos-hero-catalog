// เรนเดอร์หัว/ท้ายกรอบใบเสร็จ → member/receipt-frame-assets.json  (รันครั้งเดียวเมื่อแก้หน้าตา)
// ใช้: node_modules/electron/dist/electron.exe scripts/make-receipt-frame.js
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const WIDTH = 600, PAD = 16, PAPER = '#fffdf8';
const page = (inner) => `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:${PAPER};overflow:hidden}
#b{width:${WIDTH}px;font-family:"Leelawadee UI",Tahoma,sans-serif;text-align:center}
.head{background:#B3121F;color:#fff;padding:22px 16px 18px;border-bottom:6px solid #C9A227}
.head b{display:block;font-size:40px;line-height:1.25}.head span{color:#FFE9A8;font-size:21px}
.title{color:#9C7A10;font-weight:700;font-size:23px;padding:14px 0 6px}
.foot{margin:8px ${PAD}px 0;border-top:2px dashed #d8c9a0;color:#B3121F;font-weight:700;font-size:24px;padding:18px 0 24px}
</style><div id="b">${inner}</div>`;
const header = (branch) => page(`<div class="head"><b>อึ้งลักเส็ง 黄六盛</b><span>${branch}</span></div><div class="title">ใบเสร็จรับเงิน</div>`);
const BANDS = {
  'header.W': header('สาขาวงเวียน'),
  'header.K': header('สาขาแยกคลองยาง'),
  footer: page('<div class="foot">ขอบคุณที่อุดหนุนครับ / ค่ะ</div>')
};

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', path.join(require('os').tmpdir(), 'pos-hero-frame-ud'));
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: WIDTH, height: 400, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  const out = { width: WIDTH, pad: PAD, header: {} };
  for (const [name, html] of Object.entries(BANDS)) {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const h = await w.webContents.executeJavaScript('Math.ceil(document.getElementById("b").getBoundingClientRect().height)');
    w.setContentSize(WIDTH, h);
    await new Promise((r) => setTimeout(r, 800));
    const img = await w.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: h });
    const bgra = img.toBitmap(), size = img.getSize();
    if (size.width !== WIDTH || size.height !== h) throw new Error('ขนาดภาพผิด ' + JSON.stringify(size) + ' ' + name);
    const rgb = Buffer.alloc(WIDTH * h * 3);
    for (let i = 0; i < WIDTH * h; i++) { rgb[i * 3] = bgra[i * 4 + 2]; rgb[i * 3 + 1] = bgra[i * 4 + 1]; rgb[i * 3 + 2] = bgra[i * 4]; }
    const band = { height: h, rgb: zlib.deflateSync(rgb, { level: 9 }).toString('base64') };
    if (name.startsWith('header.')) out.header[name.slice(7)] = band; else out.footer = band;
  }
  const file = path.join(__dirname, '..', 'member', 'receipt-frame-assets.json');
  fs.writeFileSync(file, JSON.stringify(out) + '\n');
  console.log('wrote', file, fs.statSync(file).size);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });

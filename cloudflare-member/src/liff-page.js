// หน้า LIFF ใบเสร็จ (เฟส 1: ดูใบเสร็จ ยังไม่บังคับสมัครสมาชิก)
// เปิดผ่าน https://liff.line.me/<LIFF_ID>/r?id=<receiptId> — LINE ส่งมาที่ /member/liff/?liff.state=… ก่อน
// แล้ว liff.init() พาไปหน้า /member/liff/r?id=… เอง จึงใช้หน้าเดียวกันทุก path
export function liffPage({ liffId }) {
  const cfg = JSON.stringify({ liffId }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>ใบเสร็จ อึ้งลักเส็ง</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Chonburi&family=Sarabun:wght@400;600&display=swap" rel="stylesheet">
<style>
  :root { --red:#B3121F; --red-dark:#7E0C15; --gold:#C9A227; --paper:#FFFDF7; --ink:#1E1A17; --muted:#7A716A; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:'Sarabun',system-ui,sans-serif; background:var(--red-dark); color:var(--ink); min-height:100vh; }
  header { background:var(--red); color:#fff; padding:20px 20px 28px; text-align:center; border-bottom:3px solid var(--gold); }
  header h1 { font-family:'Chonburi',serif; font-weight:400; font-size:26px; margin:0; letter-spacing:.5px; }
  header .cn { color:#FFE9A8; font-size:15px; margin-top:2px; }
  main { padding:0 14px 32px; margin-top:-14px; }
  .card { background:var(--paper); border-radius:14px; padding:18px 16px; box-shadow:0 6px 24px rgba(0,0,0,.25); max-width:520px; margin:0 auto; }
  .tag { display:inline-block; border:1px solid var(--gold); color:#8A6D0E; border-radius:999px; font-size:12px; padding:2px 10px; }
  .meta { display:flex; justify-content:space-between; color:var(--muted); font-size:14px; margin-top:10px; }
  .items { border-top:1px dashed #d8cfc4; border-bottom:1px dashed #d8cfc4; margin:14px 0; padding:6px 0; }
  .it { padding:7px 0; }
  .it .n { font-size:16px; }
  .it .q { display:flex; justify-content:space-between; color:var(--muted); font-size:14px; }
  .it .q b { color:var(--ink); font-weight:600; }
  .row { display:flex; justify-content:space-between; font-size:15px; padding:3px 0; }
  .row.total { font-size:22px; font-weight:600; color:var(--red); padding-top:8px; }
  .row.dim { color:var(--muted); font-size:14px; }
  .msg { text-align:center; padding:28px 8px; font-size:17px; line-height:1.6; }
  .msg .big { font-size:40px; display:block; margin-bottom:6px; }
  button { font:inherit; background:var(--red); color:#fff; border:0; border-radius:10px; padding:12px 22px; font-size:16px; margin-top:14px; }
  .foot { text-align:center; color:#F3D9DB; font-size:12px; margin-top:16px; }
</style>
</head>
<body>
<header><h1>อึ้งลักเส็ง</h1><div class="cn">黄六盛</div></header>
<main><div class="card" id="app"><div class="msg">กำลังโหลด…</div></div>
<div class="foot">ใบเสร็จรับเงิน (ไม่ใช่ใบกำกับภาษี)</div></main>
<script charset="utf-8" src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>
<script>
(function () {
  var CFG = ${cfg};
  var app = document.getElementById('app');
  var PAY = { cash: 'เงินสด', transfer: 'โอนเงิน', welfare: 'บัตรสวัสดิการ', other: 'อื่น ๆ' };
  var MONTHS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function baht(n) { return typeof n === 'number' ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'; }
  function thDate(ms) { var d = new Date(ms + 7 * 3600000), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + (d.getUTCFullYear() + 543) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()); }
  function message(icon, text, retry) {
    app.innerHTML = '<div class="msg"><span class="big">' + icon + '</span>' + esc(text) + (retry ? '<br><button id="retry">ลองใหม่</button>' : '') + '</div>';
    if (retry) document.getElementById('retry').onclick = function () { location.reload(); };
  }
  function render(r) {
    var h = '<span class="tag">' + esc(r.branchName) + '</span>' +
      '<div class="meta"><span>เลขที่ ' + esc(r.billNo) + '</span><span>' + esc(thDate(r.issuedAt)) + '</span></div><div class="items">';
    (r.items || []).forEach(function (it) {
      h += '<div class="it"><div class="n">' + esc(it.name) + '</div><div class="q"><span>' +
        (it.unit != null && it.qty != null ? baht(it.unit) + ' × ' + esc(it.qty) : '') + '</span><b>' + baht(it.total) + '</b></div></div>';
    });
    h += '</div>';
    if (r.discount) { h += '<div class="row"><span>รวม</span><span>' + baht(r.subtotal) + '</span></div><div class="row"><span>ส่วนลด</span><span>-' + baht(r.discount) + '</span></div>'; }
    h += '<div class="row total"><span>ยอดสุทธิ</span><span>' + baht(r.total) + ' ฿</span></div>';
    if (r.payment) h += '<div class="row dim"><span>ชำระโดย</span><span>' + esc(PAY[r.payment] || r.payment) + '</span></div>';
    if (r.received != null) h += '<div class="row dim"><span>รับเงิน</span><span>' + baht(r.received) + '</span></div>';
    if (r.change != null) h += '<div class="row dim"><span>เงินทอน</span><span>' + baht(r.change) + '</span></div>';
    app.innerHTML = h;
  }
  function receiptIdFromUrl() {
    var q = new URLSearchParams(location.search);
    var id = q.get('id');
    if (!id && q.get('liff.state')) { try { id = new URLSearchParams(q.get('liff.state').split('?')[1] || '').get('id'); } catch (e) {} }
    return id;
  }
  if (!CFG.liffId || !window.liff) { message('⚠️', 'ระบบยังไม่พร้อม กรุณาติดต่อร้าน'); return; }
  liff.init({ liffId: CFG.liffId }).then(function () {
    if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return; }
    var id = receiptIdFromUrl();
    if (!id) { message('🧾', 'สแกน QR ท้ายใบเสร็จเพื่อดูใบเสร็จ'); return; }
    return fetch('/member/api/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptId: id, idToken: liff.getIDToken() }) })
      .then(function (res) { return res.json().then(function (j) { return { res: res, j: j }; }); })
      .then(function (o) {
        var j = o.j;
        if (o.res.status === 401) { message('🔑', j.message || 'เข้าสู่ระบบไม่สำเร็จ', true); return; }
        if (j.status === 'claimed') { render(j.receipt); return; }
        var icon = { pending: '⏳', review: '📞', expired: '⌛', taken: '🔒', limited: '✋' }[j.status] || '⚠️';
        message(icon, j.message || 'ไม่พบใบเสร็จ', j.status === 'pending');
      });
  }).catch(function () { message('⚠️', 'เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง', true); });
})();
</script>
</body>
</html>`;
}

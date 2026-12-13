// หน้า LIFF ของระบบสมาชิก (หน้าเดียว แยกตาม path)
//   /member/liff/j?s=<sessionId>  ยืนยันที่จอลูกค้า → "บิลนี้จะส่งเข้า LINE" (ครั้งแรก: ชื่อเล่น + ยินยอม PDPA)
//   /member/liff/r?id=<receiptId> ดูใบเสร็จหนึ่งใบ
//   /member/liff/me               สมาชิก: สมัคร / ใส่-เปลี่ยนเบอร์โทร (บอกเบอร์กับแคชเชียร์แทนสแกน QR)
//   /member/liff/receipts         ใบเสร็จของฉัน
// เปิดผ่าน https://liff.line.me/<LIFF_ID>/<path> — LINE ส่งมาที่ /member/liff/?liff.state=… ก่อน แล้ว liff.init() พาไป path จริงเอง
export function liffPage({ liffId }) {
  const cfg = JSON.stringify({ liffId }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>อึ้งลักเส็ง</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Chonburi&family=Sarabun:wght@400;600&display=swap" rel="stylesheet">
<style>
  :root { --red:#B3121F; --red-dark:#7E0C15; --gold:#C9A227; --paper:#FFFDF7; --ink:#1E1A17; --muted:#7A716A; --ok:#1F7A3A; }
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
  .msg { text-align:center; padding:24px 8px; font-size:17px; line-height:1.6; }
  .msg .big { font-size:44px; display:block; margin-bottom:6px; }
  .msg h2 { margin:0 0 6px; font-size:22px; }
  .msg.ok .big { color:var(--ok); }
  button, .btn { font:inherit; display:inline-block; text-decoration:none; background:var(--red); color:#fff; border:0; border-radius:10px; padding:12px 22px; font-size:17px; margin-top:14px; }
  button.wide { width:100%; }
  button:disabled { opacity:.5; }
  .btn.line { background:#06C755; }
  label { display:block; font-size:15px; margin:12px 0 4px; }
  input[type=text], input[type=tel] { width:100%; font:inherit; font-size:17px; padding:10px 12px; border:1px solid #CFC6BB; border-radius:9px; }
  .consent { display:flex; gap:10px; align-items:flex-start; margin-top:14px; font-size:14px; line-height:1.5; color:#3A332D; }
  .consent input { width:22px; height:22px; flex:none; margin-top:2px; }
  .list a { display:flex; justify-content:space-between; align-items:center; padding:12px 2px; border-bottom:1px solid #EFE7DC; color:inherit; text-decoration:none; }
  .list .d { font-size:15px; } .list .s { color:var(--muted); font-size:13px; }
  .list .t { font-weight:600; font-size:17px; }
  .foot { text-align:center; color:#F3D9DB; font-size:12px; margin-top:16px; }
</style>
</head>
<body>
<header><h1>อึ้งลักเส็ง</h1><div class="cn">黄六盛</div></header>
<main><div class="card" id="app"><div class="msg">กำลังโหลด…</div></div>
<div class="foot" id="foot">ใบเสร็จรับเงิน</div></main>
<script charset="utf-8" src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>
<script>
(function () {
  var CFG = ${cfg};
  var app = document.getElementById('app');
  var PAY = { cash: 'เงินสด', transfer: 'โอนเงิน', welfare: 'บัตรสวัสดิการ', other: 'อื่น ๆ' };
  var BR = { W: 'สาขาวงเวียน', K: 'สาขาแยกคลองยาง' };
  var MONTHS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function baht(n) { return typeof n === 'number' ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'; }
  function thDate(ms) { var d = new Date(ms + 7 * 3600000), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + (d.getUTCFullYear() + 543) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()); }
  function message(icon, text, retry, cls) {
    app.innerHTML = '<div class="msg' + (cls ? ' ' + cls : '') + '"><span class="big">' + icon + '</span>' + esc(text) + (retry ? '<br><button id="retry">ลองใหม่</button>' : '') + '</div>';
    if (retry) document.getElementById('retry').onclick = function () { location.reload(); };
  }
  function api(path, body) {
    body.idToken = liff.getIDToken();
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().then(function (j) { j._http = res.status; return j; }); });
  }
  // path + query จริงหลัง liff.init (กันกรณียังค้างอยู่ที่ ?liff.state=)
  function route() {
    var q = new URLSearchParams(location.search), p = location.pathname, st = q.get('liff.state');
    if (st) { var i = st.indexOf('?'); p = '/member/liff' + (i < 0 ? st : st.slice(0, i)); q = new URLSearchParams(i < 0 ? '' : st.slice(i + 1)); }
    var name = p.replace(/^\\/member\\/liff\\/?/, '').replace(/\\/$/, '');
    return { name: name, q: q };
  }

  // ---------- ใบเสร็จ ----------
  function renderReceipt(r) {
    if (r.kind === 'image') {
      if (!r.imageKey) { message('⌛', 'รูปใบเสร็จหมดอายุแล้ว'); return; }
      app.innerHTML = '<img alt="ใบเสร็จรับเงิน" style="display:block;width:100%" src="/member/img/' + esc(r.imageKey) + '.png">';
      return;
    }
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
  function pageReceipt(id) {
    if (!id) { message('🧾', 'ไม่พบเลขใบเสร็จ'); return; }
    return api('/member/api/claim', { receiptId: id }).then(function (j) {
      if (j._http === 401) { message('🔑', j.message || 'เข้าสู่ระบบไม่สำเร็จ', true); return; }
      if (j.status === 'claimed') { renderReceipt(j.receipt); return; }
      var icon = { pending: '⏳', review: '📞', expired: '⌛', taken: '🔒', limited: '✋' }[j.status] || '⚠️';
      message(icon, j.message || 'ไม่พบใบเสร็จ', j.status === 'pending');
    });
  }

  // ---------- ใบเสร็จของฉัน ----------
  function pageList() {
    var all = [];
    function load(before) {
      return api('/member/api/my-receipts', { before: before }).then(function (j) {
        if (j._http === 401) { message('🔑', j.message || 'เข้าสู่ระบบไม่สำเร็จ', true); return; }
        all = all.concat(j.receipts || []);
        if (!all.length) { message('🧾', 'ยังไม่มีใบเสร็จ — สแกน QR บนจอที่เคาน์เตอร์ตอนชำระเงิน บิลจะเข้ามาที่นี่'); return; }
        var h = '<div class="msg" style="padding:4px 0 8px;text-align:left"><h2>ใบเสร็จของฉัน</h2>' + (j.member ? '<div class="s" style="color:var(--muted)">คุณ ' + esc(j.member.nickname) + '</div>' : '') + '</div><div class="list">';
        all.forEach(function (r) {
          h += '<a href="./r?id=' + encodeURIComponent(r.receiptId) + '"><span><div class="d">' + esc(thDate(r.issuedAt)) + '</div><div class="s">' + esc(BR[r.branch] || r.branch) + ' · ' + esc(r.billNo) + (r.review ? ' · รอร้านตรวจ' : '') + '</div></span><span class="t">' + (r.image ? 'ดูรูป' : baht(r.total) + ' ฿') + '</span></a>';
        });
        h += '</div>' + (j.more ? '<button class="wide" id="more" style="background:#fff;color:var(--red);border:1px solid var(--red)">ดูเพิ่ม</button>' : '');
        app.innerHTML = h;
        var m = document.getElementById('more');
        if (m) m.onclick = function () { m.disabled = true; load(all[all.length - 1].issuedAt); };
      });
    }
    return load(0);
  }

  // ---------- ฟอร์มสมัคร (ใช้ทั้งตอนสแกน QR ครั้งแรก และหน้า "สมาชิก") ----------
  function consentForm(name, phone, errMsg, cta, submit) {
    app.innerHTML = '<div class="msg" style="padding:4px 0 0"><h2>สมัครสมาชิก อึ้งลักเส็ง</h2><div style="font-size:15px;color:var(--muted)">ครั้งเดียว ครั้งต่อไปแค่สแกน หรือบอกเบอร์โทรที่เคาน์เตอร์</div></div>' +
      '<label for="nick">ชื่อเล่น</label><input type="text" id="nick" maxlength="30" value="' + esc(name) + '">' +
      '<label for="phone">เบอร์โทร (ไม่บังคับ) — ครั้งหน้าบอกเบอร์ที่เคาน์เตอร์ได้เลย</label><input type="tel" inputmode="numeric" id="phone" maxlength="15" placeholder="0812345678" value="' + esc(phone) + '">' +
      (errMsg ? '<div style="color:var(--red);font-size:14px;margin-top:6px">' + esc(errMsg) + '</div>' : '') +
      '<label class="consent"><input type="checkbox" id="ok"><span>ยินยอมให้ร้านอึ้งลักเส็งเก็บ LINE ID ชื่อเล่น เบอร์โทร และประวัติใบเสร็จของฉัน เพื่อส่งใบเสร็จและสิทธิพิเศษให้ทาง LINE · ขอลบข้อมูลได้ทุกเมื่อ</span></label>' +
      '<button class="wide" id="go" disabled>' + esc(cta) + '</button>';
    var ok = document.getElementById('ok'), go = document.getElementById('go');
    ok.onchange = function () { go.disabled = !ok.checked; };
    go.onclick = function () { go.disabled = true; submit({ consent: true, nickname: document.getElementById('nick').value, phone: document.getElementById('phone').value }); };
  }
  function phoneBox(hasPhone) {
    return '<div id="pb" style="border-top:1px dashed #d8cfc4;margin-top:6px;padding-top:6px"><label for="ph">' + (hasPhone ? 'เปลี่ยนเบอร์โทร' : 'ครั้งหน้าบอกเบอร์โทรกับพนักงานแทนการสแกนได้ — ใส่เบอร์ไว้เลย') + '</label>' +
      '<input type="tel" inputmode="numeric" id="ph" maxlength="15" placeholder="0812345678"><div id="pe" style="color:var(--red);font-size:14px;margin-top:6px"></div><button class="wide" id="ps">บันทึกเบอร์</button></div>';
  }
  function wirePhoneBox() {
    var b = document.getElementById('ps'); if (!b) return;
    b.onclick = function () {
      b.disabled = true;
      api('/member/api/register', { phone: document.getElementById('ph').value }).then(function (j) {
        if (j.status === 'ok' && j.hasPhone) { document.getElementById('pb').innerHTML = '<div class="msg ok" style="padding:8px"><span class="big">✓</span>บันทึกเบอร์ ' + esc(j.phoneMasked) + ' แล้ว<br>ครั้งหน้าบอกเบอร์ที่เคาน์เตอร์ได้เลย</div>'; return; }
        document.getElementById('pe').textContent = j.message || 'บันทึกไม่สำเร็จ'; b.disabled = false;
      }).catch(function () { document.getElementById('pe').textContent = 'เชื่อมต่อไม่สำเร็จ'; b.disabled = false; });
    };
  }

  // ---------- หน้า "สมาชิก" (ไม่ต้องมี QR) ----------
  function pageMe() {
    function show(j) {
      if (j._http === 401) { message('🔑', j.message || 'เข้าสู่ระบบไม่สำเร็จ', true); return; }
      if (j.status === 'need_consent') { consentForm(j.suggestedName, '', '', 'สมัครสมาชิก', submit); return; }
      if (j.status === 'ok') {
        app.innerHTML = '<div class="msg" style="padding:4px 0 8px"><h2>สมาชิก อึ้งลักเส็ง</h2>คุณ ' + esc(j.nickname) + '<div style="color:var(--muted);font-size:15px;margin-top:6px">' +
          (j.hasPhone ? 'เบอร์ที่ผูกไว้ ' + esc(j.phoneMasked) + '<br>บอกเบอร์นี้กับพนักงานตอนจ่ายเงิน บิลจะเข้า LINE ให้เอง' : 'ยังไม่ได้ใส่เบอร์โทร') + '</div></div>' +
          phoneBox(j.hasPhone) + '<a class="btn" href="./receipts" style="display:block;text-align:center;background:#fff;color:var(--red);border:1px solid var(--red)">ใบเสร็จของฉัน</a>';
        wirePhoneBox();
        return;
      }
      if (j.status === 'bad_phone' || j.status === 'phone_taken') { consentForm(lastBody.nickname, lastBody.phone, j.message, 'สมัครสมาชิก', submit); return; }
      message('⚠️', j.message || 'ไม่สำเร็จ', true);
    }
    var lastBody = {};
    function submit(body) { lastBody = body; return api('/member/api/register', body).then(show); }
    return api('/member/api/register', {}).then(show);
  }

  // ---------- ยืนยันที่จอลูกค้า ----------
  function pageJoin(sessionId) {
    if (!sessionId) { message('📷', 'สแกน QR บนจอที่เคาน์เตอร์เพื่อรับบิลเข้า LINE'); return; }
    function done(j) {
      app.innerHTML = '<div class="msg ok"><span class="big">✓</span><h2>เรียบร้อย คุณ ' + esc(j.nickname) + '</h2>ตีบิลเสร็จ ใบเสร็จจะเข้าแชท LINE ของร้านทันที<br>ปิดหน้านี้ได้เลย</div>' + (j.hasPhone ? '' : phoneBox(false));
      wirePhoneBox();
      // ส่งเข้าแชทได้เฉพาะคนที่เป็นเพื่อนกับ OA
      try {
        liff.getFriendship().then(function (f) {
          if (f && f.friendFlag) return;
          var url = j.oaId ? 'https://line.me/R/ti/p/' + encodeURIComponent(j.oaId.charAt(0) === '@' ? j.oaId : '@' + j.oaId) : null;
          app.insertAdjacentHTML('afterbegin', '<div class="msg" style="padding-top:0;font-size:15px">⚠️ ยังไม่ได้เพิ่มเพื่อนร้าน — ใบเสร็จจะไม่เด้งเข้าแชท (ยังดูได้ใน "ใบเสร็จของฉัน")' + (url ? '<br><a class="btn line" href="' + url + '">เพิ่มเพื่อน</a>' : '') + '</div>');
        }).catch(function () {});
      } catch (e) {}
    }
    function confirm(body) {
      body.sessionId = sessionId;
      return api('/member/api/sessions/confirm', body).then(function (j) {
        if (j._http === 401) { message('🔑', j.message || 'เข้าสู่ระบบไม่สำเร็จ', true); return; }
        if (j.status === 'ok') { done(j); return; }
        if (j.status === 'need_consent') { askConsent(j.suggestedName, '', ''); return; }
        if (j.status === 'bad_phone' || j.status === 'phone_taken') { askConsent(body.nickname, body.phone, j.message); return; }
        var icon = { expired: '⌛', taken: '🔒', used: '✓', limited: '✋' }[j.status] || '⚠️';
        message(icon, j.message || 'ยืนยันไม่สำเร็จ', false, j.status === 'used' ? 'ok' : '');
      });
    }
    function askConsent(name, phone, errMsg) { consentForm(name, phone, errMsg, 'ยืนยัน รับบิลเข้า LINE', confirm); }
    // ทุกครั้งต้องกดยืนยันเอง (กันสแกนโดยไม่ตั้งใจแล้วบิลคนอื่นเข้า LINE เรา)
    app.innerHTML = '<div class="msg"><span class="big">🧾</span><h2>รับบิลนี้เข้า LINE</h2>กดยืนยัน แล้วจอที่เคาน์เตอร์จะขึ้น "ส่งเข้า LINE"<br><button class="wide" id="go">ยืนยัน รับบิลเข้า LINE</button></div>';
    document.getElementById('go').onclick = function () { this.disabled = true; confirm({ consent: false }); };
  }

  if (!CFG.liffId || !window.liff) { message('⚠️', 'ระบบยังไม่พร้อม กรุณาติดต่อร้าน'); return; }
  liff.init({ liffId: CFG.liffId }).then(function () {
    if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return; }
    var r = route();
    if (r.name === 'j') return pageJoin((r.q.get('s') || '').toUpperCase());
    if (r.name === 'me') return pageMe();
    if (r.name === 'receipts') return pageList();
    if (r.name === 'r') return pageReceipt(r.q.get('id'));
    return pageList();
  }).catch(function () { message('⚠️', 'เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง', true); });
})();
</script>
</body>
</html>`;
}

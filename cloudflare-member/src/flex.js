// Flex Message ใบเสร็จ (ตอบในแชทโหมดแชท) — สีแดง-ทองของร้าน
import { baht, thaiDateTime, PAYMENT_TH } from './core.js';

const RED = '#B3121F';
const GOLD = '#C9A227';
const GREY = '#888888';
const MAX_ROWS = 25; // Flex มีเพดานขนาด — บิลยาวมากแสดงบางส่วน + บอกให้ดูเต็มในหน้าใบเสร็จ

const txt = (text, o = {}) => ({ type: 'text', text: String(text), size: 'sm', wrap: true, ...o });
const row = (l, r, o = {}) => ({ type: 'box', layout: 'horizontal', contents: [txt(l, { flex: o.lf || 5, color: o.lc || '#333333', weight: o.bold ? 'bold' : 'regular' }), txt(r, { flex: o.rf || 3, align: 'end', weight: o.bold ? 'bold' : 'regular', color: o.rc || '#111111' })] });

// ข้อความใบเสร็จที่ส่งเข้าแชท: บิลรูป = ข้อความรูป (ต้องการ origin ของ Worker), บิลตัวหนังสือ = Flex
export function receiptMessage(v, { origin, liffUrl } = {}) {
  if (v.kind !== 'image') return receiptFlex(v, { liffUrl });
  if (!v.imageKey) return { type: 'text', text: 'รูปใบเสร็จหมดอายุแล้ว' };
  const url = origin + '/member/img/' + v.imageKey + '.png';
  return { type: 'image', originalContentUrl: url, previewImageUrl: url };
}

export function receiptFlex(v, { liffUrl } = {}) {
  const items = v.items || [];
  const lines = [];
  for (const it of items.slice(0, MAX_ROWS)) {
    lines.push(txt(it.name || '-', { color: '#222222' }));
    const q = it.qty != null && it.unit != null ? `  ${baht(it.unit)} x ${it.qty}` : '';
    lines.push(row(q, baht(it.total), { lc: GREY }));
  }
  if (items.length > MAX_ROWS) lines.push(txt(`…และอีก ${items.length - MAX_ROWS} รายการ`, { color: GREY }));

  const sums = [];
  if (v.discount) { sums.push(row('รวม', baht(v.subtotal))); sums.push(row('ส่วนลด', '-' + baht(v.discount), { rc: RED })); }
  sums.push(row('ยอดสุทธิ', baht(v.total) + ' บาท', { bold: true, rc: RED }));
  if (v.payment) sums.push(row('ชำระโดย', PAYMENT_TH[v.payment] || v.payment, { lc: GREY }));
  if (v.received != null) sums.push(row('รับเงิน', baht(v.received), { lc: GREY }));
  if (v.change != null) sums.push(row('เงินทอน', baht(v.change), { lc: GREY }));

  const bubble = {
    type: 'bubble',
    size: 'mega',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: RED, paddingAll: '16px',
      contents: [
        txt('อึ้งลักเส็ง 黄六盛', { size: 'lg', weight: 'bold', color: '#FFFFFF' }),
        txt(v.branchName || '', { color: '#FFE9A8', size: 'xs' })
      ]
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'sm',
      contents: [
        txt('ใบเสร็จรับเงิน', { weight: 'bold', color: GOLD, size: 'xs' }),
        row('เลขที่บิล', v.billNo, { lc: GREY, lf: 2, rf: 5 }),
        row('วันที่', thaiDateTime(v.issuedAt), { lc: GREY, lf: 2, rf: 5 }),
        { type: 'separator', margin: 'md' },
        ...lines,
        { type: 'separator', margin: 'md' },
        ...sums
      ]
    }
  };
  if (liffUrl) {
    bubble.footer = { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'link', color: RED, height: 'sm', action: { type: 'uri', label: 'ดูใบเสร็จ', uri: liffUrl } }] };
  }
  return { type: 'flex', altText: `ใบเสร็จ อึ้งลักเส็ง ${baht(v.total)} บาท`, contents: bubble };
}

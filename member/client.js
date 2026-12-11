'use strict';
// เรียก API ของ Worker สมาชิก (cloudflare-member) พร้อม Shop Key — ไม่พึ่ง Electron (ใช้ fetch ของ Node)
const TIMEOUT_MS = 10000;

// ผลส่งบิล: ok = ส่งสำเร็จ (ลบจากคิว), permanent = ข้อมูลผิด ส่งซ้ำก็ไม่ผ่าน (ลบจากคิว + log), อื่น ๆ = ลองใหม่ทีหลัง
function classify(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 408 || status === 429) return 'retry';
  if (status === 401 || status === 403) return 'auth'; // Shop Key ผิด — เก็บไว้ในคิว รอแก้ค่าตั้ง
  if (status >= 400 && status < 500) return 'permanent';
  return 'retry';
}

function createClient({ getConfig, fetchFn = globalThis.fetch }) {
  async function call(pathname, { method = 'GET', body } = {}) {
    const cfg = getConfig();
    if (!cfg.workerUrl) return { kind: 'retry', status: 0, error: 'ยังไม่ได้ตั้ง URL ของ Worker' };
    try {
      const res = await fetchFn(cfg.workerUrl + pathname, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Shop-Key': cfg.shopKey || '' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      let data = null; try { data = await res.json(); } catch (e) { data = null; }
      return { kind: classify(res.status), status: res.status, data, error: res.ok ? null : (data && (data.message || data.error)) || ('HTTP ' + res.status) };
    } catch (e) {
      return { kind: 'retry', status: 0, error: e && e.name === 'TimeoutError' ? 'เชื่อมต่อ Worker ไม่ทันเวลา' : 'เชื่อมต่อ Worker ไม่ได้ (เน็ตหลุด?)' };
    }
  }
  return {
    sendReceipt: (payload) => call('/member/api/receipts', { method: 'POST', body: payload }),
    // ยืนยันสมาชิกที่จอลูกค้า
    createSession: ({ posId } = {}) => call('/member/api/sessions', { method: 'POST', body: { posId: posId || null } }),
    sessionStatus: (id) => call('/member/api/sessions/' + encodeURIComponent(id)),
    // แคชเชียร์พิมพ์เบอร์ลูกค้า → session ที่ยืนยันแล้ว (ไม่ต้องสแกน QR)
    sessionByPhone: ({ posId, phone } = {}) => call('/member/api/sessions/by-phone', { method: 'POST', body: { posId: posId || null, phone } }),
    cancelSession: (id) => call('/member/api/sessions/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }),
    health: () => call('/health')
  };
}

module.exports = { createClient, classify, TIMEOUT_MS };

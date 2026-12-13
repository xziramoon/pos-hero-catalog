# Worker ระบบสมาชิก (LINE OA)

Worker นี้**แยกจาก `cloudflare-inbox`** (ระบบรับเงิน) โดยตั้งใจ: deploy หรือแก้ตัวนี้ไม่แตะระบบรับเงินเลย

## ทดสอบในเครื่อง (ไม่ต้อง login Cloudflare)

```
cd cloudflare-member
npm install
npm test          # ตรรกะล้วน
npm run smoke     # รัน Worker จริงด้วย wrangler dev + LINE ปลอม (พอร์ต 8788, 8799)
```

## ลูกค้าระบุตัวตนยังไง (2 ทาง ใช้ได้พร้อมกัน)

1. **สแกน QR บนจอลูกค้า** → ยืนยันในหน้า LIFF (ครั้งแรก: ชื่อเล่น + PDPA + เบอร์โทรไม่บังคับ)
2. **บอกเบอร์โทรกับแคชเชียร์** (แบบเซเว่น) → แคชเชียร์พิมพ์เบอร์ใน POS → `POST /member/api/sessions/by-phone` สร้าง session ที่ยืนยันแล้วทันที

จอลูกค้าขึ้นแค่ "ส่งเข้า LINE" ไม่โชว์ชื่อ (ชื่อส่งกลับให้ POS ฝั่งแคชเชียร์เช็กเบอร์เท่านั้น)

เบอร์โทร: ลูกค้ากรอกเองใน LINE (หน้า `/member/liff/me` หรือหลังสแกน QR) **ไม่ยืนยัน OTP** — เบอร์หนึ่งผูกได้บัญชี LINE เดียว (ใครผูกก่อนได้ก่อน)
ความเสี่ยงที่รับไว้: คนกรอกเบอร์ของคนอื่นก่อน จะได้รับใบเสร็จ (รายการสินค้า ไม่มีข้อมูลการเงิน) ของเจ้าของเบอร์
ลดความเสี่ยง: เบอร์ไม่โชว์เต็มที่ไหนเลย (ปิดบังเป็น `081-xxx-5678`), POS ค้นเบอร์ไม่เจอได้ไม่เกิน 40 ครั้ง/ชม./สาขา, แคชเชียร์เห็นชื่อเล่นตอนพิมพ์เบอร์เพื่อเช็กคนผิด
ถ้าเจอเคสสวมเบอร์ ต้องลบ/แก้เบอร์ในข้อมูลสมาชิก (ยังไม่มีหน้าแอดมิน — ทำผ่าน DO ตรง ๆ)

## ใบเสร็จแบบรูป

POS ที่พิมพ์บิลเป็นภาพ (อ่านเป็นตัวหนังสือไม่ได้) POS Hero ใส่กรอบร้านแล้วส่ง PNG มา (`kind: "image"`) เฉพาะบิลของสมาชิกที่ยืนยันแล้ว
- Worker เก็บรูป 90 วัน เสิร์ฟที่ `/member/img/<คีย์สุ่ม 24 ตัว>.png` (ไม่ต้อง login เพราะ LINE ต้องดึงได้) แล้ว push เป็นข้อความรูป
- ไม่มียอดเงินเป็นตัวเลข: "ใบเสร็จของฉัน" แสดง "ดูรูป"
- **ต้อง deploy Worker ก่อนปล่อยแอปรุ่นที่ส่งรูป** ไม่อย่างนั้น Worker เก่าจะปฏิเสธและแอปทิ้งบิลใบนั้น

## Deploy ครั้งแรก

ต้องทำบนคอมเครื่องนี้ (ต้องกดอนุญาตในเบราว์เซอร์):

```
cd cloudflare-member
npx wrangler login
npx wrangler deploy
```

แล้วตั้งค่าลับทีละตัว (ระบบจะให้วางค่า ค่าจะไม่อยู่ใน repo):

```
npx wrangler secret put SHOP_KEY_W
npx wrangler secret put SHOP_KEY_K
npx wrangler secret put LINE_CHANNEL_SECRET
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put LINE_LOGIN_CHANNEL_ID
npx wrangler secret put LIFF_ID
npx wrangler secret put ADMIN_KEY
npx wrangler secret put OA_ID
```

- Shop Key ต้องยาวอย่างน้อย 24 ตัว สร้างได้ด้วย `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"` แล้วใส่ค่าเดียวกันในหน้าตั้งค่าสมาชิกของ POS Hero สาขานั้น
- `ADMIN_KEY` (ยาวอย่างน้อย 24 ตัว) ใช้ดู/ตั้งเพดานส่งเข้าแชท: `GET/POST /member/admin/push` header `X-Admin-Key` (ค่าเริ่มต้น 280 ข้อความ/เดือน)
- `OA_ID` เช่น `@abc1234` ใช้ทำปุ่ม "เพิ่มเพื่อน" (ไม่ลับ)
- ค่า LINE ได้จากขั้นตั้งค่า LINE (คู่มือเต็ม: `docs/line-member-setup.md`)

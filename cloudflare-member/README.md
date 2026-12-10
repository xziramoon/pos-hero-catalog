# Worker ระบบสมาชิก (LINE OA)

Worker นี้**แยกจาก `cloudflare-inbox`** (ระบบรับเงิน) โดยตั้งใจ: deploy หรือแก้ตัวนี้ไม่แตะระบบรับเงินเลย

## ทดสอบในเครื่อง (ไม่ต้อง login Cloudflare)

```
cd cloudflare-member
npm install
npm test          # ตรรกะล้วน
npm run smoke     # รัน Worker จริงด้วย wrangler dev + LINE ปลอม (พอร์ต 8788, 8799)
```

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
```

- Shop Key ต้องยาวอย่างน้อย 24 ตัว สร้างได้ด้วย `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"` แล้วใส่ค่าเดียวกันในหน้าตั้งค่าสมาชิกของ POS Hero สาขานั้น
- ค่า LINE ได้จากขั้นตั้งค่า LINE (คู่มือเต็ม: `docs/line-member-setup.md`)

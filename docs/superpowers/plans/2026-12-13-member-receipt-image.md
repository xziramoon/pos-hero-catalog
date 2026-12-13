# ส่งรูปใบเสร็จเข้า LINE — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ลูกค้าที่ยืนยันสมาชิก (สแกน QR บนจอ หรือบอกเบอร์) ได้รับรูปใบเสร็จตัวเดียวกับกระดาษในแชท LINE

**Architecture:** ตัวช่วยเดิม (`spool-relay.ps1`) คัดลอกไฟล์พิมพ์ → `bill-source` ถอดภาพ raster และส่ง callback → ระบบสมาชิกแนบกับคนที่ยืนยันไว้ → outbox เดิม → Worker เก็บรูปและ push เป็นข้อความรูป เส้นทางนี้ไม่ผ่าน `handleBatch` จึงไม่แตะการตัดกระดาษ เซียมซี คูปอง และ QR ล็อกยอด

**Tech Stack:** Node (`zlib`, `crypto`), Electron 32, Cloudflare Worker + Durable Object (SQLite), LINE Messaging API

**Spec:** หัวข้อ "การวิเคราะห์" ด้านล่าง (แทนแผน `2026-12-12-member-receipt-from-pos-screen.md` ในส่วนการส่งใบเสร็จ)

---

## การวิเคราะห์

### ข้อเท็จจริงที่ตรวจแล้ว

| เรื่อง | ผล | หลักฐาน |
|---|---|---|
| บิลจริงของ POS02 | ภาพ raster ESC/POS (`GS 8 L`, zlib) กว้าง 568 ไม่มีตัวหนังสือ | ถอดบิล 12 ธ.ค. 1 ใบ และ 13 ธ.ค. 3 ใบ |
| อ่านภาพ | ถอดได้ครบ ไทยถูกต้อง สด/โอน สินค้า 1-2 รายการ, 497-649 แถว, PNG 8-11 KB | ไฟล์ 00110, 00113, 00116, 00124 |
| แยกต้นฉบับ/สำเนา | ต้นฉบับ: บรรทัดที่สองคือ "ใบเสร็จรับเงิน" ตรงกันทุกจุดภาพ; สำเนา: มีบรรทัด "- สำเนา -" คั่น | เทียบ 3 ต้นฉบับ + 1 สำเนา |
| ท้ายงานพิมพ์ | จบด้วย `GS ( L 02 00 30 32` ตามด้วย `ESC J n` หลายครั้ง ไม่มีคำสั่งตัด | ดูไบต์ท้าย 3 ไฟล์ |
| ตัวดักไฟล์ | ใช้ของเดิมได้ ไม่ต้องแก้ `.ps1` | โค้ด `spool-relay.ps1` คัดลอกทุกงานที่ไม่ใช่ของ POS Hero |
| LINE ข้อความรูป | HTTPS, JPEG/PNG, ต้นฉบับ ≤10 MB, ตัวอย่าง ≤1 MB, URL ≤2000 ตัวอักษร | เอกสารของผู้ให้บริการภายนอกที่อ้าง LINE ยังไม่ได้อ่านจากหน้าอ้างอิงของ LINE โดยตรง |
| Durable Object (SQLite) | แถวละไม่เกิน 8 MB, แพ็กเกจฟรีรวม 5 GB | หน้า limits ของ Cloudflare |

### จุดบอดที่เจอในโค้ดปัจจุบัน

1. **การส่งบิลผูกกับตัวตัดกระดาษ** — ส่งได้เฉพาะเมื่อ `handleBatch` ทำงาน คือโหมดเซียมซี = `on` และชื่อเอกสารตรง `docFilter` ถ้าปิดโหมดนี้ ระบบสมาชิกเงียบโดยไม่บอกอะไร → แผนนี้แยกออกมา
2. **บิลผิดคน** — `bill-source.take()` คืนบิลเก่าสุดก่อน และ `consume()` ไม่ดูว่าบิลพิมพ์ก่อนหรือหลังลูกค้ายืนยัน บิลที่ค้างคิวจึงถูกส่งให้ลูกค้าคนใหม่ได้ → เทียบเวลาไฟล์กับเวลายืนยัน
3. **Worker ปฏิเสธบิลที่ไม่มียอด** — `validateReceipt` ต้องมี `total` และ `items` → เพิ่มชนิด `image` และต้อง deploy Worker ก่อนปล่อยแอป
4. **ตัวช่วยอ่านบิลไม่ได้ติดตั้ง = เงียบ** → แสดงสถานะในเมนูถาดและหน้าตั้งค่า
5. **จอลูกค้าปิดอยู่ = การยืนยันหมดอายุใน 90 วินาที** — ระบบไม่รู้ว่ายังมีของในตะกร้า จึงยกเลิกเอง (กันบิลผิดคน) แผนนี้ไม่เปลี่ยนพฤติกรรมนี้ → เครื่องร้านควรเปิด "จอลูกค้า: แสดงรายการสินค้า"

### สิ่งที่แผนนี้ไม่ทำ

- ไม่อ่านยอดเงินหรือเลขบิลจากภาพ: "ใบเสร็จของฉัน" แสดงวันเวลาและสาขา ไม่มียอด; แต้มและคูปองตามยอดต้องทำเป็นงานแยก
- บิลภาพไม่พิมพ์ QR รับใบเสร็จท้ายกระดาษ และอัปโหลดเฉพาะบิลที่มีสมาชิกยืนยัน
- ไม่แก้จอลูกค้าไม่ขึ้นหน้าขอบคุณ (งานแยก)

### คำตอบจากเจ้าของร้าน (13 ธ.ค.)

- ใบยกเลิกบิล **มีหัว "ใบเสร็จรับเงิน" แบบเดียวกัน** → การเทียบหัวบิลอย่างเดียวอาจไม่พอ ต้องมีไฟล์ตัวอย่างใบยกเลิกก่อนปิด Task 1
- บิลพิมพ์ซ้ำไม่ต้องส่ง (ตามแผนเดิม; ยังไม่ได้ยืนยันว่าทุกเมนูพิมพ์ "- สำเนา -")
- สาขาเหนือใช้ POS ใหม่ที่มีจอแล้ว **อยู่นอกขอบเขต** ไม่ต้องทำแม่แบบที่สอง

### สิ่งที่ยังไม่รู้

- ใบยกเลิกต่างจากใบเสร็จตรงไหนในภาพ
- ตัวช่วยอ่านบิล (Scheduled Task) ทำงานจริงบนเครื่องร้านหรือไม่ — ไฟล์ตัวอย่างที่ได้มายืนยันได้แค่ว่าเครื่องมือเก็บตัวอย่างทำงาน

### กติกาหน้าร้านที่ตามมา

สแกน QR หรือบอกเบอร์ **ก่อนรับเงิน** ถ้าใส่เบอร์หลังใบเสร็จออกแล้ว ใบนั้นจะไม่ถูกส่ง ให้แคชเชียร์กดยกเลิกสมาชิกจากเมนูถาด ไม่อย่างนั้นบิลถัดไปจะเข้า LINE ของคนนั้น

---

## Global Constraints

- ไม่แตะตรรกะรับเงิน, `handleBatch`, คิวคูปอง (`take()`), และไฟล์ `.ps1`
- ปิดได้ และปิดเป็นค่าเริ่มต้น (`member-config.enabled` เดิม) ปิดอยู่ = ไม่ถอดภาพ ไม่อัปโหลด
- repo เป็นสาธารณะ: ห้าม commit ไฟล์บิลจริง ภาพบิลจริง ชื่อพนักงาน คีย์ หรือ URL ลับ; commit ได้เฉพาะแม่แบบภาพคำว่า "ใบเสร็จรับเงิน"
- เก็บรูปที่ Worker 90 วัน; ลิงก์รูปใช้คีย์สุ่ม 24 ตัว
- PNG ไม่เกิน 700 KB (หลังถอด base64); body ของ `/member/api/receipts` ไม่เกิน 1 MB ส่วนเส้นทางอื่นคง 256 KB
- ข้อความบนหน้าจอเป็นภาษาไทย
- ทดสอบ: `npm test` ที่ราก และ `npm test` + `npm run smoke` ใน `cloudflare-member` (smoke ต้องมี `wrangler dev` ตามคำอธิบายในไฟล์)
- ห้าม `npx electron .` จาก source
- branch `feat/member-receipt-image` จาก `catalog/main`; ไม่ push/merge/deploy/release จนกว่าเจ้าของร้านสั่ง

## Review Focus

1. ไฟล์เก่าค้างในโฟลเดอร์ (แอปเพิ่งเปิด) ขณะมีคนยืนยันอยู่ → ต้องไม่ส่ง (Task 3)
2. ไฟล์ที่คัดลอกมาครึ่งใบ (จบที่ segment แรก) → ต้องไม่ส่งใบครึ่ง (Task 1)
3. พิมพ์สำเนาบิลเก่าขณะมีคนยืนยันอยู่ → ต้องไม่ส่ง และการยืนยันยังอยู่ (Task 1, 3)
4. POS พิมพ์บิลเดียวกันสองงานติดกัน → ส่งครั้งเดียว (Task 2)
5. Worker ยังเป็นรุ่นเก่าตอนแอปรุ่นใหม่ส่งรูป → บิลถูกทิ้งเป็น `permanent`; ป้องกันด้วยลำดับ deploy (Task 6)

---

### Task 1: ถอดภาพใบเสร็จ

**Files:**
- Create: `member/receipt-image.js`, `member/receipt-header.json`, `scripts/receipt-image-check.js`
- Test: `test/receipt-image.test.js`

**Interfaces:**
- Produces: `readReceiptImage(buf: Buffer, template = require('./receipt-header.json')) -> { png: Buffer, hash: string, width: number, height: number } | null`
  - `hash` = 16 ตัวแรก (ตัวใหญ่) ของ SHA-256 ของแถว raster ดิบ
  - `template` = `{ width: number, height: number, rows: string /* base64, 1 bit ต่อจุด */ }`

- [ ] **Step 0: ขอไฟล์ใบยกเลิกบิลจากร้าน** (เมนูถาดเก็บตัวอย่างบิล) เทียบกับใบเสร็จ หาบรรทัดที่ต่าง เพิ่มกฎปฏิเสธและเทสต์ `ใบยกเลิก → null` ถ้าในภาพไม่มีอะไรต่าง ให้หยุดและถามเจ้าของร้านก่อนทำต่อ
- [ ] **Step 1: เขียนเทสต์** โดยมีตัวช่วย `makeJob(lines, { truncateAfterSegment })` ในไฟล์เทสต์ สร้างงาน `GS 8 L` จากบรรทัดภาพสังเคราะห์ (ชื่อร้าน, หัวบิลจากแม่แบบ, เนื้อหา) + `GS ( L 02 00 30 32` + `ESC J`
  - `ต้นฉบับ → ได้ PNG`: `assert.equal(r.width, 568); assert.match(r.hash, /^[0-9A-F]{16}$/); assert.deepEqual(r.png.subarray(0,4), Buffer.from([137,80,78,71]))`
  - `สองส่วนต่อกันสูงเท่าผลรวม`: `assert.equal(r.height, h1 + h2)`
  - `สำเนา (มีบรรทัดคั่นก่อนหัวบิล) → null`
  - `ครึ่งใบ (จบหลัง segment แรกด้วยคำสั่ง print ไม่มี ESC J) → null`
  - `เติมศูนย์ท้ายไฟล์ (spooler จองพื้นที่) → null`
  - `ไฟล์ EMF / ข้อความ / buffer ว่าง → null` (ไม่ throw)
  - `กว้างไม่เท่าแม่แบบ → null`
  - `เนื้อหาต่างกันหนึ่งจุด → hash ต่าง`
- [ ] **Step 2:** `node test/receipt-image.test.js` → FAIL (ไม่มีโมดูล)
- [ ] **Step 3: เขียน `readReceiptImage`** — อ่านทุก segment (`m=0x30, fn=0x70`), inflate, ต่อแถว; "บรรทัด" = แถวติดกันที่มีหมึก; ยอมรับเมื่อบรรทัดที่สองตรงแม่แบบทุกจุด; ท้าย buffer ต้องเป็นคำสั่ง print ตามด้วย `ESC J n` อย่างน้อยหนึ่งครั้งเท่านั้น; PNG เป็น grayscale 8 บิต
- [ ] **Step 4:** เขียน `scripts/receipt-image-check.js <out.spl...>` พิมพ์ `รับ <height> <hash>` หรือ `ไม่รับ` ต่อไฟล์; สร้าง `receipt-header.json` จากบรรทัดที่สองของบิลต้นฉบับจริง (ไฟล์อยู่นอก repo)
- [ ] **Step 5:** `node test/receipt-image.test.js` → PASS; รันสคริปต์กับไฟล์จริง → 00110, 00113, 00116 รับ; 00124 (สำเนา) ไม่รับ; เปิดดู PNG ที่ได้ 1 ใบ
- [ ] **Step 6:** Commit `feat: decode raster receipt into PNG`

### Task 2: ช่องทางภาพใน bill-source

**Files:**
- Modify: `fortune/bill-source.js`, `fortune/fortune-main.js` (จุดสร้าง `createBillSource`)
- Test: `test/bill-reader.test.js` (ส่วน bill-source)

**Interfaces:**
- Consumes: `readReceiptImage`
- Produces: `createBillSource({ ..., readImage = null, onImage = null })`; `onImage({ png, hash, capturedAt: number /* mtimeMs */ })`; `fortune-main` เรียก `ctx.member.onReceiptImage(img)` ใน try/catch

- [ ] **Step 1: เขียนเทสต์** ด้วยโฟลเดอร์ชั่วคราวและ `now` จำลอง
  - `ไฟล์นิ่งครบ settleMs → onImage ครั้งเดียว` พร้อม `capturedAt === mtimeMs`
  - `ไฟล์ยังโตอยู่ → ไม่เรียก`
  - `สองไฟล์เนื้อหาเดียวกัน → เรียกครั้งเดียว`
  - `บิลภาพไม่เข้าคิวคูปอง`: `assert.deepEqual(src.take(5), []); assert.equal(src.pending(), 0)`
  - `onImage throw → poll ไม่ล้ม`
- [ ] **Step 2:** `node test/bill-reader.test.js` → FAIL
- [ ] **Step 3: แก้ `poll()`** — เรียก `readImage` เฉพาะเมื่อ `readBill` คืน null; จำ hash ล่าสุด 200 ค่า
- [ ] **Step 4: ต่อสายใน `fortune-main.js`** — `readImage` คืน null เมื่อ `memberWants()` เป็นเท็จ (ตรวจทุกครั้ง ไม่ใช่ตอนสร้าง)
- [ ] **Step 5:** `npm test` → PASS ทั้งหมด
- [ ] **Step 6:** Commit `feat: emit raster receipts from bill source`

### Task 3: แนบกับสมาชิกและส่ง

**Files:**
- Modify: `member/session.js`, `member/index.js`, `fortune/fortune-main.js` (export `billHelperOk`), `main.js` (จุดเรียก `member.init`), `member/settings.html`
- Test: `test/member-session.test.js`, `test/member-flow.test.js`

**Interfaces:**
- Produces: `sessions.consume({ billAt } = {})` — คืน null โดยไม่เปลี่ยนสถานะ เมื่อ `billAt < now - 60000` หรือ (`confirmed` และ `billAt < at - 10000`); ไม่ส่ง `billAt` = พฤติกรรมเดิม
- Produces: `member.onReceiptImage({ png, hash, capturedAt }) -> Promise<{ sent: boolean, reason?: 'off'|'no_member'|'too_big' }>`
- Produces: payload `{ kind: 'image', receiptId, branch, billNo: 'IMG-' + hash, posId, issuedAt: capturedAt, image: <base64>, sessionId }`
- Produces: `fortune.billHelperOk() -> boolean` (heartbeat อายุ < 5000 ms); `member.init({ billHelperOk })`; `getState().helperOk`

- [ ] **Step 1: เขียนเทสต์ session**
  - `บิลเก่ากว่าการยืนยัน → null และ state ยังเป็น confirmed`
  - `บิลหลังยืนยัน → { sessionId, nickname }`
  - `ไฟล์อายุเกิน 60 วินาที ขณะ waiting → null และ QR ไม่หมุน`
- [ ] **Step 2: เขียนเทสต์ flow**
  - `มีสมาชิก → outbox มี 1 รายการ kind 'image' และมี sessionId`
  - `ไม่มีสมาชิก → { sent:false, reason:'no_member' } และ outbox ว่าง`
  - `ระบบปิด → reason 'off'`
  - `PNG > 700*1024 → reason 'too_big' และ session ยังอยู่`
  - `QR ท้ายกระดาษไม่ถูกสร้าง`: `ctx.renderQr` ไม่ถูกเรียก
- [ ] **Step 3:** `node test/member-session.test.js; node test/member-flow.test.js` → FAIL
- [ ] **Step 4: เขียนโค้ด** ตาม interface; ใช้ `receiptForBill` + `outbox` + `drain` เดิม
- [ ] **Step 5: สถานะตัวช่วย** — เมื่อเปิดระบบสมาชิกและ `helperOk === false` เมนูถาดต่อท้าย `· ตัวอ่านบิลไม่ทำงาน` และหน้าตั้งค่าแสดง `ตัวช่วยอ่านบิลไม่ทำงาน — ติดตั้งจากหน้าตั้งค่าเซียมซี`
- [ ] **Step 6:** `npm test` → PASS
- [ ] **Step 7:** Commit `feat: send receipt image to confirmed member`

### Task 4: Worker รับ เก็บ และส่งรูป

**Files:**
- Modify: `cloudflare-member/src/core.js`, `member-do.js`, `index.js`
- Test: `cloudflare-member/test/core.test.mjs`, `member-smoke.mjs`

**Interfaces:**
- Consumes: payload จาก Task 3
- Produces: ตาราง schema v4 `receipt_images (receipt_id TEXT PRIMARY KEY, image_key TEXT UNIQUE NOT NULL, png_base64 TEXT NOT NULL, created_at INTEGER NOT NULL)`
- Produces: `receiptView` ของบิลรูป `{ ..., kind: 'image', imageKey: string|null, total: null }` (แถว `receipts.total` เก็บ 0)
- Produces: `GET /member/img/<imageKey>.png` → `image/png`, 404 เมื่อไม่มี/หมดอายุ
- Produces: `receiptMessage(view, { env, origin }) -> object` — รูป: `{ type:'image', originalContentUrl, previewImageUrl }` (URL เดียวกัน); อื่น ๆ: `receiptFlex` เดิม ใช้ทั้งตอน push และตอบ webhook

- [ ] **Step 1: เทสต์ core** — `validateReceipt` กับ `kind:'image'`: ผ่านเมื่อ PNG ถูกต้องและมี `sessionId`; `bad_image` เมื่อไม่ใช่ PNG หรือเกิน 700 KB; `no_session` เมื่อไม่มี `sessionId`; `wrong_branch` ตามเดิม
- [ ] **Step 2: เทสต์ smoke** — ส่งบิลรูปพร้อม session → `member.bound === true`; `GET /member/img/<key>.png` ได้ไบต์ตรงกับที่ส่ง; คีย์มั่ว → 404; ส่งซ้ำ → `existing: true` ไม่ push ซ้ำ; body 300 KB ที่เส้นทางอื่นยังได้ 413
- [ ] **Step 3:** `npm test` ใน `cloudflare-member` → FAIL
- [ ] **Step 4: เขียนโค้ด** — `IMAGE_KEEP_DAYS = 90` ลบใน `maybePurge`
- [ ] **Step 5:** `npm test` และ `npm run smoke` → PASS
- [ ] **Step 6:** Commit `feat(worker): store and push receipt images`

### Task 5: หน้า LIFF

**Files:**
- Modify: `cloudflare-member/src/liff-page.js`
- Test: `cloudflare-member/test/member-smoke.mjs`

**Interfaces:**
- Consumes: `receiptView` ของ Task 4; `myReceipts` คืน `{ ..., image: true, total: null }` สำหรับบิลรูป

- [ ] **Step 1: เทสต์** — `claim` โดยเจ้าของได้ `imageKey`; คนอื่นได้ `taken`; `my-receipts` มีรายการ `image: true`
- [ ] **Step 2:** `npm run smoke` → FAIL
- [ ] **Step 3: เขียนโค้ด** — หน้าใบเสร็จแสดง `<img>` เต็มความกว้าง; ถ้า `imageKey` เป็น null แสดง `รูปใบเสร็จหมดอายุแล้ว`; รายการแสดง `ดูรูป` แทนยอด
- [ ] **Step 4:** `npm run smoke` → PASS
- [ ] **Step 5:** Commit `feat(liff): show receipt image`

### Task 6: ขึ้นใช้งาน (ทุกข้อรอคำสั่งเจ้าของร้าน)

- [ ] เปิด PR
- [ ] merge แล้ว **deploy Worker ก่อน** (`npx wrangler deploy` ใน `cloudflare-member`)
- [ ] ปล่อยรุ่นแอป (skill `release-checklist`)
- [ ] ที่ร้าน: ตั้งค่าเซียมซี → "อ่านบิลอัตโนมัติ" ต้องขึ้น `● ตัวช่วยทำงานอยู่` (ถ้าบอกว่าเวอร์ชันเก่า กดติดตั้ง/อัปเดต); ขาย 5 บิลต้องมีไฟล์ `.SPL` ใหม่ครบ 5 ใน `C:\ProgramData\PosHero\spool-live` → ขายจริง 5 บิลด้วยเบอร์ของเจ้าของร้าน (สด, โอน, บิลยาว ≥20 รายการ, ส่วนลด, พิมพ์สำเนา) → 4 บิลแรกเข้า LINE สำเนาไม่เข้า
- [ ] ที่ร้าน: ยกเลิกบิล 1 ใบ ดูว่ามีใบที่ถูกส่งโดยไม่ควรส่งหรือไม่
- [ ] เทียบรูปใน LINE กับกระดาษ 20 บิลแรก

**เกณฑ์ผ่าน:** ไม่มีบิลผิดคนหรือสำเนาถูกส่ง และบิลสมาชิกเข้า LINE ครบ ถ้าไม่ผ่าน ให้ปิดระบบสมาชิกในหน้าตั้งค่า

# คลิป TikTok แนวตั้งบนจอลูกค้า (ชิ้นที่ 1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** คลิปแนวตั้งของร้านเล่นวนตอนจอว่างตามแบบ A ตั้งเสียงได้ทีละคลิป และหน้าสแกนสินค้าแสดงเฉพาะภาพโฆษณา

**Architecture:** แก้เฉพาะโมดูล `ADS` และ `idleAd()` ใน `qrlock/display.html` ข้อมูลยังมาจาก `ads.json` และโฟลเดอร์โฆษณาเดิม
- เมื่อโฆษณาที่ขึ้นจอเป็นแนวตั้ง ช่องโฆษณาเต็มจอกับ section ได้ class `portrait` แล้ว CSS สลับเป็นแบบ A
- วิดีโอที่ไม่ตั้ง `seconds` เปลี่ยนชิ้นเมื่อเล่นจบ (`ended`)
- ไม่มีแอป Android ในชิ้นนี้

**Tech Stack:** HTML/CSS/JS ล้วนใน display.html (ES5 ในโมดูล ADS), เทสต์ด้วย node `vm` + `assert`, `npm test` (run-all)

**Spec:** `docs/superpowers/specs/2026-12-04-customer-display-app-design.md` (หัวข้อ 3, 4 และลำดับการทำข้อ 1)

## Global Constraints
- ห้ามแตะ logic รับเงิน: inbox, LAN relay, UDP, Pushbullet, พิมพ์สลิป, `qrlock-main.js` ส่วน QR
- โมดูล ADS เขียนแบบ ES5 (`var`, `function`) เหมือนเดิม ห้ามมีคอมเมนต์ `//` ต่อท้ายบรรทัดที่ประกาศตัวแปร (เคยกลืนตัวแปรจนพังมาแล้วใน catalog.36)
- `display.html` เป็น CRLF ต้องเก็บ CRLF ไว้ตอนแก้
- ข้อความบนจอเป็นภาษาไทย ชื่อร้าน "อึ้งลักเส็ง"
- หน้าจ่ายเงิน หน้า QR และหน้าขอบคุณ ห้ามมีโฆษณาหรือคลิป
- เสียงดังเฉพาะหน้า `idle` และเฉพาะรายการที่ `sound` เป็นจริง
- ทำงานบน branch ใหม่ `feat/display-tiktok-clips` ที่แตกจาก `catalog/main` (08b8b72) ห้าม push ลง main จนเจ้าของอนุมัติให้ออกเวอร์ชัน

## Review Focus
1. **เบราว์เซอร์บล็อกการเล่นพร้อมเสียง** (Chrome ที่ยังไม่มีใครแตะจอ): คลิปต้องยังเล่นต่อแบบเงียบ ห้ามค้างที่ภาพแรก → Task 2 ขั้นตรวจบน Edge headless
2. **คลิปเสียหายหรือโหลดไม่ได้** ในรายการที่ไม่ตั้ง `seconds`: ห้ามค้างรอ `ended` ตลอดไป ต้องข้ามไปชิ้นถัดไป → Task 2 (error ข้ามภายใน 1 วินาที และมีตัวจับเวลาสำรอง)
3. **ออกจากหน้าจอว่างกลางคลิปที่มีเสียง** (แคชเชียร์เริ่มสแกน): เสียงต้องหยุดทันที → Task 2 ขั้นตรวจ (หลังวาดหน้าใหม่ วิดีโอเดิมต้อง `paused` หรือไม่อยู่ใน DOM แล้ว)
4. **มีโฆษณาชิ้นเดียวที่เป็นคลิป auto:** ต้องเล่นวนซ้ำได้ ไม่ใช่หยุดที่เฟรมสุดท้าย → Task 2
5. **เถ้าแก่พิมพ์ `"sound": "true"` เป็นข้อความ:** ต้องถือว่ามีเสียง → Task 1

---

### Task 1: กฎข้อมูลโฆษณา (sound, auto, items เฉพาะภาพ, ความยาวรอบ)

**Files:**
- Modify: `qrlock/display.html` (โมดูล ADS บรรทัดประมาณ 236–315: `norm`, `eligible`, `load`, `cycleMs`, return)
- Test: `test/display-page-script.test.js`
- Commit พร้อมกัน: `docs/superpowers/specs/2026-12-04-customer-display-app-design.md`, แผนนี้

**Interfaces:**
- Produces: รายการที่ผ่าน `norm(a)` มีฟิลด์เพิ่ม
  - `sound: boolean` เป็นจริงเมื่อเป็นวิดีโอ และ `a.sound === true || a.sound === 'true'`
  - `auto: boolean` เป็นจริงเมื่อเป็นวิดีโอและไม่ได้ตั้ง `seconds` ที่ถูกต้อง (3–300)
  - `dur: number|undefined` ความยาวคลิปเป็นวินาที เติมเมื่อโหลด metadata แล้ว
  - `portrait: boolean|undefined` เติมพร้อม `dur`
- Produces: `ADS.peek(screen) -> Array<item>` คืนผลของ `eligible(screen)` ใช้ในเทสต์และ debug
- Produces: `ADS.cycleMs(screen)` ใช้ `a.auto ? (a.dur || 15) : a.sec` ต่อชิ้น

- [ ] **Step 1: แตก branch**

Run: `git switch -c feat/display-tiktok-clips catalog/main` (ถ้าไม่มี remote-tracking ให้ `git fetch catalog` ก่อน)
Expected: อยู่บน branch ใหม่ และ `git log -1` เป็น 08b8b72

- [ ] **Step 2: แก้เทสต์ให้คาดหวังกฎใหม่ (ต้อง fail)**

ใน `test/display-page-script.test.js` เปลี่ยน fixture และ assertion เป็นแบบนี้:

```js
{ file: 'a.jpg', seconds: 5, screens: ['idle'], sound: true },          // รูป → sound ต้องเป็น false
{ file: 'b.mp4', seconds: 7, screens: ['idle', 'items'], sound: 'true' }, // ข้อความ "true" ก็นับ
{ file: 'tt.mp4', screens: ['idle'] },                                    // ไม่ตั้ง seconds → auto
{ file: 'p.png', screens: ['items'] },
{ file: 'c.png', screens: ['thanks'] },
// ...
assert.strictEqual(ADS.has('items'), true);
assert.deepStrictEqual(ADS.peek('items').map((a) => a.file), ['p.png']); // วิดีโอถูกตัดออกจาก items
const byFile = Object.fromEntries(ADS.peek('idle').map((a) => [a.file, a]));
assert.strictEqual(byFile['a.jpg'].sound, false);
assert.strictEqual(byFile['b.mp4'].sound, true);
assert.strictEqual(byFile['tt.mp4'].auto, true);
assert.strictEqual(byFile['b.mp4'].auto, false);
assert.strictEqual(ADS.cycleMs('idle'), (5 + 7 + 15) * 1000); // tt.mp4 ยังไม่รู้ความยาว → 15
```

stub `document.createElement` ต้องคืน object ที่รับ `preload`, `muted`, `src` และ `onloadedmetadata` ได้ (object ธรรมดาก็พอ)

- [ ] **Step 3: รันให้เห็นว่า fail**

Run: `node test/display-page-script.test.js`
Expected: FAIL (`ADS.peek is not a function` หรือ assertion เรื่อง items)

- [ ] **Step 4: แก้โมดูล ADS**
- `norm`: เพิ่มฟิลด์ `sound` และ `auto` ตาม Interfaces ถ้าเป็น auto ให้ `sec` คงค่า 15 ไว้เป็นค่าสำรอง
- `eligible`: ตัดวิดีโอออกเมื่อ `screen === 'items'`
- `load`: หลังตั้ง `list` ใหม่ ให้สร้าง `<video preload="metadata" muted>` ชั่วคราวต่อรายการวิดีโอแต่ละตัว เมื่อ `onloadedmetadata` ให้เติม `a.dur = v.duration` และ `a.portrait = v.videoHeight > v.videoWidth` แล้วล้าง `v.src`
  - ทำเฉพาะรอบที่ `sig` เปลี่ยน และห่อด้วย try/catch
  - ระวัง `sig` เปรียบเทียบด้วย `JSON.stringify` ของรายการ จึงต้องคำนวณ `sig` ก่อนเติม dur
- `cycleMs`: เปลี่ยนตามที่ระบุใน Interfaces
- return: เพิ่ม `peek`

- [ ] **Step 5: รันให้ผ่าน**

Run: `node test/display-page-script.test.js && npm test`
Expected: `display-page-script: ok` และ run-all ผ่านทุกไฟล์ (36/36 หรือมากกว่า)

- [ ] **Step 6: Commit**

```bash
git add qrlock/display.html test/display-page-script.test.js docs/superpowers
git commit -m "จอลูกค้า: ads.json รองรับ sound/คลิปยาวตามจริง, หน้าตะกร้าแสดงเฉพาะภาพ"
```

---

### Task 2: เล่นคลิป (เสียง, เปลี่ยนชิ้นเมื่อจบ, แบบ A แนวตั้ง)

**Files:**
- Modify: `qrlock/display.html` (`paint`, `schedule`, `idleAd()` บรรทัดประมาณ 368–374 และ CSS ช่วงโฆษณาบรรทัดประมาณ 210–218)

**Interfaces:**
- Consumes: `a.sound`, `a.auto`, `a.dur`, `a.portrait` จาก Task 1
- Produces: class `portrait` บน `.adslot.full` และบน `section.s-hero.has-ad` ขณะที่ชิ้นที่ขึ้นจอเป็นแนวตั้ง
  - เช็กจาก `videoHeight > videoWidth` เมื่อ loadedmetadata หรือ `naturalHeight > naturalWidth` เมื่อรูปโหลดเสร็จ
  - ใช้ `a.portrait` ทันทีถ้ารู้อยู่แล้ว เพื่อไม่ให้หน้ากระพริบ
- Produces: บล็อก `.idle-hero` ใหม่ใน `idleAd()` เรียงก่อน `.adslot`
  - ข้างในคือ `medal(170, risuVid('welcome','wave') หรือภาพนิ่ง)` และ `.hero-txt` ที่มี "ยินดีต้อนรับค่ะ", ชื่อร้าน, 黄六盛
  - ปกติซ่อนไว้ และแสดงเมื่อ section เป็น `portrait`

- [ ] **Step 1: `paint(el, a, fade)`**
- **เสียง:** ถ้า `a.sound` และ `el.getAttribute('data-screen') === 'idle'` ให้ตั้ง `n.muted = false` และไม่ใส่ attribute `muted` ถ้าไม่เข้าเงื่อนไข ให้คงแบบเดิมที่ปิดเสียง
- **ถ้า `play()` reject:** ตั้ง `n.muted = true` แล้วเรียก `play()` อีกครั้ง เพื่อให้คลิปเล่นต่อแบบเงียบ
- **คลิป auto:** `n.loop = false`
- **class portrait:** ตั้งตามที่ระบุใน Interfaces

- [ ] **Step 2: เปลี่ยนชิ้นเมื่อคลิป auto เล่นจบ**
- ใน `paint` เมื่อเป็น auto ให้ฟัง `ended` แล้วเรียก `step(screen)` และฟัง `error` แล้วเรียก `step` หลัง 1000 ms
- ใน `schedule` ถ้าเป็น auto ให้ตั้งตัวจับเวลาสำรองที่ `((a.dur || 300) + 2) * 1000` แทน `a.sec * 1000`
- ถ้า `step` ถูกเรียกซ้ำ (จาก ended และตัวจับเวลา) ต้องเลื่อนแค่ชิ้นเดียว ให้ `clearTimeout(tm[screen])` ใน step และไม่สนใจ `ended` จาก element ที่ไม่อยู่ใน DOM แล้ว
- มีชิ้นเดียว: `step` วาดชิ้นเดิมใหม่ ซึ่งก็คือเล่นวนนั่นเอง

- [ ] **Step 3: ทำ markup และ CSS ของแบบ A**
- เพิ่ม `.idle-hero` ใน `idleAd()`
- CSS (landscape, `min-width:900px`) ใช้ค่าเดียวกับภาพจำลอง:
  - `.s-hero.has-ad.portrait` เป็น flex แถว จัดกลาง `gap: calc(40 * var(--u))` พื้นแดง
  - `.adslot.full.portrait` เปลี่ยนจาก absolute เป็น `position: relative; height: 92vh; aspect-ratio: 9/16; inset: auto`
  - กรอบทอง `calc(4*var(--u))` มุมโค้ง `calc(18*var(--u))`
  - `.idle-hero` แสดงเป็นคอลัมน์จัดกลาง
  - `.idle-badge` ซ่อนเมื่อเป็น portrait
- จอแนวตั้งหรือแคบ: ให้คลิปเต็มช่องแบบเดิม (cover) และไม่ต้องทำแบบ A

- [ ] **Step 4: ตรวจบนหน้าเว็บจริง**
1. เตรียมโฟลเดอร์ทดสอบที่มีไฟล์เหล่านี้ แล้วรัน `node <scratchpad>/cd-idle.js . 8096 <โฟลเดอร์ทดสอบ>`
   - `tt.mp4` คลิปแนวตั้ง 9:16 ยาวประมาณ 8 วินาที มีเสียง สร้างด้วย ffmpeg จาก `risu-paid.mp4` + `sine`
   - `01-welcome-idle.jpg` จาก customer-ads-sample
   - `ads.json` ที่มี `tt.mp4` (`screens: ["idle"]`, `sound: true`) และรูปที่มี `seconds: 5`
2. ใช้ CDP (`cdp-eval.js` บน Edge headless) ตรวจ:
   - ตอนคลิปขึ้นจอ `section.s-hero.portrait` มีอยู่ และ `.idle-hero` มองเห็นได้
   - กล่องคลิปสูงประมาณ 92% ของ viewport และอัตราส่วน 9/16 คลาดไม่เกิน 2%
   - ไม่ได้แตะจอ: `video.ad.muted === true` และ `paused === false` (Review Focus 1)
   - เลื่อนไปรูปภายใน 1 วินาทีหลังคลิปจบ (`ended`) และตอนนั้น `portrait` หายไป
   - เปลี่ยน `tt.mp4` เป็นไฟล์เสีย (เขียนข้อความลงไป) แล้วต้องข้ามไปชิ้นถัดไปภายใน 2 วินาที (Review Focus 2)
   - เหลือ `tt.mp4` ชิ้นเดียวใน ads.json แล้วต้องเล่นซ้ำหลังจบ (Review Focus 4)
3. แคปภาพหน้าจอ 1920×1200 เทียบกับภาพจำลอง A.png ใน scratchpad

Expected: ผ่านทุกข้อ ส่วนเรื่องเสียงพิสูจน์ด้วยสถานะ `muted` เพราะ headless ฟังเสียงไม่ได้

- [ ] **Step 5: ตรวจว่าเสียงหยุดเมื่อออกจากหน้าจอว่าง (Review Focus 3)**

ใช้ `cd-demo.js` (ใส่ `ADS_DIR` เป็นโฟลเดอร์ทดสอบ) จำลองให้ ads phase อยู่ระหว่างเล่น `tt.mp4` แล้วยิงสินค้า
Expected: หลังวาดหน้าตะกร้า ไม่มี `video.ad` ที่ `!paused` เหลืออยู่ใน document และช่อง items แสดงเฉพาะรูป

- [ ] **Step 6: รันเทสต์ทั้งหมดและ commit**

Run: `npm test`
Expected: ผ่านทุกไฟล์

```bash
git add qrlock/display.html
git commit -m "จอลูกค้า: คลิปแนวตั้งตอนจอว่างแบบ A, เปิดเสียงรายคลิป, เปลี่ยนชิ้นเมื่อคลิปจบ"
```

---

### Task 3: คู่มือโฆษณา และตรวจบนแท็บเล็ต

**Files:**
- Modify: `docs/customer-ads.md`

- [ ] **Step 1: แก้คู่มือ**
- **ตาราง idle:** คลิปหรือรูปแนวตั้ง (9:16 เช่น 1080×1920) จะแสดงคู่กับริสุซังแบบแบ่งจอ ส่วนแนวนอน 1920×1200 แสดงเต็มจอเหมือนเดิม
- **ตาราง items:** เฉพาะรูป ไฟล์วิดีโอถูกข้าม
- **ฟิลด์ใหม่:**
  - `sound` (`true` = เปิดเสียง เฉพาะหน้าจอว่าง)
  - วิดีโอที่ไม่ใส่ `seconds` จะเล่นจนจบคลิปแล้วค่อยเปลี่ยน
- **คำเตือนลิขสิทธิ์:** คลิปที่ใช้เพลงจากคลังเพลงของ TikTok อย่าตั้ง `sound: true` เพราะสิทธิ์เพลงครอบคลุมเฉพาะในแอป TikTok
- **เคล็ดลับ:** ใช้ไฟล์ต้นฉบับจากมือถือ (ไม่มีลายน้ำ) mp4 H.264 ไม่เกิน 20 MB
- **หมายเหตุ:** ในเบราว์เซอร์ Chrome เสียงจะดังหลังมีคนแตะจอ 1 ครั้ง ส่วนในแอปจอลูกค้า (ชิ้นที่ 2) จะดังเองทันที

- [ ] **Step 2: ตรวจบนแท็บเล็ตจริง**

เสียบแท็บเล็ตผ่าน ADB แล้วตั้ง `adb reverse tcp:8080 tcp:8080` จากนั้นรันเซิร์ฟเวอร์ทดสอบที่พอร์ต 8080 ด้วยโฟลเดอร์ทดสอบ แล้วเปิด `/display` ใน Chrome ของแท็บเล็ต แตะจอ 1 ครั้ง
Expected:
- คลิปแนวตั้งขึ้นแบบ A และได้ยินเสียง
- เริ่มบิลแล้วเสียงหยุด
- ช่องขวาของหน้าตะกร้าเป็นรูป
- console ไม่มี error นอกจาก favicon 404

- [ ] **Step 3: Commit และรอเจ้าของอนุมัติก่อนออกเวอร์ชัน**

```bash
git add docs/customer-ads.md
git commit -m "docs: คู่มือคลิปแนวตั้ง/เสียงบนจอลูกค้า"
```

การออกเวอร์ชัน `1.9.0-catalog.37` ให้ทำตาม release-checklist: bump package.json, push `catalog HEAD:main`, `npm run release`, un-draft แบบ prerelease แล้วตรวจ latest.yml **ทำเฉพาะเมื่อเจ้าของสั่งเท่านั้น**

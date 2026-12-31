# แอปจอลูกค้า Android (ชิ้นที่ 2–3) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** แอป "จอลูกค้า" เป็นหน้าจอหลักของแท็บเล็ต เปิดหน้าจอลูกค้าจากเคาน์เตอร์แบบเต็มจอ และอัปเดตตัวเองจากเคาน์เตอร์โดยไม่ต้องกด

**Architecture:**
- แอป Kotlin ล้วนใน `display-app/` มี Activity หลัก (HOME) ที่มี WebView และ Activity ตั้งค่า
- ตรรกะที่ไม่ผูกกับ Android อยู่ใน `Logic.kt` และเทสต์ด้วย JUnit
- เคาน์เตอร์เสิร์ฟ `/app/version.json` และ `/app/display.apk` จาก `qrlock/app/`
- สคริปต์ `npm run build:display-app` สร้าง APK ที่เซ็นแล้วพร้อม version.json มาวางให้

**Tech Stack:** AGP 8.5.2, Kotlin 1.9.24, Gradle 8.7 (wrapper ชุดเดียวกับ `D:\Claude\android-app`), JDK 17, compileSdk/targetSdk 34, minSdk 26, zxing-android-embedded 4.3.0, JUnit 4

**Spec:** `docs/superpowers/specs/2026-12-04-customer-display-app-design.md` (หัวข้อ 1, 2 และลำดับข้อ 2–3)

## Global Constraints
- ห้ามแตะ logic รับเงิน
- คีย์เซ็นและรหัสอยู่ที่ `~/.pos-hero-display/` เท่านั้น ห้ามเข้า repo (repo เป็น public)
- applicationId `com.poshero.display` ชื่อแอป "จอลูกค้า"
- User-Agent ต่อท้ายด้วย `PosHeroDisplay/<versionName>`
- ข้อความในแอปเป็นภาษาไทยทั้งหมด
- ห้ามรัน `npx electron .`

## Review Focus
1. **เคาน์เตอร์ปิดอยู่ตอนเปิดแอป หรือ Wi-Fi หลุด:** ต้องขึ้นหน้า "กำลังเชื่อมต่อ…" แล้วลองใหม่เอง ห้ามค้างที่หน้า error ของ WebView → Task 2
2. **อัปเดตตอนมีบิลค้าง:** ต้องรอจนจอว่างก่อน → Task 3 (`window.posDisplayIdle()`)
3. **ไฟล์ APK บนเคาน์เตอร์เสียหรือดาวน์โหลดไม่ครบ:** ต้องไม่ติดตั้ง ใช้การตรวจ sha256 → Task 3 (`Logic.sha256Hex` + เทสต์)
4. **QR ที่สแกนไม่ใช่ลิงก์จอลูกค้า:** ต้องปฏิเสธพร้อมข้อความ → Task 1 (`Logic.parseCounterUrl` + เทสต์)
5. **ลืม PIN:** ต้องล้างค่าแอปผ่าน `adb shell pm clear com.poshero.display` ได้ เขียนไว้ใน README ของแอป → Task 2

---

### Task 1: โครงแอป + Logic + เทสต์

**Files:**
- Create: `display-app/{settings.gradle,build.gradle,gradle.properties,gradlew,gradlew.bat,gradle/wrapper/*,version.properties,README.md}`
- Create: `display-app/app/build.gradle`, `display-app/app/src/main/java/com/poshero/display/Logic.kt`
- Test: `display-app/app/src/test/java/com/poshero/display/LogicTest.kt`
- Modify: `.gitignore` (เพิ่ม `display-app/**/build/`, `display-app/.gradle/`, `display-app/local.properties`)

**Interfaces (Produces):**
- `Logic.parseCounterUrl(text: String): String?` รับ `http://<host>:<port>/display` หรือ `<ip>` หรือ `<ip>:<port>` แล้วคืน `http://host:port/display` ถ้าไม่มีพอร์ตใช้ 8080 รูปแบบอื่นคืน null
- `Logic.baseOf(displayUrl: String): String` คืน `http://host:port`
- `Logic.shouldUpdate(installedCode: Int, json: String): Remote?` คืน `data class Remote(val code: Int, val name: String, val sha256: String)` เมื่อ code ใหม่กว่าและ sha256 มี 64 hex ไม่อย่างนั้นคืน null (JSON เสียก็คืน null)
- `Logic.sha256Hex(bytes: ByteArray): String`
- `Logic.pinOk(saved: String?, typed: String): Boolean` PIN ต้องเป็นตัวเลข 4 หลักที่ตรงกัน และถ้ายังไม่ได้ตั้ง PIN ให้คืน false

- [ ] เขียน LogicTest (`192.168.1.20` → `http://192.168.1.20:8080/display`; `http://10.0.0.5:8095/display` คืนค่าเดิม; `https://x.com/` → null; `hello` → null; shouldUpdate(3, `{"versionCode":4,...sha256 64 hex}`) ได้ code 4; shouldUpdate(4, เดิม) → null; JSON เสีย → null; sha256 ของ "abc" = `ba7816bf...15ad`)
- [ ] `gradlew testDebugUnitTest` → FAIL (ยังไม่มี Logic)
- [ ] เขียน Logic.kt
- [ ] `gradlew testDebugUnitTest` → PASS แล้ว commit

### Task 2: แอปจอลูกค้า (HOME + WebView + ตั้งค่า + เมนูลับ)

**Files:**
- Create: `display-app/app/src/main/AndroidManifest.xml`, `MainActivity.kt`, `SetupActivity.kt`, `res/values/strings.xml`, `res/mipmap-*/ic_launcher.png` (หน้าริสุซัง)
- Modify: `qrlock/display.html` (ถ้า UA เป็นแอป ให้ซ่อนป้าย "แตะหน้าจอ" และเพิ่ม `window.posDisplayIdle`)
- Test: `test/display-page-script.test.js` (ตรวจว่ามี `PosHeroDisplay` และ `posDisplayIdle`)

**ข้อตัดสินใจ:**
- **Manifest:** MainActivity มี intent-filter MAIN/LAUNCHER และ MAIN/HOME/DEFAULT ตั้ง `launchMode=singleTask`, `screenOrientation=sensorLandscape`, `usesCleartextTraffic=true`
- **สิทธิ์:** INTERNET, CAMERA, REQUEST_INSTALL_PACKAGES, UPDATE_PACKAGES_WITHOUT_USER_ACTION, RECEIVE_BOOT_COMPLETED (ไม่ใช้ แต่เผื่อไว้ ห้ามเพิ่มถ้าไม่ได้ใช้)
- **MainActivity:**
  - กันจอดับด้วย `FLAG_KEEP_SCREEN_ON` และซ่อนแถบระบบแบบ immersive sticky
  - WebView ตั้ง `mediaPlaybackRequiresUserGesture=false`, เปิด JS และ DOM storage, UA ต่อท้ายตามที่กำหนด
  - main frame error → ซ้อนหน้า "กำลังเชื่อมต่อเครื่องเคาน์เตอร์…" (พร้อม URL ตัวเล็ก) แล้ว reload ทุก 5 วิ จนโหลดสำเร็จ
  - ห้ามนำทางออกนอก host ของเคาน์เตอร์
  - ปุ่ม back ไม่ทำอะไร
  - ถ้าไม่มี URL ที่บันทึกไว้ ให้ไป SetupActivity
- **เมนูลับ:** กดค้างมุมซ้ายบน (96dp) 5 วิ แล้วขึ้นกล่องใส่ PIN เมนูมี
  - เปลี่ยนเคาน์เตอร์ / ตั้งค่า
  - โหลดหน้าใหม่
  - เช็กอัปเดตเดี๋ยวนี้
  - ตั้งค่า Android
  - เลือกแอปหน้าจอหลัก (`Settings.ACTION_HOME_SETTINGS`)
- **SetupActivity:**
  - ปุ่ม "สแกน QR จากเครื่องเคาน์เตอร์" (zxing) และช่อง IP
  - ช่อง PIN 4 หลัก ตอนแก้ไข ถ้าเว้นว่างจะใช้ PIN เดิม
  - ปุ่มบันทึก กดแล้วไป MainActivity
  - ปุ่ม "ตั้งเป็นหน้าจอหลัก"
- **ที่เก็บค่า:** SharedPreferences ชื่อ `display`, key `url` และ `pin`

- [ ] เทสต์หน้าเว็บ: เพิ่ม assertion ใน display-page-script ให้หน้าเว็บมี `PosHeroDisplay\/` และ `window.posDisplayIdle` → FAIL
- [ ] แก้ display.html → PASS และ `npm test` ผ่าน
- [ ] เขียนแอป → `gradlew assembleDebug` สำเร็จ
- [ ] ถ้ามีแท็บเล็ต ให้ติดตั้งและตรวจ: เต็มจอ เสียงคลิป หน้ากำลังเชื่อมต่อ (ปิดเซิร์ฟเวอร์) เมนูลับ และรีบูตแล้วเข้าจอลูกค้าเอง ถ้าไม่มีแท็บเล็ต ให้บันทึกเป็น ruling ว่าเลื่อนไป
- [ ] commit

### Task 3: อัปเดตเองผ่านเคาน์เตอร์

**Files:**
- Modify: `qrlock/display-server.js` (เพิ่ม `/app/version.json` แบบ no-store และ `/app/display.apk` ที่รองรับ Range จาก `assetsDir/app/`)
- Create: `test/display-app-update.test.js`
- Create: `display-app/app/src/main/java/com/poshero/display/Updater.kt`
- Create: `scripts/build-display-app.js` และ npm script `build:display-app`
- Create: `qrlock/app/display.apk` และ `qrlock/app/version.json` (เป็นผลจากสคริปต์และ commit ไว้)

**ข้อตัดสินใจ:**
- **เทสต์ฝั่งเซิร์ฟเวอร์:** ไม่มีไฟล์ → 404; มีไฟล์ → 200, `content-type` เป็น `application/json` และ `application/vnd.android.package-archive`; Range → 206; `/app/../display.html` และ `/app/other.apk` → 404
- **Updater:**
  - เช็กหลังเปิดแอป 60 วิ, ทุก 6 ชม., และเมื่อสั่งจากเมนู
  - ถ้า `Logic.shouldUpdate` คืน Remote ให้รอจน `posDisplayIdle()` เป็น true (ถามทุก 30 วิ นานสุด 2 ชม.)
  - ดาวน์โหลดลง cacheDir, ตรวจ sha256, แล้ว PackageInstaller session (`setRequireUserAction(USER_ACTION_NOT_REQUIRED)` เมื่อ API ≥ 31)
  - ผล `STATUS_PENDING_USER_ACTION` ให้เปิดหน้ายืนยันของ Android
- **สคริปต์ build:**
  - อ่าน `~/.pos-hero-display/keystore.properties` ถ้าไม่มีให้หยุดพร้อมคำแนะนำ
  - รัน `gradlew assembleRelease` (ส่งรหัสผ่าน `-P`)
  - คัดลอก APK ไปที่ `qrlock/app/display.apk` แล้วเขียน `version.json` `{versionCode, versionName, sha256, size}`
- **คีย์:** สร้างครั้งเดียวด้วย keytool ไว้ที่ `~/.pos-hero-display/display-release.jks` และแจ้งเจ้าของให้สำรอง

- [ ] เทสต์ display-app-update → FAIL
- [ ] แก้ display-server → PASS และ `npm test` ผ่าน
- [ ] เขียน Updater และสคริปต์ สร้างคีย์ รัน `npm run build:display-app` ได้ APK และ version.json
- [ ] เช็กว่า sha256 ใน version.json ตรงกับไฟล์จริง
- [ ] ถ้ามีแท็บเล็ต ให้ลอง v1 แล้วอัปเป็น v2 ผ่านเคาน์เตอร์ ถ้าไม่มี บันทึก ruling ว่าเลื่อนไป
- [ ] commit

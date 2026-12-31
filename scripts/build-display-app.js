#!/usr/bin/env node
'use strict';
// สร้าง APK แอปจอลูกค้า (เซ็นแล้ว) → qrlock/app/display.apk + version.json ให้เคาน์เตอร์เสิร์ฟ (แท็บเล็ตอัปเดตเอง)
//   npm run build:display-app            สร้างตาม display-app/version.properties
//   npm run build:display-app -- --init  สร้างคีย์เซ็นครั้งแรก (~/.pos-hero-display) — ต้องสำรองคีย์ไว้!
// คีย์/รหัสอยู่นอก repo เสมอ (repo นี้ public) และส่งให้ Gradle ทาง env ไม่ใช่ command line
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'display-app');
const KEYDIR = path.join(os.homedir(), '.pos-hero-display');
const PROPS = path.join(KEYDIR, 'keystore.properties');
const OUT = path.join(ROOT, 'qrlock', 'app');

function readProps(file) {
  const o = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([\w.]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) o[m[1]] = m[2];
  }
  return o;
}

function init() {
  if (fs.existsSync(PROPS)) { console.log('มีคีย์อยู่แล้ว: ' + PROPS + ' (ไม่สร้างทับ)'); return; }
  fs.mkdirSync(KEYDIR, { recursive: true });
  const pass = crypto.randomBytes(18).toString('base64url');
  const store = path.join(KEYDIR, 'display-release.jks');
  const r = spawnSync('keytool', ['-genkeypair', '-v', '-keystore', store, '-alias', 'display', '-keyalg', 'RSA', '-keysize', '2048',
    '-validity', '10000', '-storepass', pass, '-keypass', pass, '-dname', 'CN=PosHeroDisplay, O=PosHero, C=TH',
    '-J-Duser.language=en', '-J-Duser.country=US'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('keytool ล้มเหลว');
  fs.writeFileSync(PROPS, `storeFile=${store.replace(/\\/g, '/')}\nstorePassword=${pass}\nkeyAlias=display\nkeyPassword=${pass}\n`);
  console.log('\nสร้างคีย์แล้วที่ ' + KEYDIR + '\n⚠ สำรองโฟลเดอร์นี้ไว้ที่ปลอดภัย — ถ้าคีย์หาย แอปที่ลงไว้จะอัปเดตทับไม่ได้');
}

function build() {
  if (!fs.existsSync(PROPS)) {
    console.error('ไม่พบคีย์เซ็น ' + PROPS + '\nสร้างครั้งแรกด้วย: npm run build:display-app -- --init');
    process.exit(1);
  }
  const k = readProps(PROPS);
  const env = { ...process.env,
    ORG_GRADLE_PROJECT_displayStoreFile: k.storeFile, ORG_GRADLE_PROJECT_displayStorePassword: k.storePassword,
    ORG_GRADLE_PROJECT_displayKeyAlias: k.keyAlias, ORG_GRADLE_PROJECT_displayKeyPassword: k.keyPassword };
  const gradlew = path.join(APP, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  const r = spawnSync(gradlew, ['testDebugUnitTest', 'assembleRelease', '--console=plain'], { cwd: APP, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('gradle ล้มเหลว'); process.exit(1); }

  const apk = path.join(APP, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!fs.existsSync(apk)) { console.error('ไม่พบ APK ที่เซ็นแล้ว: ' + apk); process.exit(1); }
  const ver = readProps(path.join(APP, 'version.properties'));
  const buf = fs.readFileSync(apk);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'display.apk'), buf);
  const info = { versionCode: Number(ver.VERSION_CODE), versionName: ver.VERSION_NAME,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
  fs.writeFileSync(path.join(OUT, 'version.json'), JSON.stringify(info, null, 2) + '\n');
  console.log('\nพร้อมแล้ว: qrlock/app/display.apk v' + info.versionName + ' (code ' + info.versionCode + ', ' + Math.round(buf.length / 1024) + ' KB)');
}

if (process.argv.includes('--init')) init(); else build();

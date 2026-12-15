'use strict';
// setup-relay.ps1 -Reinstall: ถอดตัวเก่าแล้วติดตั้งใหม่ในครั้งเดียว โดยไม่ถามเลขเครื่องพิมพ์ (cmdlet ของ Windows ถูกแทนด้วยตัวจำลอง)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform !== 'win32') { console.log('relay setup: skipped (not Windows)'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-setup-'));
const scripts = path.join(tmp, 'scripts'), dir = path.join(tmp, 'relay'), calls = path.join(tmp, 'calls.txt');
fs.mkdirSync(scripts); fs.mkdirSync(dir);
for (const n of ['setup-relay.ps1', 'remove-relay.ps1', 'pos-relay.ps1']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'relay', n), 'utf8');
  fs.writeFileSync(path.join(scripts, n), src.replace(/^\$isAdmin = .*$/m, '$isAdmin = $true'));
}
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ posPrinter: 'Shop Receipt', realPrinter: 'Shop Receipt (POS Hero)', origPort: 'USB001', port: 9100, user: 'u' }));

const stubs = `
$ErrorActionPreference = 'Stop'
function Note($t) { Add-Content -LiteralPath '${calls}' -Value $t -Encoding UTF8 }
function Get-Printer { param($Name) [pscustomobject]@{ Name = $Name; PortName = $(if ($Name -like '*(POS Hero)') { 'USB001' } else { 'POSHERO_RELAY' }); DriverName = 'drv' } }
function Add-Printer { param($Name, $DriverName, $PortName) Note "add-printer $Name $PortName" }
function Remove-Printer { param($Name) Note "remove-printer $Name" }
function Set-Printer { param($Name, $PortName) Note "set-port $Name $PortName" }
function Get-PrinterPort { $null }
function Add-PrinterPort { Note 'add-port' }
function Remove-PrinterPort { Note 'remove-port' }
function Get-NetTCPConnection { $null }
function New-ScheduledTaskAction { 1 }
function New-ScheduledTaskTrigger { 1 }
function New-ScheduledTaskPrincipal { 1 }
function New-ScheduledTaskSettingsSet { 1 }
function Register-ScheduledTask { Note 'register-task' }
function Start-ScheduledTask { Note 'start-task'; Set-Content -LiteralPath '${path.join(dir, 'heartbeat.txt')}' -Value 1 }
function Stop-ScheduledTask { Note 'stop-task' }
function Unregister-ScheduledTask { Note 'unregister-task' }
function Get-CimInstance { $null }
function Set-CimInstance { }
function Read-Host { param($p) Note "asked $p"; '1' }
& '${path.join(scripts, 'setup-relay.ps1')}' -Reinstall -Dir '${dir}' -User 'u'
`;
const harness = path.join(tmp, 'run.ps1');
fs.writeFileSync(harness, '﻿' + stubs);
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { stdio: 'pipe' });

const log = fs.readFileSync(calls, 'utf8').replace(/﻿/g, '').split(/\r?\n/).filter(Boolean);
const at = (s) => log.findIndex((l) => l.startsWith(s));
// อัปเกรด = เปลี่ยนแค่ตัวส่งต่อ: ห้ามลบ/สร้างคิวเครื่องพิมพ์ (POS Hero เฝ้าคิวอยู่ Windows จะค้างการลบแล้วคิวหายทีหลัง)
assert.ok(!log.some((l) => /^(remove-printer|remove-port|add-printer)/.test(l)), 'printer queues are left alone: ' + log.join(' / '));
assert.ok(!log.includes('set-port Shop Receipt USB001'), 'POS never goes back and forth: ' + log.join(' / '));
assert.ok(at('stop-task') >= 0 && at('start-task') > at('stop-task'), 'old relay stopped, new one started: ' + log.join(' / '));
assert.strictEqual(fs.readFileSync(path.join(dir, 'pos-relay.ps1'), 'utf8'), fs.readFileSync(path.join(scripts, 'pos-relay.ps1'), 'utf8'), 'new relay script copied');
assert.ok(!log.some((l) => /^asked .*(เลข)/.test(l)), 'never asks which printer: ' + log.join(' / '));
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8').replace(/^﻿/, '')).posPrinter, 'Shop Receipt');
// ตัวใหม่ไม่ขึ้น: สัญญาณชีพที่ตัวเก่าทิ้งไว้ต้องไม่ถูกนับ → ย้อนกลับ POS พิมพ์ตรงเครื่องจริง
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ posPrinter: 'Shop Receipt', realPrinter: 'Shop Receipt (POS Hero)', origPort: 'USB001', port: 9100, user: 'u' }));
fs.writeFileSync(path.join(dir, 'heartbeat.txt'), '1');
fs.unlinkSync(calls);
fs.writeFileSync(harness, '\ufeff' + stubs.replace(/^function Start-ScheduledTask .*$/m, "function Start-ScheduledTask { Note 'start-task' }\nfunction Start-Sleep { }"));
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { stdio: 'pipe' });
const bad = fs.readFileSync(calls, 'utf8').replace(/\ufeff/g, '').split(/\r?\n/);
assert.ok(!bad.some((l) => l.startsWith('set-port Shop Receipt POSHERO_RELAY')), 'POS must not be pointed at a relay that never started: ' + bad.join(' / '));
assert.ok(!fs.existsSync(path.join(dir, 'config.json')), 'rolled back');
console.log('relay setup: ok');

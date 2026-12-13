# สำหรับเครื่องทดสอบเท่านั้น: ทำเหมือนมีบิลเพิ่งพิมพ์ โดยเขียนไฟล์งานพิมพ์ตัวอย่างลงโฟลเดอร์ที่ POS Hero เฝ้าอยู่
# (ข้ามตัวช่วยคัดลอก spool — ทดสอบได้ตั้งแต่ แอป → Worker → LINE)
# ใช้ใน PowerShell แบบ Run as Administrator:
#   powershell -ExecutionPolicy Bypass -File replay-receipt.ps1 -Spl C:\ที่เก็บ\ตัวอย่าง.SPL
# บิลใบเดียวกันส่งได้ครั้งเดียวต่อการเปิดแอปหนึ่งรอบ — จะส่งซ้ำให้ปิดเปิด POS Hero ใหม่ หรือใช้ไฟล์อื่น
param(
    [Parameter(Mandatory = $true)][string]$Spl,
    [string]$Dest = (Join-Path $env:ProgramData 'PosHero\spool-live')
)
$ErrorActionPreference = 'Stop'
$bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Spl).Path)
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$target = Join-Path $Dest ('replay-' + (Get-Date).ToString('HHmmss-fff') + '.SPL')
[IO.File]::WriteAllBytes($target, $bytes)   # เขียนใหม่ = เวลาไฟล์เป็นตอนนี้ (ระบบไม่ส่งบิลที่ไฟล์เก่า)
Write-Host "ส่งบิลทดสอบแล้ว: $target"

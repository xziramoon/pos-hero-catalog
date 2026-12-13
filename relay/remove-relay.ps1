# คืนเครื่องพิมพ์เป็นแบบเดิม และถอดตัวส่งต่อ (ย้อนทุกข้อของ setup-relay.ps1 จาก config.json)
param(
    [string]$Dir = (Join-Path $env:LOCALAPPDATA 'PosHero\relay'),
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$PortName = 'POSHERO_RELAY'
$TaskName = 'POS Hero Printer Relay'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    try {
        Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Dir `"$Dir`""
    } catch { Write-Host 'ต้องกด Yes ในหน้าต่างขอสิทธิ์ผู้ดูแล ลองกดปุ่มอีกครั้ง' -ForegroundColor Yellow; Read-Host 'กด Enter เพื่อปิด' }
    return
}

try {
    $configPath = Join-Path $Dir 'config.json'
    if (-not (Test-Path -LiteralPath $configPath)) { throw 'ไม่พบการติดตั้ง (ไม่มี config.json) ไม่มีอะไรต้องคืน' }
    $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json

    # สำคัญสุด ทำก่อน: POS กลับไปพิมพ์ตรงเครื่องจริง
    Set-Printer -Name $config.posPrinter -PortName $config.origPort
    Write-Host "คืน '$($config.posPrinter)' ไปพอร์ต $($config.origPort) แล้ว" -ForegroundColor Green

    try { Stop-ScheduledTask -TaskName $TaskName; Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false } catch {}
    try {
        $relayPid = [int](Get-Content -LiteralPath (Join-Path $Dir 'pid.txt'))
        $p = Get-CimInstance Win32_Process -Filter "ProcessId=$relayPid"
        if ($p -and $p.CommandLine -like '*pos-relay.ps1*') { Stop-Process -Id $relayPid -Force -Confirm:$false }
    } catch {}
    try { Remove-Printer -Name $config.realPrinter } catch { Write-Host "ลบคิว '$($config.realPrinter)' ไม่ได้ ลบเองใน Devices and Printers ได้" }
    try { Remove-PrinterPort -Name $PortName } catch { Write-Host 'พอร์ตยังถูกจับอยู่ จะหายเองหลังรีสตาร์ท (ไม่กระทบการพิมพ์)' }
    Remove-Item -LiteralPath $configPath -Force

    $left = @(Get-ChildItem -LiteralPath (Join-Path $Dir 'queue') -Filter '*.job' -ErrorAction SilentlyContinue)
    if ($left.Count) { Write-Host "มีงานค้างยังไม่ได้พิมพ์ $($left.Count) งาน อยู่ที่ $(Join-Path $Dir 'queue')" -ForegroundColor Yellow }
} catch {
    Write-Host "คืนค่าไม่สำเร็จ: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'คืนเองได้: Devices and Printers → คลิกขวาเครื่องพิมพ์ → Printer properties → แท็บ Ports → เลือกพอร์ตเดิม (USB00x)'
}
if (-not $NoPause) { Read-Host "`nกด Enter เพื่อปิด" }

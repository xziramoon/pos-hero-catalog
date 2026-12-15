# ติดตั้งตัวส่งต่อ: คิวที่ POS ใช้ (ชื่อเดิม) → พอร์ตในเครื่อง → ตัวส่งต่อ → คิวใหม่บนพอร์ตเดิมของเครื่องพิมพ์จริง
# ต้องใช้สิทธิ์ผู้ดูแล (ขอเอง) ; พังขั้นไหนย้อนกลับด้วย remove-relay.ps1 ; ไม่ต้องแก้อะไรใน Sea & Hill
param(
    [string]$PosPrinter = '',
    [string]$Dir = (Join-Path $env:LOCALAPPDATA 'PosHero\relay'),
    [string]$User = "$env:USERDOMAIN\$env:USERNAME",
    [switch]$Reinstall    # ติดตั้งอยู่แล้ว = ถอดแล้วติดตั้งใหม่บนเครื่องพิมพ์เดิม (ใช้ตอนอัปเกรด/ตัวส่งต่อค้าง)
)

$ErrorActionPreference = 'Stop'
$PortName = 'POSHERO_RELAY'
$TaskName = 'POS Hero Printer Relay'
$Port = 9100

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    # ส่งโฟลเดอร์/ผู้ใช้ของคนที่ใช้งานจริงไปด้วย (บัญชีแอดมินอาจเป็นคนละบัญชี)
    $again = if ($Reinstall) { ' -Reinstall' } else { '' }
    try {
        Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -PosPrinter `"$PosPrinter`" -Dir `"$Dir`" -User `"$User`"$again"
    } catch { Write-Host 'ต้องกด Yes ในหน้าต่างขอสิทธิ์ผู้ดูแล ลองกดปุ่มอีกครั้ง' -ForegroundColor Yellow; Read-Host 'กด Enter เพื่อปิด' }
    return
}

try {
    $configPath = Join-Path $Dir 'config.json'
    $upgrade = $Reinstall -and (Test-Path -LiteralPath $configPath)
    if ((Test-Path -LiteralPath $configPath) -and -not $upgrade) { throw 'ติดตั้งอยู่แล้ว ถ้าจะติดตั้งใหม่ ให้รันตัวคืนค่า (relay-remove) ก่อน' }

    if ($upgrade) {
        # อัปเกรด/ซ่อม: เปลี่ยนแค่ตัวส่งต่อ ไม่ลบหรือสร้างคิวใหม่ (POS Hero เฝ้าคิวอยู่ ลบแล้ว Windows ค้างการลบ คิวจะหายทีหลัง)
        $old = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $PosPrinter = $old.posPrinter; $real = $old.realPrinter
        $printer = Get-Printer -Name $PosPrinter
        Write-Host "พบตัวส่งต่อเดิมบน '$PosPrinter' จะอัปเกรดให้ (ไม่ต้องเลือกเครื่องพิมพ์อีก)"
        try { Stop-ScheduledTask -TaskName $TaskName } catch {}
        try {
            $relayPid = [int](Get-Content -LiteralPath (Join-Path $Dir 'pid.txt'))
            $p = Get-CimInstance Win32_Process -Filter "ProcessId=$relayPid"
            if ($p -and $p.CommandLine -like '*pos-relay.ps1*') { Stop-Process -Id $relayPid -Force -Confirm:$false }
        } catch {}
        for ($i = 0; $i -lt 10 -and (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
        if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "ปิดตัวส่งต่อเดิมไม่ได้ (พอร์ต $Port ยังถูกใช้)" }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'pos-relay.ps1') -Destination (Join-Path $Dir 'pos-relay.ps1') -Force
        if (-not (Get-Printer -Name $real -ErrorAction SilentlyContinue)) { Add-Printer -Name $real -DriverName $printer.DriverName -PortName $old.origPort }
    } else {
        if (-not $PosPrinter) {
            $printers = @(Get-Printer | Sort-Object Name)
            Write-Host "`nเครื่องพิมพ์ในเครื่องนี้:"
            for ($i = 0; $i -lt $printers.Count; $i++) { Write-Host ("  {0}. {1}   [พอร์ต {2}]" -f ($i + 1), $printers[$i].Name, $printers[$i].PortName) }
            $n = [int](Read-Host "`nพิมพ์เลขของเครื่องพิมพ์ใบเสร็จที่ POS ใช้ แล้วกด Enter")
            if ($n -lt 1 -or $n -gt $printers.Count) { throw 'เลขไม่ถูกต้อง' }
            $PosPrinter = $printers[$n - 1].Name
        }
        $printer = Get-Printer -Name $PosPrinter
        if ($printer.PortName -eq $PortName) { throw 'เครื่องพิมพ์นี้ชี้มาที่ตัวส่งต่ออยู่แล้ว' }
        if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "พอร์ต $Port ถูกโปรแกรมอื่นใช้อยู่" }
        $real = "$PosPrinter (POS Hero)"

        New-Item -ItemType Directory -Force -Path $Dir | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'pos-relay.ps1') -Destination (Join-Path $Dir 'pos-relay.ps1') -Force
        # เขียน config ก่อนแตะเครื่องพิมพ์ ให้ตัวคืนค่าย้อนได้แม้ติดตั้งไม่จบ
        @{ posPrinter = $PosPrinter; realPrinter = $real; origPort = $printer.PortName; port = $Port; user = $User } | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8

        Write-Host "1/4 สร้างคิวเครื่องพิมพ์จริง: $real"
        if (-not (Get-Printer -Name $real -ErrorAction SilentlyContinue)) { Add-Printer -Name $real -DriverName $printer.DriverName -PortName $printer.PortName }
    }

    Write-Host '2/4 สร้างพอร์ตในเครื่อง'
    if (-not (Get-PrinterPort -Name $PortName -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name $PortName -PrinterHostAddress '127.0.0.1' -PortNumber $Port }

    Write-Host '3/4 ตั้งให้ตัวส่งต่อเปิดเองตอนเข้าเครื่อง'
    $script = Join-Path $Dir 'pos-relay.ps1'
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -Dir `"$Dir`""
    $trg = New-ScheduledTaskTrigger -AtLogOn -User $User
    $pri = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    # สัญญาณชีพที่ตัวเก่าทิ้งไว้ต้องไม่ถูกนับว่าตัวใหม่ทำงานแล้ว
    Remove-Item -LiteralPath (Join-Path $Dir 'heartbeat.txt') -Force -ErrorAction SilentlyContinue
    Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger $trg -Principal $pri -Settings $set -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    $beat = Join-Path $Dir 'heartbeat.txt'
    $ok = $false
    for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
        Start-Sleep -Milliseconds 500
        $ok = (Test-Path -LiteralPath $beat) -and (((Get-Date) - (Get-Item -LiteralPath $beat).LastWriteTime).TotalSeconds -lt 5)
    }
    if (-not $ok) { throw 'ตัวส่งต่อไม่ทำงาน (ดู relay.log)' }

    Write-Host "4/4 ชี้ '$PosPrinter' มาที่ตัวส่งต่อ"
    Set-Printer -Name $PosPrinter -PortName $PortName
    try { Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq $PosPrinter } | Set-CimInstance -Property @{ EnableBIDI = $false } } catch { Write-Host '   (ปิด bidirectional ไม่ได้ ไม่เป็นไร ถ้าพิมพ์ออกปกติ)' }

    Write-Host "`nติดตั้งเสร็จ ลองพิมพ์บิลจาก Sea & Hill ได้เลย" -ForegroundColor Green
    Write-Host 'ถ้าพิมพ์ไม่ออก: ดับเบิลคลิก relay-remove.bat เพื่อคืนเป็นแบบเดิม'
} catch {
    Write-Host "`nติดตั้งไม่สำเร็จ: $($_.Exception.Message)" -ForegroundColor Red
    if ((Test-Path -LiteralPath (Join-Path $Dir 'config.json')) -and $_.Exception.Message -notlike 'ติดตั้งอยู่แล้ว*') {
        Write-Host 'กำลังย้อนกลับ...'
        & (Join-Path $PSScriptRoot 'remove-relay.ps1') -Dir $Dir -NoPause
    }
}
Read-Host "`nกด Enter เพื่อปิด"

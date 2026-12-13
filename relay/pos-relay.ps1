# ตัวส่งต่อเครื่องพิมพ์ของ POS Hero: รับงานพิมพ์ที่ 127.0.0.1:<Port> (พอร์ตของคิวที่ Sea & Hill ใช้) แล้วส่งต่อทั้งก้อนไปคิวของเครื่องพิมพ์จริง
# แยกจากแอป: POS Hero ปิด/ค้าง/อัปเดตอยู่ บิลยังพิมพ์ได้ ; ฟังเฉพาะในเครื่อง ; ไม่แก้ไบต์ ; ไม่รันคำสั่งใดจากเนื้อหางาน
# ทุกงานลงดิสก์ (queue\) ก่อนส่ง แล้วลบเมื่อส่งสำเร็จ: ส่งไม่ได้/เครื่องดับ = ไม่หาย ลองใหม่ตามลำดับเดิม
# งานหนึ่งงาน = การเชื่อมต่อ TCP หนึ่งครั้ง

param(
    [string]$Dir = (Join-Path $env:LOCALAPPDATA 'PosHero\relay'),
    [int]$Port = 0,                 # 0 = ใช้ค่าใน config.json (ไม่มี = 9100)
    [string]$RealPrinter = '',      # ว่าง = อ่านจาก config.json
    [string]$SinkDir = '',          # เทสต์เท่านั้น: เขียนงานเป็นไฟล์แทนส่งเครื่องพิมพ์
    [int]$RunSeconds = 0,           # 0 = ทำงานตลอด
    [int]$HoldSeconds = 10          # กักบิลรอคำตอบจาก POS Hero นานสุด แล้วพิมพ์เอง
)

$ErrorActionPreference = 'Stop'
$queue = Join-Path $Dir 'queue'
$heldDir = Join-Path $Dir 'held'          # บิลที่กักไว้ (สั่ง "ไม่พิมพ์")
$verdictDir = Join-Path $Dir 'verdict'    # POS Hero ตอบ drop | print
$copiesDir = Join-Path $Dir 'copies'      # สำเนางานที่ส่งผ่าน ให้ POS Hero อ่านบิล
$armPath = Join-Path $Dir 'arm.json'      # คำสั่ง "บิลหน้าไม่พิมพ์" (ใช้ครั้งเดียว มีวันหมดอายุ)
foreach ($d in $queue, $heldDir, $verdictDir, $copiesDir) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
if ($SinkDir) { New-Item -ItemType Directory -Force -Path $SinkDir | Out-Null }
$logPath = Join-Path $Dir 'relay.log'

function Write-RelayLog([string]$line) {
    try {
        if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 1MB) { Remove-Item -LiteralPath $logPath -Force }
        Add-Content -LiteralPath $logPath -Encoding UTF8 -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $line)
    } catch {}
}

$config = $null
try { $config = Get-Content -LiteralPath (Join-Path $Dir 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
if (-not $RealPrinter -and $config) { $RealPrinter = [string]$config.realPrinter }
if ($Port -le 0) { $Port = if ($config -and $config.port) { [int]$config.port } else { 9100 } }
if (-not $SinkDir -and -not $RealPrinter) { Write-RelayLog 'no real printer configured'; exit 2 }

$mutex = New-Object Threading.Mutex($false, "Local\PosHeroRelay-$Port")
if (-not $mutex.WaitOne(0)) { exit 0 }   # มีตัวอื่นทำงานอยู่แล้ว

if (-not $SinkDir) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class PosHeroRawPrint {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinterW(string name, out IntPtr h, IntPtr d);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern int StartDocPrinterW(IntPtr h, int level, [In] DOCINFO di);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] data, int count, out int written);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
    public static void Send(string printer, byte[] data) {
        IntPtr h;
        if (!OpenPrinterW(printer, out h, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var di = new DOCINFO(); di.pDocName = "document"; di.pDataType = "RAW"; // ชื่อเดียวกับที่ POS ส่ง ให้เซียมซี/ตัดกระดาษจับได้เหมือนเดิม
            if (StartDocPrinterW(h, 1, di) == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            try {
                if (!StartPagePrinter(h)) throw new Win32Exception(Marshal.GetLastWin32Error());
                int written;
                if (!WritePrinter(h, data, data.Length, out written) || written != data.Length) throw new Win32Exception(Marshal.GetLastWin32Error());
                EndPagePrinter(h);
            } finally { EndDocPrinter(h); }
        } finally { ClosePrinter(h); }
    }
}
'@
}

$seq = 0
function Add-Job([byte[]]$bytes) {
    $script:seq++
    $name = '{0:yyyyMMddHHmmssfff}-{1:000000}' -f (Get-Date), $script:seq
    $tmp = Join-Path $queue "$name.tmp"
    [IO.File]::WriteAllBytes($tmp, $bytes)
    Move-Item -LiteralPath $tmp -Destination (Join-Path $queue "$name.job") -Force
    Write-RelayLog "received $name size=$($bytes.Length)"
}

function Test-Armed {
    try {
        if (-not (Test-Path -LiteralPath $armPath)) { return $false }
        $a = Get-Content -LiteralPath $armPath -Raw | ConvertFrom-Json
        return [int64]$a.expiresAt -gt [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    } catch { return $false }
}

# ดูแค่คำสั่ง ไม่ถอดภาพ: บิลของ POS = มีข้อมูลภาพแบบ GS 8 L และจบด้วยคำสั่งพิมพ์ GS ( L 02 00 30 32
$latin = [Text.Encoding]::GetEncoding(28591)
function Get-BillInfo([byte[]]$bytes) {
    $s = $latin.GetString($bytes)
    $g = $s.IndexOf("$([char]0x1d)8L", [StringComparison]::Ordinal)
    if ($g -lt 0) { return $null }
    $print = "$([char]0x1d)(L$([char]2)$([char]0)02"
    if ($s.IndexOf($print, $g, [StringComparison]::Ordinal) -lt 0) { return $null }
    # คำสั่งเปิดลิ้นชัก ESC p หาเฉพาะช่วงหัวก่อนข้อมูลภาพ (ในภาพอาจมีไบต์ตรงกันโดยบังเอิญ)
    $d = $s.Substring(0, $g).IndexOf("$([char]0x1b)p", [StringComparison]::Ordinal)
    if ($d -ge 0 -and $d + 5 -gt $g) { $d = -1 }
    return @{ Drawer = $d }
}

function Get-Slice([byte[]]$bytes, [int]$from, [int]$count) {
    $r = New-Object byte[] $count
    [Array]::Copy($bytes, $from, $r, 0, $count)
    return ,$r
}

# ปล่อยบิลที่กักให้พิมพ์: ตัดคำสั่งเปิดลิ้นชักออก (เปิดไปแล้วตอนกัก)
function Release-Held($file, [string]$why) {
    try {
        $bytes = [IO.File]::ReadAllBytes($file.FullName)
        $info = Get-BillInfo $bytes
        if ($info -and $info.Drawer -ge 0) {
            $ms = New-Object IO.MemoryStream
            $ms.Write($bytes, 0, $info.Drawer)
            $ms.Write($bytes, $info.Drawer + 5, $bytes.Length - $info.Drawer - 5)
            $bytes = $ms.ToArray()
        }
        Add-Job $bytes
        Remove-Item -LiteralPath $file.FullName -Force
        Write-RelayLog "release $($file.BaseName): $why"
    } catch { Write-RelayLog "release failed $($file.BaseName): $($_.Exception.Message)" }
}

function Receive-Job([byte[]]$bytes) {
    $info = if (Test-Armed) { Get-BillInfo $bytes } else { $null }
    if ($info) {
        try {
            $id = '{0:yyyyMMddHHmmssfff}' -f (Get-Date)
            $tmp = Join-Path $heldDir "$id.tmp"
            [IO.File]::WriteAllBytes($tmp, $bytes)
            Move-Item -LiteralPath $tmp -Destination (Join-Path $heldDir "$id.job") -Force
            Remove-Item -LiteralPath $armPath -Force
            Write-RelayLog "held $id size=$($bytes.Length)"
            if ($info.Drawer -ge 0) { Add-Job (Get-Slice $bytes $info.Drawer 5) }
            return
        } catch { Write-RelayLog "hold failed, printing: $($_.Exception.Message)" }
    }
    Add-Job $bytes
    try { [IO.File]::WriteAllBytes((Join-Path $copiesDir ('{0:yyyyMMddHHmmssfff}-{1}.SPL' -f (Get-Date), $script:seq)), $bytes) } catch {}
}

function Resolve-Held {
    foreach ($file in @(Get-ChildItem -LiteralPath $heldDir -Filter '*.job')) {
        $vp = Join-Path $verdictDir "$($file.BaseName).txt"
        $verdict = ''
        if (Test-Path -LiteralPath $vp) { try { $verdict = ([string](Get-Content -LiteralPath $vp -Raw)).Trim() } catch {} }
        if ($verdict -eq 'drop') {
            Remove-Item -LiteralPath $file.FullName, $vp -Force
            Write-RelayLog "dropped $($file.BaseName) (ส่งเข้า LINE แล้ว)"
        } elseif ($verdict -eq 'print') {
            Release-Held $file 'verdict print'
            Remove-Item -LiteralPath $vp -Force
        } elseif (((Get-Date) - $file.LastWriteTime).TotalSeconds -ge $HoldSeconds) {
            Release-Held $file 'no answer'
        }
    }
}

$retryAt = [DateTime]::MinValue
$sunk = if ($SinkDir) { @(Get-ChildItem -LiteralPath $SinkDir -Filter '*.bin').Count } else { 0 }
function Send-Queued {
    if ([DateTime]::Now -lt $script:retryAt) { return }
    foreach ($job in @(Get-ChildItem -LiteralPath $queue -Filter '*.job' | Sort-Object Name)) {
        try {
            $bytes = [IO.File]::ReadAllBytes($job.FullName)
            if ($SinkDir) {
                $script:sunk++
                [IO.File]::WriteAllBytes((Join-Path $SinkDir ('{0:000000}.bin' -f $script:sunk)), $bytes)
            } else {
                [PosHeroRawPrint]::Send($RealPrinter, $bytes)
            }
            Remove-Item -LiteralPath $job.FullName -Force
            Write-RelayLog "printed $($job.BaseName) size=$($bytes.Length)"
        } catch {
            Write-RelayLog "print failed $($job.BaseName): $($_.Exception.Message)"
            $script:retryAt = [DateTime]::Now.AddSeconds(5)
            return   # รอแล้วลองใหม่จากใบเดิม (ไม่ข้ามลำดับ)
        }
    }
}

# อ่านจนผู้ส่งปิดการเชื่อมต่อ ; ค้างเกิน 60 วิ = ส่งเท่าที่ได้มา (ดีกว่าบิลหาย)
function Read-Job([Net.Sockets.TcpClient]$client) {
    $ms = New-Object IO.MemoryStream
    try {
        $stream = $client.GetStream()
        $stream.ReadTimeout = 60000
        $buf = New-Object byte[] 65536
        while ($true) {
            $n = $stream.Read($buf, 0, $buf.Length)
            if ($n -le 0) { break }
            $ms.Write($buf, 0, $n)
        }
    } catch { Write-RelayLog "read stopped: $($_.Exception.Message)" }
    finally { $client.Close() }
    return ,$ms.ToArray()
}

$listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
try { $listener.Start() } catch { Write-RelayLog "cannot listen on ${Port}: $($_.Exception.Message)"; exit 3 }
Set-Content -LiteralPath (Join-Path $Dir 'pid.txt') -Value $PID -Encoding ASCII
Write-RelayLog "listening on 127.0.0.1:$Port"
# บิลที่กักค้างจากรอบก่อน (เครื่องดับ/ถูกปิด) = พิมพ์ออกมาเลย
foreach ($f in @(Get-ChildItem -LiteralPath $heldDir -Filter '*.job')) { Release-Held $f 'left over from last run' }
Get-ChildItem -LiteralPath $verdictDir -File | Remove-Item -Force

$started = Get-Date
$beatAt = [DateTime]::MinValue
try {
    while ($true) {
        if ([DateTime]::Now -ge $beatAt) {
            try { Set-Content -LiteralPath (Join-Path $Dir 'heartbeat.txt') -Value ([DateTimeOffset]::Now.ToUnixTimeMilliseconds()) -Encoding ASCII } catch {}
            $beatAt = [DateTime]::Now.AddSeconds(1)
            try { Get-ChildItem -LiteralPath $copiesDir -Filter '*.SPL' | Where-Object { ((Get-Date) - $_.LastWriteTime).TotalMinutes -gt 30 } | Remove-Item -Force } catch {}
        }
        if ($listener.Pending()) {
            $bytes = Read-Job ($listener.AcceptTcpClient())
            if ($bytes.Length -gt 0) { Receive-Job $bytes }
        } else {
            Start-Sleep -Milliseconds 40
        }
        try { Resolve-Held } catch { Write-RelayLog "held check: $($_.Exception.Message)" }
        Send-Queued
        if ($RunSeconds -gt 0 -and ((Get-Date) - $started).TotalSeconds -ge $RunSeconds) { break }
    }
} finally {
    $listener.Stop()
}

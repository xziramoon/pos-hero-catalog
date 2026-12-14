# ตัวส่งต่อเครื่องพิมพ์ของ POS Hero: รับงานพิมพ์ที่ 127.0.0.1:<Port> (พอร์ตของคิวที่ Sea & Hill ใช้) แล้วส่งต่อทั้งก้อนไปคิวของเครื่องพิมพ์จริง
# แยกจากแอป: POS Hero ปิด/ค้าง/อัปเดตอยู่ บิลยังพิมพ์ได้ ; ฟังเฉพาะในเครื่อง ; ไม่แก้ไบต์ ; ไม่รันคำสั่งใดจากเนื้อหางาน
# ทุกงานลงดิสก์ (queue\) ก่อนส่ง แล้วลบเมื่อส่งสำเร็จ: ส่งไม่ได้/เครื่องดับ = ไม่หาย ลองใหม่ตามลำดับเดิม
# งานหนึ่งงาน = การเชื่อมต่อ TCP หนึ่งครั้ง

param(
    [string]$Dir = (Join-Path $env:LOCALAPPDATA 'PosHero\relay'),
    [int]$Port = 0,                 # 0 = ใช้ค่าใน config.json (ไม่มี = 9100)
    [string]$RealPrinter = '',      # ว่าง = อ่านจาก config.json
    [string]$SinkDir = '',          # เทสต์เท่านั้น: เขียนงานเป็นไฟล์แทนส่งเครื่องพิมพ์
    [int]$RunSeconds = 0            # 0 = ทำงานตลอด
)

$ErrorActionPreference = 'Stop'
$queue = Join-Path $Dir 'queue'
$savedDir = Join-Path $Dir 'saved'        # โหมดเก็บบิล: บิลที่ยังไม่พิมพ์ (20 ใบล่าสุด)
$copiesDir = Join-Path $Dir 'copies'      # สำเนาให้ POS Hero อ่านบิล
$savePath = Join-Path $Dir 'save.txt'     # POS Hero เขียนซ้ำทุกวินาทีขณะเปิดโหมดเก็บบิล
$printPath = Join-Path $Dir 'print.txt'   # คำขอ "พิมพ์บิลล่าสุด"
$OwnDoc = 'POS Hero Receipt'              # ชื่องานที่ตัวเฝ้าคิวของ POS Hero ข้าม (ไม่พิมพ์เซียมซี ไม่ตัด)
foreach ($d in $queue, $savedDir, $copiesDir) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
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
    public static void Send(string printer, byte[] data, string doc) {
        IntPtr h;
        if (!OpenPrinterW(printer, out h, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var di = new DOCINFO(); di.pDocName = doc; di.pDataType = "RAW"; // ปกติ "document" เหมือนที่ POS ส่ง ให้เซียมซี/ตัดกระดาษจับได้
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
function Add-Job([byte[]]$bytes, [switch]$Own) {
    $script:seq++
    $name = '{0:yyyyMMddHHmmssfff}-{1:000000}' -f (Get-Date), $script:seq
    if ($Own) { $name += '-own' }
    $tmp = Join-Path $queue "$name.tmp"
    [IO.File]::WriteAllBytes($tmp, $bytes)
    Move-Item -LiteralPath $tmp -Destination (Join-Path $queue "$name.job") -Force
    Write-RelayLog "received $name size=$($bytes.Length)"
}

function Test-Saving {
    try { return (Test-Path -LiteralPath $savePath) -and ((Get-Date) - (Get-Item -LiteralPath $savePath).LastWriteTime).TotalSeconds -lt 5 } catch { return $false }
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

function Add-Copy([byte[]]$bytes) {
    try { [IO.File]::WriteAllBytes((Join-Path $copiesDir ('{0:yyyyMMddHHmmssfff}-{1}.SPL' -f (Get-Date), $script:seq)), $bytes) } catch {}
}

# เก็บบิล: ลิ้นชักเปิดเหมือนเดิม ตัวบิล (ตัดคำสั่งลิ้นชักออก) รอไว้จนกว่าจะขอพิมพ์
function Save-Bill([byte[]]$bytes, [int]$drawer) {
    $rest = $bytes
    if ($drawer -ge 0) {
        $ms = New-Object IO.MemoryStream
        $ms.Write($bytes, 0, $drawer)
        $ms.Write($bytes, $drawer + 5, $bytes.Length - $drawer - 5)
        $rest = $ms.ToArray()
    }
    $script:seq++
    $id = '{0:yyyyMMddHHmmssfff}-{1:000000}' -f (Get-Date), $script:seq
    $tmp = Join-Path $savedDir "$id.tmp"
    [IO.File]::WriteAllBytes($tmp, $rest)
    Move-Item -LiteralPath $tmp -Destination (Join-Path $savedDir "$id.job") -Force
    if ($drawer -ge 0) { Add-Job (Get-Slice $bytes $drawer 5) -Own }
    Add-Copy $bytes
    Write-RelayLog "saved $id size=$($bytes.Length)"
    try { Get-ChildItem -LiteralPath $savedDir -Filter '*.job' | Sort-Object Name -Descending | Select-Object -Skip 20 | Remove-Item -Force } catch {}
}

function Receive-Job([byte[]]$bytes) {
    if (Test-Saving) {
        # คำสั่งเปิดลิ้นชักที่มาเป็นงานเดี่ยว: ติดชื่อ POS Hero ไม่ให้เซียมซี/ตัดกระดาษออกมา
        if ($bytes.Length -le 16 -and $latin.GetString($bytes).Contains("$([char]0x1b)p")) { Add-Job $bytes -Own; return }
        $info = Get-BillInfo $bytes
        if ($info) {
            try { Save-Bill $bytes $info.Drawer; return } catch { Write-RelayLog "save failed, printing: $($_.Exception.Message)" }
        }
    }
    Add-Job $bytes
    Add-Copy $bytes
}

function Invoke-PrintRequest {
    if (-not (Test-Path -LiteralPath $printPath)) { return }
    $fresh = ((Get-Date) - (Get-Item -LiteralPath $printPath).LastWriteTime).TotalSeconds -lt 10
    Remove-Item -LiteralPath $printPath -Force
    if (-not $fresh) { return }
    $last = Get-ChildItem -LiteralPath $savedDir -Filter '*.job' | Sort-Object Name | Select-Object -Last 1
    if (-not $last) { Write-RelayLog 'print request: nothing saved'; return }
    Write-RelayLog "print request: $($last.BaseName)"
    Add-Job ([IO.File]::ReadAllBytes($last.FullName))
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
                $doc = if ($job.BaseName.EndsWith('-own')) { $OwnDoc } else { 'document' }
                [PosHeroRawPrint]::Send($RealPrinter, $bytes, $doc)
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
try { Set-Content -LiteralPath (Join-Path $Dir 'version.txt') -Value 2 -Encoding ASCII } catch {}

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
        try { Invoke-PrintRequest } catch { Write-RelayLog "print request failed: $($_.Exception.Message)" }
        Send-Queued
        if ($RunSeconds -gt 0 -and ((Get-Date) - $started).TotalSeconds -ge $RunSeconds) { break }
    }
} finally {
    $listener.Stop()
}

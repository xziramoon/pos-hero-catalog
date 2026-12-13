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
New-Item -ItemType Directory -Force -Path $queue | Out-Null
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

$retryAt = [DateTime]::MinValue
$sunk = 0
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

$started = Get-Date
$beatAt = [DateTime]::MinValue
try {
    while ($true) {
        if ([DateTime]::Now -ge $beatAt) {
            try { Set-Content -LiteralPath (Join-Path $Dir 'heartbeat.txt') -Value ([DateTimeOffset]::Now.ToUnixTimeMilliseconds()) -Encoding ASCII } catch {}
            $beatAt = [DateTime]::Now.AddSeconds(1)
        }
        if ($listener.Pending()) {
            $bytes = Read-Job ($listener.AcceptTcpClient())
            if ($bytes.Length -gt 0) { Add-Job $bytes }
        } else {
            Start-Sleep -Milliseconds 40
        }
        Send-Queued
        if ($RunSeconds -gt 0 -and ((Get-Date) - $started).TotalSeconds -ge $RunSeconds) { break }
    }
} finally {
    $listener.Stop()
}

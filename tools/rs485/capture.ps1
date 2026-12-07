<#
.SYNOPSIS
  Passive RS485 capture (Eurotherm Smartcomfort bus) through a USB-RS485 adapter. Receive only.

.DESCRIPTION
  Listens on the serial port at several speeds/parities, one after the other, and writes one file
  per setting: "<ms since start> <hex bytes>" for every read, "<ms> !<kind>" for serial errors.
  The script never writes to the port, and keeps RTS and DTR low: with an adapter that switches
  direction automatically, the transmitter stays off.
  Analysis: npm run rs485:analyze -- <output folder>

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\rs485\capture.ps1
  powershell -ExecutionPolicy Bypass -File tools\rs485\capture.ps1 -Port COM5 -Seconds 30
  powershell -ExecutionPolicy Bypass -File tools\rs485\capture.ps1 -Port COM5 -Settings 19200-N -Seconds 600
#>
param(
  [string]$Port,
  [int]$Seconds = 30,
  # <baud>-<parity: N, E, O>; the most likely first.
  [string[]]$Settings = @('19200-N', '9600-N', '38400-N', '57600-N', '115200-N', '19200-E', '9600-E', '38400-E', '57600-E', '115200-E', '4800-N'),
  [string]$OutDir = (Join-Path (Get-Location) ("rs485-capture-" + (Get-Date -Format 'yyyyMMdd-HHmmss')))
)

$ErrorActionPreference = 'Stop'
$ports = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object
if (-not $Port) {
  if ($ports.Count -eq 1) { $Port = $ports[0] }
  else {
    Write-Host "Available serial ports: $($ports -join ', ')"
    Write-Host 'Pass the adapter port with -Port (e.g. -Port COM5). To find it: unplug the adapter, run again, compare.'
    exit 2
  }
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Write-Host "Port $Port, $Seconds s per setting, output in $OutDir"

$parities = @{ N = [System.IO.Ports.Parity]::None; E = [System.IO.Ports.Parity]::Even; O = [System.IO.Ports.Parity]::Odd }
$buf = New-Object byte[] 8192

foreach ($setting in $Settings) {
  $baud, $p = $setting.Split('-')
  $parity = $parities[$p]
  $file = Join-Path $OutDir ("capture-{0}-{1}.txt" -f $baud, $p)
  $sp = New-Object System.IO.Ports.SerialPort $Port, ([int]$baud), $parity, 8, ([System.IO.Ports.StopBits]::One)
  $sp.Handshake = [System.IO.Ports.Handshake]::None
  $sp.DtrEnable = $false
  $sp.RtsEnable = $false
  $sp.ReadBufferSize = 1048576
  $sp.ParityReplace = 0   # 0 = keep the received byte as it is, no '?' substitution
  $sourceId = "rs485err-$setting"
  Register-ObjectEvent -InputObject $sp -EventName ErrorReceived -SourceIdentifier $sourceId | Out-Null
  $writer = New-Object System.IO.StreamWriter($file, $false, (New-Object System.Text.UTF8Encoding $false))
  $total = 0; $errors = 0
  try {
    $sp.Open()
    $sp.DiscardInBuffer()
    $writer.WriteLine("# port=$Port baud=$baud parity=$parity databits=8 stopbits=1 start=$(Get-Date -Format o)")
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt ($Seconds * 1000)) {
      $available = $sp.BytesToRead
      if ($available -gt 0) {
        $n = $sp.Read($buf, 0, [Math]::Min($available, $buf.Length))
        $writer.WriteLine("{0} {1}" -f $sw.ElapsedMilliseconds, ([BitConverter]::ToString($buf, 0, $n).Replace('-', '').ToLower()))
        $total += $n
      } else {
        Start-Sleep -Milliseconds 1
      }
      foreach ($e in @(Get-Event -SourceIdentifier $sourceId -ErrorAction SilentlyContinue)) {
        $writer.WriteLine("{0} !{1}" -f $sw.ElapsedMilliseconds, $e.SourceEventArgs.EventType)
        $errors++
        Remove-Event -EventIdentifier $e.EventIdentifier
      }
    }
  } finally {
    $writer.Close()
    if ($sp.IsOpen) { $sp.Close() }
    $sp.Dispose()
    Unregister-Event -SourceIdentifier $sourceId -ErrorAction SilentlyContinue
    Get-Event -SourceIdentifier $sourceId -ErrorAction SilentlyContinue | Remove-Event
  }
  Write-Host ("{0,-9} {1,8} bytes  {2,6} serial errors  -> {3}" -f $setting, $total, $errors, (Split-Path $file -Leaf))
}

Write-Host ''
Write-Host "Done. Analysis: npm run rs485:analyze -- `"$OutDir`""

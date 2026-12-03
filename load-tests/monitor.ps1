# Relevé des ressources pendant un test (toutes les 2 s) : CPU total, CPU et mémoire de l'API, de PostgreSQL et de k6,
# nombre de ffmpeg/ffprobe en cours, fichiers dans le dossier temporaire d'upload, espace disque libre.
# Usage : pwsh load-tests/monitor.ps1 -ApiPid <pid> -Out load-tests/results/<run>-sys.csv [-StopFile <fichier>]
param(
  [Parameter(Mandatory = $true)][int]$ApiPid,
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$IntervalSeconds = 2,
  # Arrêt propre : le relevé s'arrête dès que ce fichier existe (lanceur run.sh).
  [string]$StopFile = ''
)
$ErrorActionPreference = 'SilentlyContinue'
# CSV avec point décimal, quelle que soit la langue de Windows.
[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::InvariantCulture
$cores = [Environment]::ProcessorCount
$uploadTmp = Join-Path ([IO.Path]::GetTempPath()) 'ljj-uploads'
$drive = (Get-Item (Split-Path -Parent $PSScriptRoot)).PSDrive.Name
"time,cpu_total_pct,api_cpu_pct,api_ws_mb,pg_cpu_pct,pg_ws_mb,pg_procs,k6_cpu_pct,ffmpeg_procs,ffprobe_procs,upload_tmp_files,disk_free_gb" | Set-Content -Path $Out -Encoding utf8

function Get-CpuSeconds([object[]]$procs) { ($procs | Measure-Object -Property TotalProcessorTime -Sum).Sum }
$prev = @{}
$prevTime = Get-Date
foreach ($name in 'api', 'pg', 'k6') { $prev[$name] = $null }

while ($true) {
  if ($StopFile -and (Test-Path $StopFile)) { break }
  $now = Get-Date
  $api = Get-Process -Id $ApiPid
  if (-not $api) { break }
  $pg = @(Get-Process -Name postgres)
  $k6 = @(Get-Process -Name k6)
  $cur = @{
    api = $api.TotalProcessorTime.TotalSeconds
    pg  = ($pg | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum
    k6  = ($k6 | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum
  }
  $elapsed = ($now - $prevTime).TotalSeconds
  $pct = @{}
  foreach ($name in 'api', 'pg', 'k6') {
    $pct[$name] = if ($null -ne $prev[$name] -and $elapsed -gt 0) { [math]::Round(100 * ($cur[$name] - $prev[$name]) / ($elapsed * $cores), 1) } else { '' }
    $prev[$name] = $cur[$name]
  }
  $prevTime = $now
  $cpuTotal = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
  $ffmpeg = @(Get-Process -Name ffmpeg).Count
  $ffprobe = @(Get-Process -Name ffprobe).Count
  $tmpFiles = @(Get-ChildItem -Path $uploadTmp -File).Count
  $free = [math]::Round((Get-PSDrive $drive).Free / 1GB, 2)
  $pgWs = [math]::Round((($pg | Measure-Object -Property WorkingSet64 -Sum).Sum) / 1MB, 0)
  [string]::Format([Globalization.CultureInfo]::InvariantCulture, "{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10},{11}", $now.ToString('HH:mm:ss'), $cpuTotal, $pct.api, [math]::Round($api.WorkingSet64 / 1MB, 0), $pct.pg, $pgWs, $pg.Count, $pct.k6, $ffmpeg, $ffprobe, $tmpFiles, $free) |
    Add-Content -Path $Out -Encoding utf8
  Start-Sleep -Seconds $IntervalSeconds
}

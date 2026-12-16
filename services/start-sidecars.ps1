# Levanta los sidecars del Cotizador (itamx 8790 + gflights 8791 + ola 8792) y verifica el health.
# Uso:  desde PowerShell  ->  ./services/start-sidecars.ps1
#       o doble clic en    ->  services/start-sidecars.cmd
#
# Cada sidecar corre en su propia ventana minimizada (para ver los logs). Volvé a
# correr este script cuando reinicies la máquina; si ya están arriba, no los duplica.

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

$sidecars = @(
    @{ Name = "itamx";    Dir = "itamx-sidecar";    Port = 8790 },
    @{ Name = "gflights"; Dir = "gflights-sidecar"; Port = 8791 },
    @{ Name = "ola";      Dir = "ola-sidecar";      Port = 8792 }
)

function Test-Health($port) {
    try {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 3
        return [bool]$r.ok
    } catch {
        return $false
    }
}

foreach ($s in $sidecars) {
    if (Test-Health $s.Port) {
        Write-Host ("[{0}] ya esta arriba en :{1}" -f $s.Name, $s.Port) -ForegroundColor Green
        continue
    }

    $dir = Join-Path $root $s.Dir
    $py  = Join-Path $dir ".venv\Scripts\python.exe"
    if (-not (Test-Path $py)) {
        Write-Host ("[{0}] FALTA el venv: {1}" -f $s.Name, $py) -ForegroundColor Red
        Write-Host ("        Crealo con:  cd `"{0}`"; uv sync   (o el metodo del README del sidecar)" -f $dir)
        continue
    }

    Write-Host ("[{0}] arrancando en :{1} ..." -f $s.Name, $s.Port) -ForegroundColor Cyan
    Start-Process -FilePath $py -ArgumentList "main.py" -WorkingDirectory $dir -WindowStyle Minimized
}

# Esperar a que respondan (hasta ~30s).
Write-Host "`nEsperando health..." -ForegroundColor DarkGray
foreach ($s in $sidecars) {
    $ok = $false
    for ($i = 0; $i -lt 15; $i++) {
        if (Test-Health $s.Port) { $ok = $true; break }
        Start-Sleep -Seconds 2
    }
    if ($ok) {
        Write-Host ("  OK  {0}  http://127.0.0.1:{1}/health" -f $s.Name, $s.Port) -ForegroundColor Green
    } else {
        Write-Host ("  --  {0}  no respondio en :{1} (revisa su ventana minimizada)" -f $s.Name, $s.Port) -ForegroundColor Yellow
    }
}

Write-Host "`nListo. Dejalos corriendo mientras usas el Cotizador." -ForegroundColor Green

# Downloads the ONNX embedder shipped with Lectio (multilingual-e5-small, Xenova).
# Run from the repo root before `tauri build` if the files are missing.

$ErrorActionPreference = "Stop"
$dest = Join-Path $PSScriptRoot "..\frontend_web\src-tauri\models\multilingual-e5-small"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$files = @(
    @{
        Name   = "model.onnx"
        Url    = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/onnx/model_quantized.onnx"
        Sha256 = "F80102D3F2A1229F387D3C81909990D8945513E347B0EAB049F7DE3C6F98C193"
    },
    @{
        Name   = "tokenizer.json"
        Url    = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/tokenizer.json"
        Sha256 = "0B44A9D7B51C3C62626640CDA0E2C2F70FDACDC25BBBD68038369D14EBDF4C39"
    }
)

foreach ($file in $files) {
    $path = Join-Path $dest $file.Name
    if (Test-Path $path) {
        $hash = (Get-FileHash $path -Algorithm SHA256).Hash
        if ($hash -eq $file.Sha256) {
            Write-Host "have $($file.Name)"
            continue
        }
        Remove-Item $path
    }
    Write-Host "get  $($file.Name)"
    curl.exe -L --fail --retry 3 -o $path $file.Url
    if ($LASTEXITCODE -ne 0) {
        throw "download failed: $($file.Url)"
    }
    $hash = (Get-FileHash $path -Algorithm SHA256).Hash
    if ($hash -ne $file.Sha256) {
        Remove-Item $path -ErrorAction SilentlyContinue
        throw "$($file.Name) hash mismatch"
    }
}

Write-Host "ok  $dest"

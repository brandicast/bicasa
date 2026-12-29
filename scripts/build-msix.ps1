param(
    [ValidateSet('Dev', 'Store')]
    [string]$Mode = 'Dev',
    [string]$Version = '',
    [switch]$SkipCargoBuild,
    [string]$IdentityName = '',
    [string]$Publisher = '',
    [string]$PublisherDisplayName = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$srcTauriDir = Join-Path $repoRoot 'src-tauri'
$tauriConfPath = Join-Path $srcTauriDir 'tauri.conf.json'
$msixDir = Join-Path $srcTauriDir 'msix'
$manifestTemplatePath = Join-Path $msixDir 'AppxManifest.template.xml'
$assetsSourceDir = Join-Path $msixDir 'Assets'
$localIdentityPath = Join-Path $msixDir 'store-identity.local.json'
$modeLower = $Mode.ToLowerInvariant()

function Fail-Build {
    param([string]$Message)
    Write-Error $Message
    exit 1
}

function Find-WindowsSdkToolDir {
    $kitsBinRoot = 'C:\Program Files (x86)\Windows Kits\10\bin'
    if (-not (Test-Path $kitsBinRoot)) {
        Fail-Build "Windows Kits bin directory not found: $kitsBinRoot"
    }

    $candidates = @()
    foreach ($dir in (Get-ChildItem -Path $kitsBinRoot -Directory)) {
        $parsedVer = $null
        if ([version]::TryParse($dir.Name, [ref]$parsedVer)) {
            $x64Dir = Join-Path $dir.FullName 'x64'
            if ((Test-Path (Join-Path $x64Dir 'makepri.exe')) -and
                (Test-Path (Join-Path $x64Dir 'makeappx.exe')) -and
                (Test-Path (Join-Path $x64Dir 'signtool.exe'))) {
                $candidates += [PSCustomObject]@{
                    Version = $parsedVer
                    Path    = $x64Dir
                }
            }
        }
    }

    if ($candidates.Count -eq 0) {
        Fail-Build "Could not find a Windows SDK x64 bin directory containing makepri.exe, makeappx.exe, and signtool.exe under $kitsBinRoot"
    }

    $best = $candidates | Sort-Object -Property Version -Descending | Select-Object -First 1
    return $best
}

function Test-HasPlaceholderOrDevToken {
    param([string]$Value)
    $tokens = @(
        'YOUR_',
        'EXAMPLE',
        'REPLACE',
        'TODO',
        '00000000-0000-0000-0000-000000000000',
        'brandicast-dev',
        'Bicasa.Dev'
    )
    foreach ($t in $tokens) {
        if ($Value.IndexOf($t, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            return $true
        }
    }
    return $false
}

function Assert-NoForbiddenFiles {
    param(
        [string[]]$Names,
        [string]$ContextLabel
    )
    $forbiddenExact = @(
        'msvcp140.dll',
        'msvcp140_1.dll',
        'vcruntime140.dll',
        'vcruntime140_1.dll',
        'priconfig.xml'
    )
    $violations = @()
    foreach ($name in $Names) {
        $leaf = [System.IO.Path]::GetFileName($name).ToLowerInvariant()
        if ($forbiddenExact -contains $leaf) {
            $violations += $name
        } elseif ($leaf.EndsWith('.pdb')) {
            $violations += $name
        }
    }
    if ($violations.Count -gt 0) {
        Fail-Build "Forbidden files detected in ${ContextLabel}: $($violations -join ', ')"
    }
}

# 1. Resolve version
if ([string]::IsNullOrWhiteSpace($Version)) {
    if (-not (Test-Path $tauriConfPath)) {
        Fail-Build "Missing tauri.conf.json: $tauriConfPath"
    }
    $tauriConf = Get-Content -Path $tauriConfPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $rawVer = [string]$tauriConf.version
    if ($rawVer -match '^\d+\.\d+\.\d+$') {
        $Version = "$rawVer.0"
    } else {
        $Version = $rawVer
    }
}
if ($Version -notmatch '^\d+\.\d+\.\d+\.\d+$') {
    Fail-Build "Invalid MSIX version '$Version'. Expected 4-part format (e.g. 0.3.3.0)."
}

# 2. Resolve Identity
if ($Mode -eq 'Dev') {
    if ([string]::IsNullOrWhiteSpace($IdentityName)) { $IdentityName = 'brandicast.Bicasa.Dev' }
    if ([string]::IsNullOrWhiteSpace($Publisher)) { $Publisher = 'CN=brandicast-dev' }
    if ([string]::IsNullOrWhiteSpace($PublisherDisplayName)) { $PublisherDisplayName = 'brandicast (Dev)' }
} else {
    if (Test-Path $localIdentityPath) {
        $localCfg = Get-Content -Path $localIdentityPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ([string]::IsNullOrWhiteSpace($IdentityName) -and ($null -ne $localCfg.identityName)) {
            $IdentityName = [string]$localCfg.identityName
        }
        if ([string]::IsNullOrWhiteSpace($Publisher) -and ($null -ne $localCfg.publisher)) {
            $Publisher = [string]$localCfg.publisher
        }
        if ([string]::IsNullOrWhiteSpace($PublisherDisplayName) -and ($null -ne $localCfg.publisherDisplayName)) {
            $PublisherDisplayName = [string]$localCfg.publisherDisplayName
        }
    }

    if ([string]::IsNullOrWhiteSpace($IdentityName) -or
        [string]::IsNullOrWhiteSpace($Publisher) -or
        [string]::IsNullOrWhiteSpace($PublisherDisplayName)) {
        Fail-Build "Store mode requires real Partner Center Identity values. Create src-tauri\msix\store-identity.local.json (from store-identity.example.json) or pass -IdentityName, -Publisher, and -PublisherDisplayName."
    }

    if ((Test-HasPlaceholderOrDevToken $IdentityName) -or
        (Test-HasPlaceholderOrDevToken $Publisher) -or
        (Test-HasPlaceholderOrDevToken $PublisherDisplayName)) {
        Fail-Build "Store mode refused placeholder or Dev identity values. Provide real Partner Center IdentityName, Publisher, and PublisherDisplayName."
    }

    if (-not $Publisher.StartsWith('CN=', [System.StringComparison]::OrdinalIgnoreCase)) {
        Fail-Build "Store mode requires -Publisher to start with 'CN=' (got '$Publisher')."
    }
}

# 3. Detect Windows SDK tools
$sdk = Find-WindowsSdkToolDir
$makepri = Join-Path $sdk.Path 'makepri.exe'
$makeappx = Join-Path $sdk.Path 'makeappx.exe'
$signtool = Join-Path $sdk.Path 'signtool.exe'
Write-Host "=== Bicasa MSIX Build ($Mode) ===" -ForegroundColor Cyan
Write-Host "Version    : $Version"
Write-Host "Identity   : $IdentityName"
Write-Host "Publisher  : $Publisher"
Write-Host "DisplayPub : $PublisherDisplayName"
Write-Host "WindowsSDK : $($sdk.Version) ($($sdk.Path))"

# 4. Build frontend + Rust release binary via Tauri CLI (custom-protocol embeds dist/)
if (-not $SkipCargoBuild) {
    Write-Host "`n[1/5] Building frontend & release binary (pnpm tauri build --no-bundle)..." -ForegroundColor Yellow
    Push-Location $repoRoot
    try {
        & pnpm tauri build --no-bundle
        if ($LASTEXITCODE -ne 0) {
            Fail-Build "pnpm tauri build --no-bundle failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "`n[1/5] Skipping frontend & Tauri release build (-SkipCargoBuild)." -ForegroundColor DarkGray
}

# 5. Verify required inputs exist & assert frontend assets are embedded in bicasa.exe
$targetDir = Join-Path $srcTauriDir 'target'
$releaseDir = Join-Path $targetDir 'release'
$exePath = Join-Path $releaseDir 'bicasa.exe'
$directMlPath = Join-Path (Join-Path $targetDir 'bicasa-resources') 'DirectML.dll'
$licensePath = Join-Path $repoRoot 'LICENSE'
$privacyPath = Join-Path $repoRoot 'PRIVACY.md'
$noticesPath = Join-Path $repoRoot 'THIRD_PARTY_NOTICES.md'

foreach ($required in @($exePath, $directMlPath, $licensePath, $privacyPath, $noticesPath, $manifestTemplatePath)) {
    if (-not (Test-Path $required)) {
        Fail-Build "Required build input missing: $required"
    }
}

$distDir = Join-Path $repoRoot 'dist'
$distIndexPath = Join-Path $distDir 'index.html'
$distAssetsDir = Join-Path $distDir 'assets'
if (-not (Test-Path $distIndexPath)) {
    Fail-Build "Missing built frontend entry: $distIndexPath. Re-run scripts/build-msix.ps1 without -SkipCargoBuild."
}
$distIndexHtml = Get-Content -Path $distIndexPath -Raw -Encoding UTF8
$bundleJsName = ''
if ($distIndexHtml -match 'assets/(index-[^"''\s>]+\.js)') {
    $candidateName = $Matches[1]
    if (Test-Path (Join-Path $distAssetsDir $candidateName)) {
        $bundleJsName = $candidateName
    }
}
if ([string]::IsNullOrWhiteSpace($bundleJsName)) {
    $distJsFiles = @(Get-ChildItem -Path $distAssetsDir -Filter 'index-*.js' -File -ErrorAction SilentlyContinue | Sort-Object -Property LastWriteTime -Descending)
    if ($distJsFiles.Count -eq 0) {
        Fail-Build "No dist\assets\index-*.js bundle found under $distAssetsDir. Re-run scripts/build-msix.ps1 without -SkipCargoBuild."
    }
    $bundleJsName = $distJsFiles[0].Name
}

$exeBytes = [System.IO.File]::ReadAllBytes($exePath)
$exeText = [System.Text.Encoding]::GetEncoding(28591).GetString($exeBytes)
if ($exeText.IndexOf($bundleJsName, [System.StringComparison]::Ordinal) -lt 0) {
    Fail-Build "Embedded frontend assertion failed: '$bundleJsName' was not found inside '$exePath'. The binary was likely built without 'pnpm tauri build --no-bundle' (custom-protocol). Re-run scripts/build-msix.ps1 without -SkipCargoBuild."
}
Write-Host "Verified embedded frontend asset in bicasa.exe: $bundleJsName" -ForegroundColor Green

$assetPngs = @(Get-ChildItem -Path $assetsSourceDir -Filter '*.png' -File -ErrorAction SilentlyContinue)
if ($assetPngs.Count -lt 40) {
    Fail-Build "Expected at least 40 PNG assets in $assetsSourceDir, found $($assetPngs.Count). Run scripts/generate-msix-assets.py."
}

# 6. Prepare clean staging directory
Write-Host "`n[2/5] Staging files..." -ForegroundColor Yellow
$stageRoot = Join-Path $targetDir 'msix-stage'
$stageDir = Join-Path $stageRoot $modeLower
if (Test-Path $stageDir) {
    Remove-Item -Path $stageDir -Recurse -Force
}
New-Item -Path $stageDir -ItemType Directory -Force | Out-Null
$stageAssetsDir = Join-Path $stageDir 'Assets'
New-Item -Path $stageAssetsDir -ItemType Directory -Force | Out-Null

Copy-Item -Path $exePath -Destination (Join-Path $stageDir 'bicasa.exe') -Force
Copy-Item -Path $directMlPath -Destination (Join-Path $stageDir 'DirectML.dll') -Force
Copy-Item -Path $licensePath -Destination (Join-Path $stageDir 'LICENSE') -Force
Copy-Item -Path $privacyPath -Destination (Join-Path $stageDir 'PRIVACY.md') -Force
Copy-Item -Path $noticesPath -Destination (Join-Path $stageDir 'THIRD_PARTY_NOTICES.md') -Force

foreach ($png in $assetPngs) {
    Copy-Item -Path $png.FullName -Destination (Join-Path $stageAssetsDir $png.Name) -Force
}

$templateXml = Get-Content -Path $manifestTemplatePath -Raw -Encoding UTF8
$renderedXml = $templateXml.
    Replace('{{IDENTITY_NAME}}', [System.Security.SecurityElement]::Escape($IdentityName)).
    Replace('{{PUBLISHER}}', [System.Security.SecurityElement]::Escape($Publisher)).
    Replace('{{VERSION}}', [System.Security.SecurityElement]::Escape($Version)).
    Replace('{{PUBLISHER_DISPLAY_NAME}}', [System.Security.SecurityElement]::Escape($PublisherDisplayName))

$manifestPath = Join-Path $stageDir 'AppxManifest.xml'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, $renderedXml, $utf8NoBom)

$stagedFiles = @(Get-ChildItem -Path $stageDir -Recurse -File | ForEach-Object { $_.FullName })
Assert-NoForbiddenFiles -Names $stagedFiles -ContextLabel 'staging directory'

# 7. Generate single combined resources.pri (keep priconfig and temp output outside stageDir)
Write-Host "`n[3/5] Generating resources.pri..." -ForegroundColor Yellow
$priConfig = Join-Path $stageRoot "priconfig-$modeLower.xml"
$priOutPath = Join-Path $stageRoot "resources-$modeLower.pri"
$priPath = Join-Path $stageDir 'resources.pri'
if (Test-Path $priConfig) {
    Remove-Item -Path $priConfig -Force
}
Get-ChildItem -Path $stageRoot -Filter "resources-$modeLower*.pri" -File -ErrorAction SilentlyContinue | Remove-Item -Force

& $makepri createconfig /cf $priConfig /dq en-US /pv 10.0.0 /o
if ($LASTEXITCODE -ne 0) {
    Fail-Build "makepri.exe createconfig failed with exit code $LASTEXITCODE"
}

# Remove <packaging> auto-split rules so all scales/qualifiers stay inside a single resources.pri
[xml]$priXml = [System.IO.File]::ReadAllText($priConfig, $utf8NoBom)
$packagingNode = $priXml.resources.SelectSingleNode('packaging')
if ($null -ne $packagingNode) {
    [void]$priXml.resources.RemoveChild($packagingNode)
}
[System.IO.File]::WriteAllText($priConfig, $priXml.OuterXml, $utf8NoBom)

& $makepri new /pr $stageDir /cf $priConfig /mn $manifestPath /of $priOutPath /o
$makepriExit = $LASTEXITCODE
if (Test-Path $priConfig) {
    Remove-Item -Path $priConfig -Force
}
if ($makepriExit -ne 0) {
    Fail-Build "makepri.exe new failed with exit code $makepriExit"
}
$extraStageRootPris = @(Get-ChildItem -Path $stageRoot -Filter "resources-$modeLower.*.pri" -File -ErrorAction SilentlyContinue)
if ($extraStageRootPris.Count -gt 0) {
    $extraNames = ($extraStageRootPris | ForEach-Object { $_.Name }) -join ', '
    $extraStageRootPris | Remove-Item -Force -ErrorAction SilentlyContinue
    Fail-Build "Unexpected split PRI files generated by makepri: $extraNames"
}
if (-not (Test-Path $priOutPath)) {
    Fail-Build "makepri.exe did not produce expected output: $priOutPath"
}
Move-Item -Path $priOutPath -Destination $priPath -Force

if (Test-Path (Join-Path $stageDir 'priconfig.xml')) {
    Remove-Item -Path (Join-Path $stageDir 'priconfig.xml') -Force
}
$stageSplitPris = @(Get-ChildItem -Path $stageDir -Filter 'resources.*.pri' -File -ErrorAction SilentlyContinue)
if ($stageSplitPris.Count -gt 0) {
    Fail-Build "Unexpected split PRI files in staging directory: $(($stageSplitPris | ForEach-Object { $_.Name }) -join ', ')"
}

# 8. Pack MSIX
Write-Host "`n[4/5] Packing MSIX..." -ForegroundColor Yellow
$bundleRoot = Join-Path $releaseDir 'bundle'
$outputDir = Join-Path $bundleRoot 'msix'
if (-not (Test-Path $outputDir)) {
    New-Item -Path $outputDir -ItemType Directory -Force | Out-Null
}
$outputMsix = Join-Path $outputDir "Bicasa_${Version}_x64_${modeLower}.msix"
if (Test-Path $outputMsix) {
    Remove-Item -Path $outputMsix -Force
}

& $makeappx pack /d $stageDir /p $outputMsix /o
if ($LASTEXITCODE -ne 0) {
    Fail-Build "makeappx.exe pack failed with exit code $LASTEXITCODE"
}

# 9. Sign in Dev mode only (Store mode remains unsigned for Partner Center)
$cerPath = ''
if ($Mode -eq 'Dev') {
    Write-Host "`n[5/5] Signing Dev MSIX..." -ForegroundColor Yellow
    $certDir = Join-Path $targetDir 'msix-dev-cert'
    if (-not (Test-Path $certDir)) {
        New-Item -Path $certDir -ItemType Directory -Force | Out-Null
    }
    $pfxPath = Join-Path $certDir 'bicasa-dev.pfx'
    $cerPath = Join-Path $certDir 'bicasa-dev.cer'
    $passPath = Join-Path $certDir 'bicasa-dev.pass.txt'

    $needNewCert = $true
    $pfxPass = ''
    if ((Test-Path $pfxPath) -and (Test-Path $cerPath) -and (Test-Path $passPath)) {
        try {
            $pfxPass = (Get-Content -Path $passPath -Raw -Encoding UTF8).Trim()
            $existingCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(
                $pfxPath,
                $pfxPass,
                [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::DefaultKeySet
            )
            if (($existingCert.Subject -eq $Publisher) -and ($existingCert.NotAfter -gt (Get-Date).AddDays(7))) {
                $needNewCert = $false
                Write-Host "Reusing existing Dev certificate: $($existingCert.Thumbprint) (expires $($existingCert.NotAfter.ToString('yyyy-MM-dd')))"
            }
            $existingCert.Dispose()
        } catch {
            Write-Host "Existing Dev certificate could not be reused; regenerating." -ForegroundColor DarkYellow
            $needNewCert = $true
        }
    }

    if ($needNewCert) {
        $pfxPass = [Convert]::ToBase64String((1..24 | ForEach-Object { [byte](Get-Random -Minimum 0 -Maximum 256) }))
        $securePass = ConvertTo-SecureString -String $pfxPass -Force -AsPlainText
        $cert = New-SelfSignedCertificate `
            -Type Custom `
            -Subject $Publisher `
            -KeyUsage DigitalSignature `
            -FriendlyName 'Bicasa Local Dev MSIX Signing' `
            -CertStoreLocation 'Cert:\CurrentUser\My' `
            -NotAfter (Get-Date).AddYears(2) `
            -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
        try {
            Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $securePass | Out-Null
            Export-Certificate -Cert $cert -FilePath $cerPath | Out-Null
            [System.IO.File]::WriteAllText($passPath, $pfxPass, $utf8NoBom)
            Write-Host "Generated new Dev certificate: $($cert.Thumbprint)"
        } finally {
            $storePath = Join-Path 'Cert:\CurrentUser\My' $cert.Thumbprint
            if (Test-Path $storePath) {
                Remove-Item -Path $storePath -Force -ErrorAction SilentlyContinue
            }
        }
    }

    & $signtool sign /fd SHA256 /f $pfxPath /p $pfxPass $outputMsix
    if ($LASTEXITCODE -ne 0) {
        Fail-Build "signtool.exe sign failed with exit code $LASTEXITCODE"
    }
} else {
    Write-Host "`n[5/5] Store mode: leaving MSIX unsigned for Partner Center submission." -ForegroundColor Yellow
}

# 10. Inspect packed MSIX archive
$zip = [System.IO.Compression.ZipFile]::OpenRead($outputMsix)
try {
    $entryNames = @($zip.Entries | ForEach-Object { $_.FullName })
} finally {
    $zip.Dispose()
}

$requiredEntries = @(
    'bicasa.exe',
    'DirectML.dll',
    'LICENSE',
    'PRIVACY.md',
    'THIRD_PARTY_NOTICES.md',
    'AppxManifest.xml',
    'resources.pri'
)
foreach ($req in $requiredEntries) {
    if (-not ($entryNames -contains $req)) {
        Fail-Build "Packed MSIX is missing required entry: $req"
    }
}

$splitPriEntries = @($entryNames | Where-Object { $_ -match '(?i)^resources\..+\.pri$' })
if ($splitPriEntries.Count -gt 0) {
    Fail-Build "Packed MSIX contains unexpected split PRI file(s): $($splitPriEntries -join ', ')"
}

$packedAssets = @($entryNames | Where-Object { $_ -match '^Assets/.+\.png$' })
if ($packedAssets.Count -lt 40) {
    Fail-Build "Expected at least 40 Assets/*.png entries inside MSIX, found $($packedAssets.Count)"
}

if ($Mode -eq 'Dev') {
    if (-not ($entryNames -contains 'AppxSignature.p7x')) {
        Fail-Build "Signed Dev MSIX is missing AppxSignature.p7x"
    }
} else {
    if ($entryNames -contains 'AppxSignature.p7x') {
        Fail-Build "Unsigned Store MSIX unexpectedly contains AppxSignature.p7x"
    }
}

Assert-NoForbiddenFiles -Names $entryNames -ContextLabel 'packed MSIX'

$fileInfo = Get-Item -Path $outputMsix
$sizeMb = [Math]::Round($fileInfo.Length / 1MB, 2)
$sha256 = (Get-FileHash -Path $outputMsix -Algorithm SHA256).Hash

Write-Host "`n=== MSIX Build Summary ===" -ForegroundColor Green
Write-Host "Output      : $outputMsix"
Write-Host "Size        : $($fileInfo.Length) bytes ($sizeMb MB)"
Write-Host "SHA-256     : $sha256"
Write-Host "Signed      : $(if ($Mode -eq 'Dev') { 'Yes (Dev self-signed)' } else { 'No (unsigned for Store)' })"
Write-Host "Total files : $($entryNames.Count)"
Write-Host "PNG assets  : $($packedAssets.Count)"
$topLevel = @($entryNames | Where-Object { $_ -notmatch '^Assets/' } | Sort-Object)
Write-Host "Non-asset entries:"
foreach ($item in $topLevel) {
    Write-Host "  - $item"
}

if ($Mode -eq 'Dev') {
    Write-Host "`n=== Local Sideload Commands ===" -ForegroundColor Cyan
    Write-Host "1) Trust dev cert (run once in elevated/Admin PowerShell):"
    Write-Host "   Import-Certificate -FilePath `"$cerPath`" -CertStoreLocation `"Cert:\LocalMachine\TrustedPeople`""
    Write-Host "2) Install (or upgrade in-place):"
    Write-Host "   Add-AppxPackage -Path `"$outputMsix`""
    Write-Host "3) Remove:"
    Write-Host "   Get-AppxPackage -Name `"$IdentityName`" | Remove-AppxPackage"
}

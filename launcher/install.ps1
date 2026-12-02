<#
.SYNOPSIS
Installs the alphaTab desktop launcher for the current user on Windows.

.DESCRIPTION
Downloads a private Node.js runtime, compiles alphaTab.exe, puts it on the desktop and in the
Start menu, and downloads and installs alphaTab so that the first start is quick. Run it again
after the launcher itself changes. See README.md.

.PARAMETER NoPrepare
Skips downloading and installing alphaTab now; the first start of alphaTab.exe does it instead.
#>
[CmdletBinding()]
param([switch] $NoPrepare)

$ErrorActionPreference = 'Stop'
# Invoke-WebRequest downloads much faster without its progress bar.
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$NodeVersion = '26.14.0'
$installDir = Join-Path $env:LOCALAPPDATA 'alphaTabLauncher'
$node = Join-Path $installDir 'node\node.exe'
$launcher = Join-Path $installDir 'launcher.mjs'
$exe = Join-Path $installDir 'alphaTab.exe'
$desktopExe = Join-Path ([Environment]::GetFolderPath('Desktop')) 'alphaTab.exe'
$startMenuLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'alphaTab.lnk'

function Step([string] $text) {
    Write-Host "`n==> $text" -ForegroundColor Cyan
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw 'Git is required. Install it from https://git-scm.com and run this installer again.'
}
$compiler = @('Framework64', 'Framework') |
    ForEach-Object { Join-Path $env:WINDIR "Microsoft.NET\$_\v4.0.30319\csc.exe" } |
    Where-Object { Test-Path $_ } |
    Select-Object -First 1
if (-not $compiler) {
    throw 'The .NET Framework 4 compiler (csc.exe) that ships with Windows was not found.'
}
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
New-Item -ItemType Directory -Force -Path $installDir | Out-Null

# Stop a running launcher so that its files can be replaced; it starts again at the end.
$running = @(Get-Process -Name alphaTab -ErrorAction SilentlyContinue | Where-Object { $_.Path -in @($exe, $desktopExe) })
if ($running.Count -gt 0) {
    Step 'Stopping alphaTab'
    Start-Process -FilePath $running[0].Path -ArgumentList '--stop' -Wait
    foreach ($process in $running) {
        if (-not $process.WaitForExit(30000)) {
            Stop-Process -Id $process.Id -Force
        }
    }
}

$installedVersion = if (Test-Path $node) { & $node --version } else { '' }
if ($installedVersion -ne "v$NodeVersion") {
    Step "Downloading Node.js $NodeVersion"
    $name = "node-v$NodeVersion-win-$arch"
    $base = "https://nodejs.org/dist/v$NodeVersion"
    $temp = Join-Path ([IO.Path]::GetTempPath()) "alphaTabLauncher-$([Guid]::NewGuid().ToString('N'))"
    New-Item -ItemType Directory -Path $temp | Out-Null
    try {
        $zip = Join-Path $temp "$name.zip"
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$name.zip" -OutFile $zip
        $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
        $line = $sums -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -like "* $name.zip" } | Select-Object -First 1
        if (-not $line) {
            throw "Node.js publishes no checksum for $name.zip."
        }
        if ((Get-FileHash -Algorithm SHA256 $zip).Hash -ne ($line -split '\s+')[0]) {
            throw 'The Node.js download is corrupt. Run the installer again.'
        }
        $extracted = Join-Path $temp 'extracted'
        New-Item -ItemType Directory -Path $extracted | Out-Null
        if (Get-Command tar.exe -ErrorAction SilentlyContinue) {
            tar.exe -xf $zip -C $extracted
            if ($LASTEXITCODE -ne 0) { throw 'Extracting Node.js failed.' }
        } else {
            Expand-Archive -Path $zip -DestinationPath $extracted
        }
        $nodeDir = Split-Path $node
        if (Test-Path $nodeDir) {
            Remove-Item -Recurse -Force $nodeDir
        }
        Move-Item (Join-Path $extracted $name) $nodeDir
    } finally {
        Remove-Item -Recurse -Force $temp -ErrorAction SilentlyContinue
    }
}

Step 'Installing the launcher'
Copy-Item -Force (Join-Path $PSScriptRoot 'launcher.mjs') $launcher
& $compiler /nologo /target:winexe /optimize+ "/out:$exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $PSScriptRoot 'windows\AlphaTabLauncher.cs')
if ($LASTEXITCODE -ne 0) {
    throw 'Compiling alphaTab.exe failed.'
}
Copy-Item -Force $exe $desktopExe
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($startMenuLink)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $installDir
$shortcut.Description = 'Start the alphaTab player'
$shortcut.Save()

# Files of earlier launcher builds.
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $installDir 'launch-player.mjs'), (Join-Path $installDir 'AlphaTabLauncher.cs')
Get-ChildItem $installDir -Directory -Filter 'node-v*' | Remove-Item -Recurse -Force

if (-not $NoPrepare) {
    Step 'Downloading and installing alphaTab (the first time takes a few minutes)'
    & $node $launcher prepare
    if ($LASTEXITCODE -ne 0) {
        throw 'Installing alphaTab failed; see the messages above.'
    }
}

if ($running.Count -gt 0) {
    Start-Process -FilePath $desktopExe -ArgumentList '--no-browser'
    Write-Host "`nalphaTab is installed and running again." -ForegroundColor Green
} else {
    Write-Host "`nalphaTab is installed. Start it with alphaTab on your desktop or in the Start menu." -ForegroundColor Green
}

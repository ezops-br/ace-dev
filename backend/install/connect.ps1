param([Parameter(Mandatory)][string]$AceUrl, [Parameter(Mandatory)][string]$Token)
# ACE is licensed under https://polyformproject.org/licenses/perimeter/1.0.1/
$ErrorActionPreference = 'Stop'
$previousToken = $env:ACE_TOKEN
$previousUrl = $env:ACE_URL
$env:ACE_TOKEN = $null
$stage = $null
$result = 1
try {
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne 'AMD64') { throw 'ACE requires x64 Windows.' }
    $root = Join-Path $HOME '.ace\runtime'
    $stage = Join-Path $root ('.connect-' + [Guid]::NewGuid())
    New-Item -ItemType Directory -Force $stage | Out-Null
    $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    function Test-Node($binary) {
        if (!$binary -or !(Test-Path -LiteralPath $binary -PathType Leaf)) { return $false }
        $supported = & $binary -p "process.arch === 'x64' && Number(process.versions.node.split('.')[0]) >= 24"
        return ($LASTEXITCODE -eq 0 -and $supported -eq 'true')
    }
    if (!(Test-Node $node)) {
        $node = Join-Path $root 'node-v24.23.0-win-x64.exe'
        if (!(Test-Node $node)) {
            Write-Host 'Installing Node.js v24.23.0 for Windows x64.'
            $download = Join-Path $stage 'node.exe'
            curl.exe -fsSL https://nodejs.org/dist/v24.23.0/win-x64/node.exe -o $download
            if ($LASTEXITCODE) { throw 'Could not download Node.js.' }
            $hash = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash
            if ($hash -ne '1a86b01b32f129527aaf4226c334a8f75a0d318fd021c9f05112f3b8bac08c25') { throw 'Node.js checksum mismatch.' }
            if (!(Test-Node $download)) { throw 'This Node.js release cannot run on this computer.' }
            try { [IO.File]::Move($download, $node) } catch { if (!(Test-Node $node)) { throw } }
        }
    }
    $daemon = Join-Path $stage 'daemon.mjs'
    curl.exe -fsSL ($AceUrl.TrimEnd('/') + '/api/install/daemon.mjs') -o $daemon
    if ($LASTEXITCODE) { throw 'Could not download the ACE daemon.' }
    $env:ACE_URL = $AceUrl
    $env:ACE_TOKEN = $Token
    & $node $daemon
    $result = $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine('ACE connection failed. ' + $_.Exception.Message)
} finally {
    $env:ACE_TOKEN = $previousToken
    $env:ACE_URL = $previousUrl
    if ($stage) { Remove-Item -LiteralPath $stage -Force -Recurse -ErrorAction SilentlyContinue }
    $global:LASTEXITCODE = $result
}

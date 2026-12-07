#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'This script requires Windows because it uses Windows DPAPI.'
}

$repoPath = Split-Path -Parent $PSScriptRoot
$secretPath = Join-Path $env:LOCALAPPDATA 'TourismAiAvatar/secrets.json'
$credentials = [ordered]@{
    APP_ADMIN_PASSWORD = $null
    CHAT_API_KEY = $null
    EMBEDDING_API_KEY = $null
    ASR_API_KEY = $null
    TTS_API_KEY = $null
}

$dockerPath = (Get-Command docker.exe -CommandType Application).Source
$command = New-Object Diagnostics.ProcessStartInfo
$command.FileName = $dockerPath
$command.WorkingDirectory = $repoPath
$command.Arguments = 'compose -f compose.yaml'
$command.UseShellExecute = $false
$command.RedirectStandardOutput = $true
$command.RedirectStandardError = $true

Push-Location -LiteralPath $repoPath
try {
    # Build before any credentials are decrypted.
    & $dockerPath compose --progress quiet -f compose.yaml build api
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose build failed (exit $LASTEXITCODE)."
    }

    if (Test-Path -LiteralPath $secretPath) {
        $command.Arguments += ' -f compose.secrets.yaml'
        try {
            $storedValues = Get-Content -LiteralPath $secretPath -Raw | ConvertFrom-Json
            foreach ($name in @($credentials.Keys)) {
                $encryptedValue = $storedValues.$name
                if (-not $encryptedValue) {
                    $command.EnvironmentVariables["TOURISM_RUNTIME_$name"] = ''
                    continue
                }

                $credentials[$name] = ConvertTo-SecureString -String $encryptedValue
                $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($credentials[$name])
                try {
                    $command.EnvironmentVariables["TOURISM_RUNTIME_$name"] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
                }
                finally {
                    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
                }
            }
        }
        catch {
            throw 'Could not decrypt credentials. Run configure-secrets.ps1 in the current Windows account.'
        }
    }

    # Force recreation so changed credentials replace secret files in the old container.
    $command.Arguments += ' up -d --no-build --force-recreate --wait'
    $process = [Diagnostics.Process]::Start($command)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $null = $stdout.GetAwaiter().GetResult()
        $null = $stderr.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) {
            throw "Docker Compose startup failed (exit $($process.ExitCode)). Check Docker Desktop, .env and the published port."
        }
    }
    finally {
        $process.Dispose()
    }

    $publishedAddress = & $dockerPath compose -f compose.yaml port api 8000
    if ($LASTEXITCODE -ne 0 -or $publishedAddress -notmatch '^(?<host>[0-9a-fA-F:.\[\]]+):(?<port>[0-9]+)$') {
        throw 'The service started, but its published address could not be read.'
    }

    $address = $Matches['host']
    $port = $Matches['port']
    if ($address -eq '0.0.0.0') {
        $address = '127.0.0.1'
    }
    if ($address -eq '[::]') {
        $address = '[::1]'
    }
    Write-Host "Admin UI  http://${address}:${port}/admin/"
    Write-Host "Health    http://${address}:${port}/healthz"
}
finally {
    foreach ($name in $credentials.Keys) {
        $command.EnvironmentVariables.Remove("TOURISM_RUNTIME_$name")
        if ($null -ne $credentials[$name]) {
            $credentials[$name].Dispose()
        }
    }
    Pop-Location
}

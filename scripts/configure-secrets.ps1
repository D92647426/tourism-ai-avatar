#Requires -Version 5.1
[CmdletBinding()]
param([switch] $SharedModelKey)

$ErrorActionPreference = 'Stop'

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'This script requires Windows because it uses Windows DPAPI.'
}

$repoPath = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $repoPath '.env'
if (-not (Test-Path -LiteralPath $envPath)) {
    [IO.File]::Copy((Join-Path $repoPath '.env.example'), $envPath)
    Write-Host 'Created .env for non-secret settings. Fill in the Base URLs before starting.'
}

$secretDirectory = Join-Path $env:LOCALAPPDATA 'TourismAiAvatar'
$secretPath = Join-Path $secretDirectory 'secrets.json'
$values = [ordered]@{}
if (Test-Path -LiteralPath $secretPath) {
    try {
        $storedValues = Get-Content -LiteralPath $secretPath -Raw | ConvertFrom-Json
        foreach ($property in $storedValues.PSObject.Properties) {
            $values[$property.Name] = $property.Value
        }
    }
    catch {
        throw 'Could not read the Windows credential store. Check the file under Local AppData.'
    }
}

function Read-ProtectedValue([string] $Prompt) {
    $secureValue = Read-Host -Prompt $Prompt -AsSecureString
    try {
        if ($secureValue.Length -gt 0) {
            ConvertFrom-SecureString -SecureString $secureValue
        }
    }
    finally {
        $secureValue.Dispose()
    }
}

$modelKeys = [ordered]@{
    CHAT_API_KEY = 'Chat API key'
    EMBEDDING_API_KEY = 'Embedding API key'
    ASR_API_KEY = 'Speech recognition (ASR) API key'
    TTS_API_KEY = 'Speech synthesis (TTS) API key'
}

$updates = [ordered]@{}
Write-Host 'Input is hidden. Press Enter to keep an existing value or skip an unset value.'
if ($SharedModelKey) {
    $sharedValue = Read-ProtectedValue 'Shared API key for all four models'
    if ($sharedValue) {
        foreach ($name in $modelKeys.Keys) {
            $updates[$name] = $sharedValue
        }
    }
}
else {
    foreach ($name in $modelKeys.Keys) {
        $protectedValue = Read-ProtectedValue $modelKeys[$name]
        if ($protectedValue) {
            $updates[$name] = $protectedValue
        }
    }
}

$password = Read-ProtectedValue 'Local administrator password'
if ($password) {
    $updates['APP_ADMIN_PASSWORD'] = $password
}

if ($updates.Count -eq 0) {
    Write-Host 'No credentials were entered.'
    return
}
foreach ($name in $updates.Keys) {
    $values[$name] = $updates[$name]
}

[void][IO.Directory]::CreateDirectory($secretDirectory)
$tempPath = Join-Path $secretDirectory ([IO.Path]::GetRandomFileName())
try {
    [IO.File]::WriteAllText($tempPath, ($values | ConvertTo-Json))
    if ([IO.File]::Exists($secretPath)) {
        [IO.File]::Replace($tempPath, $secretPath, [NullString]::Value)
    }
    else {
        [IO.File]::Move($tempPath, $secretPath)
    }
}
finally {
    if ([IO.File]::Exists($tempPath)) {
        [IO.File]::Delete($tempPath)
    }
}

Write-Host 'Saved encrypted credentials for the current Windows account.'

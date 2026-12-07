param(
    [string]$VoiceName,
    [switch]$ListVoices,
    [string]$OutputDir = (Join-Path $PSScriptRoot 'audio')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$reader = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = @($reader.GetInstalledVoices() | Where-Object {
        $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN'
    } | ForEach-Object { $_.VoiceInfo })
    if ($ListVoices) {
        $voices | Select-Object Name, Culture
        return
    }
    if ($VoiceName) { $voices = @($voices | Where-Object { $_.Name -eq $VoiceName }) }
    if ($voices.Count -eq 0) {
        throw 'No matching installed zh-CN System.Speech voice. See README.md, or use Piper.'
    }
    $reader.SelectVoice($voices[0].Name)
    $reader.Rate = -1
    $pack = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'stops.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    $seen = @{}
    foreach ($stop in $pack.stops) {
        if ($stop.id -cnotmatch '^[a-z0-9][a-z0-9-]{0,63}\z' -or $seen.ContainsKey($stop.id) -or
            [string]::IsNullOrWhiteSpace($stop.text)) { throw 'Invalid stop ID or narration text.' }
        $seen[$stop.id] = $true
    }
    New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    $root = (Resolve-Path -LiteralPath $OutputDir).Path
    foreach ($stop in $pack.stops) {
        $output = Join-Path $root ($stop.id + '.wav')
        $temp = Join-Path $root ([Guid]::NewGuid().ToString() + '.wav')
        try {
            $reader.SetOutputToWaveFile($temp)
            try { $reader.Speak($stop.text) } finally { $reader.SetOutputToNull() }
            Move-Item -LiteralPath $temp -Destination $output -Force
            Write-Output $output
        } finally {
            if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
        }
    }
} finally { $reader.Dispose() }

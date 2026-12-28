$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
$profilePath = if ($env:ZSCODE_CONFIG_DIR) { $env:ZSCODE_CONFIG_DIR } else { Join-Path $HOME '.zscode' }
if (-not [IO.Path]::IsPathRooted($profilePath)) { throw 'ZSCODE_CONFIG_DIR must be an absolute path.' }
$null = [IO.Directory]::CreateDirectory($profilePath)
$dest = Join-Path $profilePath 'deepseek.dpapi'
$secure = Read-Host 'ZScode - DeepSeek API key' -AsSecureString
if ($secure.Length -lt 12) { throw 'No key saved.' }
$credential = [System.Net.NetworkCredential]::new('', $secure)
try {
    $request = [Net.WebRequest]::Create('https://api.deepseek.com/models')
    $request.AllowAutoRedirect = $false
    $request.Timeout = 20000
    $request.Headers['Authorization'] = 'Bearer ' + $credential.Password
    $response = $request.GetResponse()
    try {
        if ([int]$response.StatusCode -ne 200) { throw 'Unexpected status code' }
    } finally {
        $response.Dispose()
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes($credential.Password)
    $ciphertext = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
    [IO.File]::WriteAllBytes($dest, $ciphertext)
    Write-Output 'ZScode: DeepSeek key verified and saved for this Windows account.'
} catch {
    $failure = $_.Exception.GetBaseException()
    if ($failure.Response) {
        Write-Output ('ZScode: validation failed, HTTP ' + [int]$failure.Response.StatusCode)
    } else {
        Write-Output ('ZScode: validation or storage failed at line ' + $_.InvocationInfo.ScriptLineNumber + ' (' + $failure.GetType().Name + ').')
    }
    exit 1
} finally {
    if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    $request = $null
    $credential = $null
    $secure.Dispose()
}

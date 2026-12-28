param(
    [Parameter(Mandatory=$true)][string]$WorktreeRoot,
    [switch]$Web
)
$ErrorActionPreference = 'Stop'
if ($WorktreeRoot -notmatch '^[A-BD-Z]:[\\/]' -or $WorktreeRoot -match '(^|[\\/])\.\.([\\/]|$)') {
    throw 'Choose an approved absolute worktree folder on a non-C drive.'
}
$originalRoot = $env:ZSCODE_TEST_WORKTREE_ROOT
$originalWeb = $env:ZSCODE_TEST_WEB
$originalPath = $env:Path
$code = 1
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $env:ZSCODE_TEST_WORKTREE_ROOT = [IO.Path]::GetFullPath($WorktreeRoot)
    $env:ZSCODE_TEST_WEB = if ($Web) { '1' } else { '0' }
    $runtime = if (Test-Path -LiteralPath '.\vendor\node\node.exe') {
        $env:Path = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
        '.\vendor\node\node.exe'
    } else { 'node.exe' }
    & .\win-build.cmd
    if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
    & $runtime --test --test-concurrency=1 tests/guardrails.test.mjs tests/session.test.mjs tests/tools.test.mjs
    $code = $LASTEXITCODE
} finally {
    Pop-Location
    $env:ZSCODE_TEST_WORKTREE_ROOT = $originalRoot
    $env:ZSCODE_TEST_WEB = $originalWeb
    $env:Path = $originalPath
}
exit $code

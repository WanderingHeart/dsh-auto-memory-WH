param(
  [ValidateSet('Initialize','Install','Dump','Remove','Boot','PeerCheck')][string]$Phase,
  [string]$Package,
  [switch]$AllowDownload,
  [switch]$ForceReinstall,
  [string]$TestHome='installation-home',
  [string]$Profile='wh-s05'
)
$ErrorActionPreference='Stop'
$projectRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if ($TestHome -notmatch '^[a-z][a-z0-9-]*$' -or $Profile -notmatch '^wh-[a-z0-9-]+$') {
  throw 'Only named isolated S05 homes and wh-* profiles are allowed'
}
$testHome=Join-Path $projectRoot ('.work/S05/'+$TestHome)
if (-not $testHome.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Invalid isolated root'
}

# 彻底隔离环境：清除任何凭据与宿主机 DSH_* 变量，避免触碰日常 ~/.dsh
foreach ($entry in Get-ChildItem Env:) {
  if ($entry.Name -match 'API_KEY|TOKEN|SECRET|PASSWORD|^DSH_') {
    Remove-Item -LiteralPath ('Env:' + $entry.Name)
  }
}
$env:DSH_HOME=$testHome
$env:LOCALAPPDATA=Join-Path $testHome 'local-appdata'
$env:APPDATA=Join-Path $testHome 'appdata'
$env:XDG_CACHE_HOME=Join-Path $testHome 'cache'
$env:npm_config_cache=Join-Path $testHome 'npm-cache'
$env:PNPM_HOME=Join-Path $testHome 'pnpm-home'
$env:npm_config_ignore_scripts='true'
$env:npm_config_update_notifier='false'

$workspace=Join-Path $testHome 'synthetic-workspace'
New-Item -ItemType Directory -Path $workspace -Force | Out-Null
Set-Location -LiteralPath $workspace

$desktopExe='C:\DeepSeek Harness\DeepSeek Harness.exe'
$cli='C:\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
$bundledPnpm='C:\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs'
$storeDir=Join-Path $testHome 'pnpm-store'
$profileDir=Join-Path $testHome ('profiles/'+$Profile)
$profileManifest=Join-Path $profileDir 'package.json'

function Test-DshCliAvailable {
  return (Test-Path -LiteralPath $cli) -and (Test-Path -LiteralPath $bundledPnpm)
}

function Invoke-IsolatedPnpm([string[]]$PnpmArgs) {
  Push-Location -LiteralPath $profileDir
  try {
    if ((Test-Path -LiteralPath $desktopExe) -and (Test-Path -LiteralPath $bundledPnpm)) {
      $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
      $env:ELECTRON_RUN_AS_NODE = '1'
      try {
        & $desktopExe --expose-internals $bundledPnpm @PnpmArgs
        return $LASTEXITCODE
      } finally {
        if ($null -eq $prevRunAsNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        else { $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode }
      }
    }
    $pnpmCmd = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
    if (-not $pnpmCmd) { throw 'Neither bundled DSH pnpm nor system pnpm.cmd is available' }
    & $pnpmCmd.Source @PnpmArgs
    return $LASTEXITCODE
  } finally {
    Pop-Location
  }
}

switch ($Phase) {
  'Initialize' {
    if (Test-Path -LiteralPath $profileManifest) {
      throw 'Already initialized; will not overwrite profile'
    }
    if (Test-DshCliAvailable) {
      & $cli --profile $Profile --from-default-profile web --dump-config
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } else {
      # 回退方案：当某些 DSH 版本的内置 CLI 缺失运行时，直接创建最小合规隔离 profile
      New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
      $pkgObj = @{
        name = "dsh-profile-$Profile"
        private = $true
        dependencies = @{}
        dsh = @{ profile = @{ bundles = @('@deepseek-ai/dsh-base') } }
      } | ConvertTo-Json -Depth 5
      [IO.File]::WriteAllText($profileManifest, $pkgObj + "`n", [Text.UTF8Encoding]::new($false))
    }
    $documents=(Join-Path $testHome 'synthetic-documents').Replace('\','/')
    $override="- id: workspace-controller`n  config:`n    documentsDirectory: ""$documents""`n"
    [IO.File]::WriteAllText((Join-Path $profileDir 'cordis.patch.yml'), $override, [Text.UTF8Encoding]::new($false))
  }
  'Dump' {
    & $cli --profile $Profile --dump-config
  }
  'PeerCheck' {
    $env:npm_config_offline='true'
    if (Test-DshCliAvailable) {
      & $cli plugin --profile $Profile peers check
    } else {
      $code = Invoke-IsolatedPnpm @('peers','check')
      exit $code
    }
  }
  'Boot' {
    $patch=Get-Content -LiteralPath (Join-Path $profileDir 'cordis.patch.yml') -Raw
    if (-not $patch.Contains('documentsDirectory:') -or -not $patch.Contains('synthetic-documents')) {
      throw 'Explicit synthetic Documents override required before starting browser tests'
    }
    & $cli --profile $Profile --no-open --host 127.0.0.1 --port 0
  }
  'Install' {
    $packPath=[IO.Path]::GetFullPath($Package)
    if (-not $packPath.StartsWith((Join-Path $projectRoot '.work')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or -not $packPath.EndsWith('.tgz')) {
      throw 'Only a local project test package is allowed'
    }
    $mode=if($AllowDownload){'--prefer-offline'}else{'--offline'}
    if ($ForceReinstall -and (Test-Path -LiteralPath (Join-Path $profileDir 'node_modules/dsh-auto-memory-wh/package.json'))) {
      # pnpm v11/v12 对覆盖后的同名本地 tgz 会命中缓存，仅在显式 -ForceReinstall 时先卸载再装
      if (Test-DshCliAvailable) {
        & $cli plugin --profile $Profile remove dsh-auto-memory-wh --store-dir $storeDir
      } else {
        $null = Invoke-IsolatedPnpm @('remove','dsh-auto-memory-wh','--store-dir',$storeDir)
      }
    }
    if (Test-DshCliAvailable) {
      & $cli plugin --profile $Profile add $packPath --ignore-scripts $mode --store-dir $storeDir
    } else {
      $fileSpec = 'file:' + $packPath.Replace('\','/')
      $code = Invoke-IsolatedPnpm @('add',$fileSpec,'--ignore-scripts',$mode,'--store-dir',$storeDir)
      exit $code
    }
  }
  'Remove' {
    $env:npm_config_offline='true'
    if (Test-DshCliAvailable) {
      & $cli plugin --profile $Profile remove dsh-auto-memory-wh --store-dir $storeDir
    } else {
      $code = Invoke-IsolatedPnpm @('remove','dsh-auto-memory-wh','--store-dir',$storeDir)
      exit $code
    }
  }
}
exit $LASTEXITCODE

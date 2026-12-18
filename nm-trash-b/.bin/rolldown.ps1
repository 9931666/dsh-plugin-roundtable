#!/usr/bin/env pwsh
$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent

$exe=""
$pathsep=":"
$env_node_path=$env:NODE_PATH
$new_node_path="F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules\rolldown\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules"
if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {
  # Fix case when both the Windows and Linux builds of Node
  # are installed in the same directory
  $exe=".exe"
  $pathsep=";"
} else {
  $new_node_path="/mnt/f/AI/DSH/1changyong/dsh-plugin-roundtable/node_modules/.pnpm/rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3/node_modules/rolldown/node_modules:/mnt/f/AI/DSH/1changyong/dsh-plugin-roundtable/node_modules/.pnpm/rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3/node_modules:/mnt/f/AI/DSH/1changyong/dsh-plugin-roundtable/node_modules/.pnpm/node_modules"
}
if ([string]::IsNullOrEmpty($env_node_path)) {
  $env:NODE_PATH=$new_node_path
} else {
  $env:NODE_PATH="$new_node_path$pathsep$env_node_path"
}

$ret=0
if (Test-Path "$basedir/node$exe") {
  # Support pipeline input
  if ($MyInvocation.ExpectingInput) {
    $input | & "$basedir/node$exe"  "$basedir/../rolldown/bin/cli.mjs" $args
  } else {
    & "$basedir/node$exe"  "$basedir/../rolldown/bin/cli.mjs" $args
  }
  $ret=$LASTEXITCODE
} else {
  # Support pipeline input
  if ($MyInvocation.ExpectingInput) {
    $input | & "node$exe"  "$basedir/../rolldown/bin/cli.mjs" $args
  } else {
    & "node$exe"  "$basedir/../rolldown/bin/cli.mjs" $args
  }
  $ret=$LASTEXITCODE
}
$env:NODE_PATH=$env_node_path
exit $ret

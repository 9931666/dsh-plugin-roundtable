@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\tsdown@0.15.12_@emnapi+core_18e46261857683ca49c74c5f259cc03b\node_modules\tsdown\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\tsdown@0.15.12_@emnapi+core_18e46261857683ca49c74c5f259cc03b\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\tsdown@0.15.12_@emnapi+core_18e46261857683ca49c74c5f259cc03b\node_modules\tsdown\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\tsdown@0.15.12_@emnapi+core_18e46261857683ca49c74c5f259cc03b\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\tsdown\dist\run.mjs" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\tsdown\dist\run.mjs" %*
)

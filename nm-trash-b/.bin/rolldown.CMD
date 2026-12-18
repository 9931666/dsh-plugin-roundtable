@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules\rolldown\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules\rolldown\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\rolldown@1.0.0-beta.45_@emn_2d35ae64660d79dc18ea439d945333e3\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\rolldown\bin\cli.mjs" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\rolldown\bin\cli.mjs" %*
)

@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\typescript@5.9.3\node_modules\typescript\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\typescript@5.9.3\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\typescript@5.9.3\node_modules\typescript\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\typescript@5.9.3\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\typescript\bin\tsserver" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\typescript\bin\tsserver" %*
)

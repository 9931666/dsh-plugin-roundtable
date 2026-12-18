@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\@deepseek-ai+cordis@4.1.0\node_modules\@deepseek-ai\cordis\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\@deepseek-ai+cordis@4.1.0\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\@deepseek-ai+cordis@4.1.0\node_modules\@deepseek-ai\cordis\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\@deepseek-ai+cordis@4.1.0\node_modules;F:\AI\DSH\1changyong\dsh-plugin-roundtable\node_modules\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\@deepseek-ai\cordis\bin.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\@deepseek-ai\cordis\bin.js" %*
)

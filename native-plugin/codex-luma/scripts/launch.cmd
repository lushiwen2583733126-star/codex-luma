@echo off
setlocal
rem Starts the Codex Luma MCP server with the Node runtime that Codex provides,
rem falling back to a system Node.js 22.13 or newer (node:sqlite is required).
if "%~1"=="" (
  echo Codex Luma could not start: missing server path. 1>&2
  exit /b 64
)
set "NODE_NO_WARNINGS=1"
if defined CODEX_MCP_NODE_PATH if exist "%CODEX_MCP_NODE_PATH%" (
  "%CODEX_MCP_NODE_PATH%" %*
  exit /b
)
if defined CODEX_ELECTRON_RESOURCES_PATH if exist "%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe" (
  "%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe" %*
  exit /b
)
if defined CODEX_CLI_PATH for %%I in ("%CODEX_CLI_PATH%") do if exist "%%~dpIcua_node\bin\node.exe" (
  "%%~dpIcua_node\bin\node.exe" %*
  exit /b
)
if defined USERPROFILE if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" (
  "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" %*
  exit /b
)
where node >nul 2>&1
if not errorlevel 1 (
  node %*
  exit /b
)
echo Codex Luma could not find a Node.js runtime. Install Node.js 22.13 or newer. 1>&2
exit /b 127

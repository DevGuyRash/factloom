@echo off
setlocal DisableDelayedExpansion
if "%~1"=="__complete" (
  node "%~dp0tools\src\launcher-readiness.mjs" __complete 2>nul || exit /b 0
) else (
  where node >nul 2>nul || (echo Node.js is not installed: get version 22.18 or later from https://nodejs.org 1>&2 & exit /b 1)
  node "%~dp0tools\src\launcher-readiness.mjs" || exit /b 1
)
rem Parse the exit before an update can replace this file. Expand the status after Node returns.
node --disable-warning=ExperimentalWarning "%~dp0tools\src\cli.ts" %* & call exit /b %%errorlevel%%

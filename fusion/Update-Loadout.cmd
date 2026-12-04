@echo off
rem SPDX-License-Identifier: Apache-2.0
setlocal
if "%~1"=="" (
  echo Usage: Update-Loadout.cmd "old Loadout folder" ["existing instance folder"]
  exit /b 2
)
"%~dp0node.exe" "%~dp0tools\updater.mjs" manual "%~1" "%~2"
exit /b %errorlevel%

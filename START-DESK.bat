@echo off
rem Starts the Axhorizon Polymarket Desk desktop app (same as the desktop shortcut).
cd /d "%~dp0"
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."

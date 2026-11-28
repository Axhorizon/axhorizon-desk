@echo off
cd /d "%~dp0"
echo Installing the official Polymarket SDK into .trading-lib (pinned versions). No keys are requested.
python -m pip install --disable-pip-version-check --target .trading-lib -r live-sdk.lock.txt
if errorlevel 1 (echo Installation failed.) else (echo Installed. Restart Axhorizon Polymarket Desk.)
pause

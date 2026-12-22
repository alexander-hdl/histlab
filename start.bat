@echo off
cd /d "%~dp0"
python tools\serve.py 8765 --open
if errorlevel 1 pause

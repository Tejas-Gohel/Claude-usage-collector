@echo off
REM Daily AI-Manager review refresh. Delegates to the PowerShell wrapper, which runs
REM headless Claude Code and records each run's outcome to refresh-history.jsonl so the
REM dashboard can show a per-day history of why the review did (or didn't) update.
REM Portable: derives the repo root from this file's location.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0refresh-review.ps1"

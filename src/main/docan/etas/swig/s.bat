@echo off
cd /d "%~dp0"
swig -I"../inc" -c++ -javascript -napi ./etas.i

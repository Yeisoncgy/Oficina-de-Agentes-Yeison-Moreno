@echo off
rem Deja Colmena con su icono en el escritorio y en el menu Inicio, y la abre (la primera vez instala lo que necesita)
cscript //nologo "%~dp0launcher\instalar-windows.js"
start "" wscript.exe "%~dp0launcher\Colmena.js"

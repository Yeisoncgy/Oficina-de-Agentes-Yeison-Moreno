// Crea los accesos directos de Colmena en Windows, con su icono: en el escritorio y en el menu Inicio.
// Lo usan Instalar-Windows.cmd y `npm run instalar:windows`. Se puede repetir (por ejemplo si mueves la carpeta).
// Con --quitar los borra (no toca los datos de Colmena).
// Es JScript de Windows Script Host, como Colmena.js: sin sintaxis moderna y solo con caracteres ASCII.
var shell = WScript.CreateObject('WScript.Shell');
var fso = WScript.CreateObject('Scripting.FileSystemObject');
var launcher = fso.GetParentFolderName(WScript.ScriptFullName);
var remove = WScript.Arguments.length > 0 && WScript.Arguments(0) === '--quitar';
var places = [shell.SpecialFolders('Desktop'), shell.SpecialFolders('Programs')];

for (var i = 0; i < places.length; i += 1) {
  var file = places[i] + '\\Colmena.lnk';
  if (remove) {
    if (fso.FileExists(file)) fso.DeleteFile(file);
    continue;
  }
  var link = shell.CreateShortcut(file);
  link.TargetPath = shell.ExpandEnvironmentStrings('%SystemRoot%\\System32\\wscript.exe');
  link.Arguments = '"' + launcher + '\\Colmena.js"';
  link.WorkingDirectory = fso.GetParentFolderName(launcher);
  link.IconLocation = launcher + '\\colmena.ico,0';
  link.Description = 'Tus agentes de Claude Code trabajando, en vivo';
  link.Save();
}

WScript.Echo(
  remove
    ? 'Colmena ya no esta en el escritorio ni en el menu Inicio.'
    : 'Listo: Colmena esta en el escritorio y en el menu Inicio.'
);

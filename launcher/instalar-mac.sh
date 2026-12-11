#!/bin/bash
# Pone Colmena como aplicacion del Mac, con su icono: ~/Applications/Colmena.app (se abre desde Spotlight,
# Launchpad o el Dock) y el comando `colmena` en ~/.local/bin. Idempotente.
#   npm run instalar:mac               la app y el comando
#   npm run instalar:mac -- --quitar   lo deshace (no toca los datos de Colmena)
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$HOME/Applications/Colmena.app"
COMANDO="$HOME/.local/bin/colmena"
LOGO="$RAIZ/launcher/colmena-256.png"

if [ "${1:-}" = "--quitar" ]; then
  rm -rf "$APP"
  rm -f "$COMANDO"
  echo "- Colmena quitada de Aplicaciones (sus datos no se tocan)."
  exit 0
fi

chmod +x "$RAIZ/launcher/colmena-mac.sh"

# La app es un guion minimo de AppleScript que llama al lanzador: asi macOS la trata como una aplicacion de verdad.
mkdir -p "$HOME/Applications"
rm -rf "$APP"
osacompile -o "$APP" -e "do shell script quoted form of \"$RAIZ/launcher/colmena-mac.sh\" & \" >/dev/null 2>&1 &\""
# Icono en los tamanos que pide un .icns (el original es de 256: los mayores se amplian)
ICONOS="$(mktemp -d)/colmena.iconset"
mkdir -p "$ICONOS"
for t in 16 32 128 256 512; do
  sips -z "$t" "$t" "$LOGO" --out "$ICONOS/icon_${t}x${t}.png" >/dev/null
  sips -z "$((t * 2))" "$((t * 2))" "$LOGO" --out "$ICONOS/icon_${t}x${t}@2x.png" >/dev/null
done
iconutil -c icns "$ICONOS" -o "$APP/Contents/Resources/applet.icns"
rm -rf "$(dirname "$ICONOS")"
# Sin icono propio en el Dock mientras corre: la ventana es la de Chrome y el guion termina enseguida
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist" >/dev/null 2>&1 || /usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Colmena" "$APP/Contents/Info.plist" >/dev/null 2>&1 || true
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
touch "$APP"
echo "- Colmena.app en ~/Applications"

mkdir -p "$(dirname "$COMANDO")"
printf '%s\n' '#!/bin/bash' "exec \"$RAIZ/launcher/colmena-mac.sh\" \"\$@\"" >"$COMANDO"
chmod +x "$COMANDO"
echo "- Comando colmena en ~/.local/bin"

echo
echo "Listo. Abre Colmena desde Spotlight (⌘ Espacio, «Colmena») o arrástrala al Dock desde ~/Applications."

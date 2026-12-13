#!/bin/bash
# Pone Colmena como aplicacion del Mac, con su icono y fija en el Dock: ~/Applications/Colmena.app (tambien se abre
# desde Spotlight) y el comando `colmena` en ~/.local/bin. Se puede repetir (por ejemplo si mueves la carpeta).
#   npm run instalar:mac               la app, el Dock y el comando
#   npm run instalar:mac -- --quitar   lo deshace (no toca los datos de Colmena)
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$HOME/Applications/Colmena.app"
COMANDO="$HOME/.local/bin/colmena"
LOGO="$RAIZ/launcher/colmena-mac.png"

en_dock() { defaults read com.apple.dock persistent-apps 2>/dev/null | grep -q 'Colmena\.app'; }

poner_en_dock() {
  if en_dock; then return 0; fi
  defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://${APP// /%20}/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict><key>tile-type</key><string>file-tile</string></dict>"
  killall Dock 2>/dev/null || true
}

quitar_del_dock() {
  en_dock || return 0
  local copia i
  copia="$(mktemp)"
  defaults export com.apple.dock "$copia"
  i=0
  while /usr/libexec/PlistBuddy -c "Print :persistent-apps:$i" "$copia" >/dev/null 2>&1; do
    if /usr/libexec/PlistBuddy -c "Print :persistent-apps:$i:tile-data:file-data:_CFURLString" "$copia" 2>/dev/null | grep -q 'Colmena\.app'; then
      /usr/libexec/PlistBuddy -c "Delete :persistent-apps:$i" "$copia"
    else
      i=$((i + 1))
    fi
  done
  defaults import com.apple.dock "$copia"
  rm -f "$copia"
  killall Dock 2>/dev/null || true
}

if [ "${1:-}" = "--quitar" ]; then
  quitar_del_dock
  rm -rf "$APP"
  rm -f "$COMANDO"
  echo "- Colmena quitada de Aplicaciones y del Dock (sus datos no se tocan)."
  exit 0
fi

chmod +x "$RAIZ/launcher/colmena-mac.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
NUEVA="$TMP/Colmena.app"
PLIST="$NUEVA/Contents/Info.plist"

# Icono en los tamanos que pide un .icns
mkdir -p "$TMP/colmena.iconset"
for t in 16 32 128 256 512; do
  sips -z "$t" "$t" "$LOGO" --out "$TMP/colmena.iconset/icon_${t}x${t}.png" >/dev/null
  sips -z "$((t * 2))" "$((t * 2))" "$LOGO" --out "$TMP/colmena.iconset/icon_${t}x${t}@2x.png" >/dev/null
done
iconutil -c icns "$TMP/colmena.iconset" -o "$TMP/colmena.icns"

if xcrun --find swiftc >/dev/null 2>&1 && xcrun swiftc -O -swift-version 5 -o "$TMP/ventana" "$RAIZ/launcher/mac/Ventana.swift"; then
  # Ventana propia: su icono se queda en el Dock mientras esta abierta y otro clic la trae al frente
  mkdir -p "$NUEVA/Contents/MacOS" "$NUEVA/Contents/Resources"
  mv "$TMP/ventana" "$NUEVA/Contents/MacOS/colmena"
  plutil -create xml1 "$PLIST"
  poner() { plutil -insert "$1" "-$2" "$3" "$PLIST"; }
  poner CFBundleName string Colmena
  poner CFBundleDisplayName string Colmena
  poner CFBundleExecutable string colmena
  poner CFBundleIconFile string colmena
  poner CFBundlePackageType string APPL
  poner CFBundleShortVersionString string 1.0
  poner CFBundleDevelopmentRegion string es
  poner LSMinimumSystemVersion string 13.0
  poner LSApplicationCategoryType string public.app-category.developer-tools
  poner NSHighResolutionCapable bool YES
  poner NSAppTransportSecurity json '{"NSAllowsLocalNetworking":true}'
  poner ColmenaRaiz string "$RAIZ"
else
  # Sin las herramientas de Apple (xcode-select --install): un guion minimo que abre una ventana de Chrome
  echo "- No pude compilar la ventana propia: Colmena abrirá en una ventana de Chrome."
  osacompile -o "$NUEVA" -e "do shell script quoted form of \"$RAIZ/launcher/colmena-mac.sh\" & \" >/dev/null 2>&1 &\""
  # osacompile trae un catalogo con el icono generico de los guiones, que en macOS 26 tapa al .icns
  rm -f "$NUEVA/Contents/Resources/Assets.car"
  plutil -remove CFBundleIconName "$PLIST" 2>/dev/null || true
  plutil -replace CFBundleIconFile -string colmena "$PLIST"
  plutil -replace CFBundleName -string Colmena "$PLIST"
  plutil -replace LSUIElement -bool YES "$PLIST"
fi
plutil -replace CFBundleIdentifier -string local.colmena "$PLIST"
cp "$TMP/colmena.icns" "$NUEVA/Contents/Resources/colmena.icns"
codesign --force --sign - "$NUEVA" 2>/dev/null || echo "- Aviso: no se pudo firmar la app."

mkdir -p "$HOME/Applications"
rm -rf "$APP"
mv "$NUEVA" "$APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
echo "- Colmena.app en ~/Applications"
poner_en_dock
echo "- Fija en el Dock"

mkdir -p "$(dirname "$COMANDO")"
# El comando abre la misma app; si se borro, el lanzador de siempre
printf '%s\n' '#!/bin/bash' "[ \$# -eq 0 ] && open \"$APP\" 2>/dev/null && exit 0" "exec \"$RAIZ/launcher/colmena-mac.sh\" \"\$@\"" >"$COMANDO"
chmod +x "$COMANDO"
echo "- Comando colmena en ~/.local/bin"

echo
echo "Listo. Abre Colmena desde el Dock o con Spotlight (⌘ Espacio, «Colmena»)."

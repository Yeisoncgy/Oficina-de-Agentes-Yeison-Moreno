#!/usr/bin/env bash
# Instala el acceso de Colmena en Linux: icono, entrada en el menu de aplicaciones y, en GNOME, lo fija al dock.
# Se puede volver a ejecutar sin problema (por ejemplo si mueves la carpeta). Para quitarlo: --quitar
set -eu
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
DESKTOP="$APPS/colmena.desktop"

fijar_dock() { # $1 = poner | quitar
  command -v gsettings >/dev/null 2>&1 || return 0
  gsettings get org.gnome.shell favorite-apps >/dev/null 2>&1 || return 0
  python3 - "$1" <<'PY'
import ast, subprocess, sys
actual = ast.literal_eval(subprocess.check_output(['gsettings', 'get', 'org.gnome.shell', 'favorite-apps'], text=True).strip().removeprefix('@as '))
nuevo = [a for a in actual if a != 'colmena.desktop']
if sys.argv[1] == 'poner':
    nuevo.append('colmena.desktop')
if nuevo != actual:
    subprocess.check_call(['gsettings', 'set', 'org.gnome.shell', 'favorite-apps', str(nuevo)])
PY
}

if [ "${1:-}" = "--quitar" ]; then
  fijar_dock quitar
  rm -f "$DESKTOP" "$ICONS/256x256/apps/colmena.png" "$ICONS/scalable/apps/colmena.svg"
  echo "Colmena ya no esta en el menu ni en el dock."
  exit 0
fi

if [ ! -d "$ROOT/node_modules" ]; then
  echo "Primera vez: instalando lo que Colmena necesita..."
  (cd "$ROOT" && npm ci --no-audit --no-fund)
fi

mkdir -p "$APPS" "$ICONS/256x256/apps" "$ICONS/scalable/apps"
cp "$ROOT/launcher/colmena-256.png" "$ICONS/256x256/apps/colmena.png"
cp "$ROOT/web/public/favicon.svg" "$ICONS/scalable/apps/colmena.svg"
chmod +x "$ROOT/launcher/colmena.sh"

cat > "$DESKTOP" <<DESK
[Desktop Entry]
Type=Application
Version=1.0
Name=Colmena
GenericName=Oficina de agentes
Comment=Tus agentes de Claude Code trabajando, en vivo
Exec="$ROOT/launcher/colmena.sh"
Icon=colmena
Terminal=false
Categories=Development;
Keywords=claude;agentes;tokens;oficina;
StartupNotify=true
StartupWMClass=colmena
DESK
chmod +x "$DESKTOP"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t "$ICONS" >/dev/null 2>&1 || true
fijar_dock poner
echo "Listo: Colmena esta en el menu de aplicaciones y fijada en el dock."

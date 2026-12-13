#!/bin/bash
# Abre Colmena en el Mac sin terminal. Lo usan Colmena.app (launcher/mac/Ventana.swift, que lo llama con
# COLMENA_NAVEGADOR=ninguno y muestra la direccion que imprime) y, si no se pudo compilar esa ventana, Chrome.
# Un solo programa: el servidor sirve tambien la oficina compilada (OFFICE_WEB_DIR), sin el segundo proceso de
# vite. Si ya corre, solo abre la ventana; si no, lo levanta. Abre en la vista ligera (la oficina 3D queda a un clic). El servidor se apaga solo 3 minutos despues de cerrarla.
# Registro: ~/Library/Logs/Colmena.log. Con una terminal a la vista: npm run colmena
#
# Variables (opcionales): OFFICE_PORT (4317), COLMENA_VISTA (ligera | oficina), COLMENA_NAVEGADOR (chrome | predeterminado | ninguno)
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PUERTO="${OFFICE_PORT:-4317}"
URL="http://127.0.0.1:$PUERTO"
NAVEGADOR="${COLMENA_NAVEGADOR:-chrome}"
LOG="$HOME/Library/Logs/Colmena.log"
CANDADO="${TMPDIR:-/tmp}/colmena-arranque.lock"

avisar() {  # avisar "texto": notificacion del sistema (y por la terminal)
  echo "Colmena: $1" >&2
  [ "$NAVEGADOR" = ninguno ] || osascript -e 'on run a' -e 'display notification (item 1 of a) with title "Colmena"' -e 'end run' "$1" >/dev/null 2>&1
  return 0
}

# Una app abierta desde el Dock no carga el perfil de la terminal: node puede no estar en el PATH.
NODE=""
for candidato in "$(command -v node 2>/dev/null)" "$HOME/.local/node24/bin/node" /opt/homebrew/bin/node /usr/local/bin/node \
  $(ls -1d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1); do
  [ -n "$candidato" ] && [ -x "$candidato" ] || continue
  if [ "$("$candidato" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]; then NODE="$candidato"; break; fi
done
if [ -z "$NODE" ]; then
  avisar "No encuentro Node.js 24 o superior."
  exit 1
fi
export PATH="$(dirname "$NODE"):/usr/bin:/bin:/usr/sbin:/sbin"
cd "$RAIZ" || exit 1

sano() { curl -fsS --max-time 2 "$URL/api/health" 2>/dev/null | grep -q '"backfill"'; }
con_oficina() { curl -fsS --max-time 2 "$URL/" 2>/dev/null | grep -qi '<!doctype html'; }

# Candado: dos clics seguidos en el Dock no arrancan dos servidores (mkdir es atomico; uno viejo se descarta).
# La ventana propia necesita la direccion: en vez de salir, espera a que termine el arranque que ya va en marcha.
if [ "$NAVEGADOR" = ninguno ]; then for _ in $(seq 1 480); do [ -d "$CANDADO" ] || break; sleep 0.5; done; fi
if ! mkdir "$CANDADO" 2>/dev/null; then
  if [ -n "$(find "$CANDADO" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then rmdir "$CANDADO" 2>/dev/null; mkdir "$CANDADO" 2>/dev/null || exit 0; else exit 0; fi
fi
trap 'rmdir "$CANDADO" 2>/dev/null' EXIT

if sano; then
  # Ya corre. Si la levanto `npm run colmena`, la oficina vive en el otro puerto (el de vite)
  con_oficina || URL="http://127.0.0.1:5317"
else
  if [ ! -f node_modules/.package-lock.json ]; then
    avisar "Primera vez: instalando lo que necesita. Se abre sola al terminar."
    npm ci --no-audit --no-fund >"$LOG" 2>&1 || { avisar "No se pudieron instalar las dependencias. Detalle en $LOG"; exit 1; }
  fi
  # La oficina se compila la primera vez y cada vez que cambia su codigo
  if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/public web/index.html web/package.json web/vite.config.ts shared -newer web/dist/index.html -type f -print -quit 2>/dev/null)" ]; then
    npm run build -w web >"$LOG" 2>&1 || { avisar "No se pudo compilar la oficina. Detalle en $LOG"; exit 1; }
  fi
  if curl -sS --max-time 2 -o /dev/null "$URL" 2>/dev/null; then
    avisar "El puerto $PUERTO lo usa otra aplicación. Ciérrala o cambia OFFICE_PORT."
    exit 1
  fi
  (
    cd server || exit 1
    OFFICE_PORT="$PUERTO" OFFICE_WEB_DIR="$RAIZ/web/dist" OFFICE_IDLE_EXIT_MS="${OFFICE_IDLE_EXIT_MS:-180000}" \
      nohup "$NODE" --import tsx src/index.ts >>"$LOG" 2>&1 </dev/null &
  )
  for _ in $(seq 1 120); do sano && break; sleep 0.25; done
  sano || { avisar "El servidor no arrancó. Detalle en $LOG"; exit 1; }
fi

[ "${COLMENA_VISTA:-ligera}" = oficina ] || URL="$URL/?lite=1"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ "$NAVEGADOR" = ninguno ]; then
  echo "$URL"  # solo el servidor
elif [ "$NAVEGADOR" = chrome ] && [ -x "$CHROME" ]; then
  "$CHROME" --app="$URL" >/dev/null 2>&1 &
  disown
else
  open "$URL"
fi
exit 0

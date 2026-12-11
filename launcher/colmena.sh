#!/usr/bin/env bash
# Abre Colmena en Linux sin terminal (lo usa el icono del dock; lo instala launcher/instalar-linux.sh).
# Si ya esta abierta solo trae la ventana; si no, levanta servidor y oficina, abre una ventana propia de Firefox (como Orbis) y se apaga
# sola 3 minutos despues de cerrarla. Con una terminal a la vista: npm run colmena
set -u
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
LOG="$ROOT/server/data/lanzador.log"
mkdir -p "$ROOT/server/data"

avisar() {
  if command -v notify-send >/dev/null 2>&1; then
    notify-send --app-name=Colmena --urgency=critical -- "Colmena no pudo abrir" "$1"
  fi
  echo "$1" >&2
}

# El dock no carga el perfil de la terminal: si node viene de nvm no esta en el PATH. Se busca en orden:
# el del PATH, el que nvm tenga por defecto y, si no, la version mas nueva instalada con nvm.
NODE="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE" ]; then
  NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -r "$NVM_DIR/alias/default" ]; then
    for candidato in "$NVM_DIR/versions/node/"v"$(tr -d 'v\n' < "$NVM_DIR/alias/default")"*/bin/node; do
      [ -x "$candidato" ] && NODE="$candidato"
    done
  fi
  if [ -z "$NODE" ]; then
    NODE="$(ls -1d "$NVM_DIR"/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1)"
  fi
fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  avisar "No encuentro Node.js. Instala Node 24 o abre Colmena con: npm run colmena"
  exit 1
fi
if [ ! -d "$ROOT/node_modules" ]; then
  avisar "Falta instalar: abre una terminal en $ROOT y ejecuta npm ci"
  exit 1
fi

cd "$ROOT" || exit 1
export PATH="$(dirname "$NODE"):$PATH"
# El registro se reinicia en cada arranque; el motivo de un fallo sale ademas como aviso del sistema
exec "$NODE" --import tsx launcher/colmena.mts --oculto >"$LOG" 2>&1

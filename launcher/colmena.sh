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

# El dock no carga el perfil de la terminal (nvm no esta en el PATH) y el node del sistema puede ser viejo:
# se toma el primero que sea 24 o superior entre el del PATH, los instalados a mano y los de nvm.
NODE=""
while IFS= read -r candidato; do
  [ -n "$candidato" ] && [ -x "$candidato" ] || continue
  if [ "$("$candidato" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]; then NODE="$candidato"; break; fi
done <<LISTA
$(command -v node 2>/dev/null)
$HOME/.local/node24/bin/node
/usr/local/bin/node
$(ls -1d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node 2>/dev/null | sort -rV)
LISTA
if [ -z "$NODE" ]; then
  avisar "No encuentro Node.js 24 o superior. Instalalo desde https://nodejs.org y vuelve a abrir Colmena."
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

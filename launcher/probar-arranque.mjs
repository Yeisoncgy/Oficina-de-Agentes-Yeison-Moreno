// Comprueba que Colmena abre de verdad en este equipo, con el mismo lanzador que usa el icono de cada sistema:
// arranca, sirve la oficina y la API, y se apaga sola. Usa otro puerto y una base temporal: no toca tus datos ni
// una Colmena que este abierta, y no abre ninguna ventana.  npm run probar:arranque
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.OFFICE_PORT ?? '4397';
const URL_BASE = `http://127.0.0.1:${PORT}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'colmena-prueba-'));

const LAUNCHERS = {
  win32: ['wscript.exe', ['//B', path.join(ROOT, 'launcher', 'Colmena.js')]],
  linux: ['bash', [path.join(ROOT, 'launcher', 'colmena.sh')]],
  darwin: ['bash', [path.join(ROOT, 'launcher', 'colmena-mac.sh')]],
};
// --lanzador: el de Windows y Linux (colmena.mts) tambien se puede probar desde un Mac
const [cmd, args] =
  process.argv.includes('--lanzador') || !LAUNCHERS[process.platform]
    ? [process.execPath, ['--import', 'tsx', path.join(ROOT, 'launcher', 'colmena.mts'), '--oculto']]
    : LAUNCHERS[process.platform];

function check(ok, text) {
  console.log(`${ok ? 'bien ' : 'FALLA'}  ${text}`);
  if (!ok) process.exit(1);
}

async function get(url) {
  try {
    const res = await fetch(`${URL_BASE}${url}`, { signal: AbortSignal.timeout(3000) });
    return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() };
  } catch {
    return null;
  }
}

async function until(test, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

check((await get('/api/health')) === null, `el puerto ${PORT} está libre`);
const child = spawn(cmd, args, {
  cwd: ROOT,
  stdio: 'inherit',
  env: {
    ...process.env,
    OFFICE_PORT: PORT,
    OFFICE_DB_PATH: path.join(temp, 'office.db'),
    OFFICE_IDLE_EXIT_MS: '8000',
    CLAUDE_HOME: path.join(ROOT, 'server', 'test', 'fixtures', 'claude-home'),
    COLMENA_NO_ABRIR: '1',
    COLMENA_NAVEGADOR: 'ninguno',
  },
});
let exitCode;
child.on('exit', (code) => (exitCode = code));

const healthy = () => get('/api/health').then((r) => r?.status === 200 && r.body.includes('"backfill":"listo"'));
check(await until(async () => (exitCode ? true : healthy()), 240), 'el servidor responde y leyó el historial');
check(await healthy(), 'sigue en pie');
const page = await get('/');
check(page?.status === 200 && page.type.includes('text/html'), 'la oficina se sirve desde el mismo programa');
const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.body)?.[1];
const asset = script ? await get(script) : null;
check(asset?.status === 200 && asset.type.includes('javascript'), `carga su código (${script})`);
check(await until(async () => (await get('/api/health')) === null, 60), 'se apaga sola sin ventanas abiertas');
check(await until(() => exitCode !== undefined, 20), 'el lanzador termina');
check(exitCode === 0, 'sin errores');
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
console.log('\nColmena abre bien en este equipo.');

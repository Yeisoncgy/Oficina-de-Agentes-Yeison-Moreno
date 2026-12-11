import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

// La oficina compilada (web/dist) servida por este mismo servidor. Con OFFICE_WEB_DIR no hace falta el segundo
// proceso que la servia (vite preview): un solo programa en memoria y una sola direccion. Lo usa el lanzador del Mac.

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
};

/** ruta del archivo pedido dentro de `root`, o null si la direccion no es valida o se sale de la carpeta */
export function resolveWebFile(root: string, rawUrl: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawUrl.split(/[?#]/, 1)[0] ?? '/');
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  const file = path.resolve(root, `.${path.posix.normalize(`/${pathname}`)}`);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(file)).isFile();
  } catch {
    return false;
  }
}

export function registerWebRoutes(app: FastifyInstance, dir: string): void {
  const root = path.resolve(dir);
  const index = path.join(root, 'index.html');

  app.setNotFoundHandler(async (req, reply) => {
    const url = req.raw.url ?? '/';
    const notFound = () =>
      reply.code(404).send({ message: `Route ${req.method}:${url} not found`, error: 'Not Found', statusCode: 404 });
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
    if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) return notFound();

    const wanted = resolveWebFile(root, url);
    if (wanted === null) return notFound();
    let file = wanted;
    if (!(await isFile(file))) {
      // un archivo que falta es un 404 de verdad; cualquier otra direccion es la oficina
      if (path.extname(file) !== '' || !(await isFile(index))) return notFound();
      file = index;
    }
    const ext = path.extname(file).toLowerCase();
    // los archivos de /assets llevan su huella en el nombre: nunca cambian. El resto se revalida siempre.
    const hashed = file.startsWith(path.join(root, 'assets') + path.sep);
    reply
      .type(TYPES[ext] ?? 'application/octet-stream')
      .header('cache-control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (req.method === 'HEAD') return reply.send();
    return reply.send(fs.createReadStream(file));
  });
}

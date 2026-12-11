import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerWebRoutes, resolveWebFile } from '../src/routes/web';

describe('la oficina servida por el servidor (OFFICE_WEB_DIR)', () => {
  let dir = '';
  const app = Fastify({ logger: false });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colmena-web-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Colmena</title>');
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
    fs.writeFileSync(path.join(dir, 'favicon.svg'), '<svg/>');
    fs.writeFileSync(path.join(path.dirname(dir), 'secreto-colmena.txt'), 'no');
    app.get('/api/health', async () => ({ ok: true }));
    registerWebRoutes(app, dir);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(path.dirname(dir), 'secreto-colmena.txt'), { force: true });
  });

  it('entrega la pagina en la raiz, con parametros y en cualquier direccion sin extension', async () => {
    for (const url of ['/', '/?lite=1', '/una/ruta']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.body).toContain('Colmena');
    }
  });

  it('los archivos con huella se guardan para siempre; el resto se revalida', async () => {
    const js = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('text/javascript');
    expect(js.headers['cache-control']).toContain('immutable');
    const svg = await app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['cache-control']).toBe('no-cache');
  });

  it('un archivo que falta y una ruta de la API que no existe son 404, no la pagina', async () => {
    expect((await app.inject({ method: 'GET', url: '/assets/no-existe.js' })).statusCode).toBe(404);
    const api = await app.inject({ method: 'GET', url: '/api/no-existe' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toMatchObject({ statusCode: 404 });
    expect((await app.inject({ method: 'POST', url: '/' })).statusCode).toBe(404);
  });

  it('la API sigue respondiendo', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
  });

  it('no deja salir de la carpeta', async () => {
    for (const url of ['/../secreto-colmena.txt', '/%2e%2e/secreto-colmena.txt', '/assets/../../secreto-colmena.txt', '/..%2fsecreto-colmena.txt']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.body, url).not.toBe('no');
    }
    expect(resolveWebFile(dir, '/../../etc/passwd')).toBe(path.join(dir, 'etc', 'passwd'));
    expect(resolveWebFile(dir, '/%00')).toBeNull();
    expect(resolveWebFile(dir, '/%E0%A4%A')).toBeNull();
  });
});

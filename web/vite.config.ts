/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER = `http://127.0.0.1:${process.env.OFFICE_PORT ?? 4317}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5317,
    strictPort: true,
    proxy: {
      '/api': { target: SERVER, changeOrigin: false },
    },
  },
  // la oficina compilada (vite preview, `npm start`): mismo puerto y mismo paso a la API
  preview: {
    host: '127.0.0.1',
    port: 5317,
    strictPort: true,
    proxy: {
      '/api': { target: SERVER, changeOrigin: false },
    },
  },
  test: {
    environment: 'jsdom',
  },
});

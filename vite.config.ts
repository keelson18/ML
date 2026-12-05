import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeViteEnvironment } from './scripts/vite-env-safety';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  assertSafeViteEnvironment(env);
  const autonomyTarget = [env.AUTONOMY_PROXY_TARGET, env.VITE_BACKEND_URL]
    .map((target) => target?.trim())
    .find((target) => Boolean(target)) ?? `http://127.0.0.1:${env.AUTONOMY_PORT ?? '8787'}`;

  return {
    plugins: [react()],
    resolve: { alias: { '@': path.resolve(projectRoot, 'src') } },
    server: {
      host: '0.0.0.0',
      proxy: {
        '/api/v1': { target: autonomyTarget, changeOrigin: true, ws: true },
        '/health': { target: autonomyTarget, changeOrigin: true },
      },
    },
    preview: {
      host: '0.0.0.0',
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
    test: {
      maxWorkers: 4,
      fileParallelism: false,
      env: {
        VITE_SUPABASE_URL: env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321',
        VITE_SUPABASE_ANON_KEY: env.VITE_SUPABASE_ANON_KEY || 'test-anon-key',
      },
    },
  };
});

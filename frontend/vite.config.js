import path from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const APP_MODES = ['web', 'server']
const port = Number(process.env.FRONTEND_PORT) || 5173
const backendPort = Number(process.env.BACKEND_PORT) || 3000

export default defineConfig(({ mode }) => {
  // `--mode` wins; otherwise APP_MODE comes from the environment or .env files.
  const env = loadEnv(mode, import.meta.dirname, 'APP_')
  let requested = env.APP_MODE || 'web'
  if (APP_MODES.includes(mode)) {
    requested = mode
  }
  if (!APP_MODES.includes(requested)) {
    console.warn(`[simple-srs] Unknown APP_MODE '${requested}'. Falling back to web mode.`)
  }
  const isServer = requested === 'server'

  return {
    base: process.env.VITE_BASE_PATH || '/',
    plugins: [react()],
    resolve: {
      alias: {
        '@shared': path.resolve(import.meta.dirname, '..', 'shared'),
        '@storage-adapter': path.resolve(
          import.meta.dirname,
          'src/store',
          isServer ? 'http.ts' : 'local.ts'
        ),
      },
    },
    publicDir: isServer ? false : 'public-web',
    server: {
      port,
      proxy: isServer
        ? {
            '/api': `http://localhost:${backendPort}`,
            '/static': `http://localhost:${backendPort}`,
          }
        : undefined,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  }
})

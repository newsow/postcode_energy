import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'POSTCODE_API_PROXY_TARGET')
  const api = {
    target: env.POSTCODE_API_PROXY_TARGET || 'http://127.0.0.1:8000',
    changeOrigin: true,
    secure: true,
  }
  const proxy = { '/api': api, '/healthz': api }

  return {
    plugins: [react()],
    server: { proxy: mode === 'test' ? undefined : proxy },
    preview: { proxy },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            geography: ['src/data/region-boundaries.json'],
          },
        },
      },
    },
  }
})

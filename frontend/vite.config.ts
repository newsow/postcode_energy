import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          geography: ['src/data/geography.json'],
          demoData: ['src/data/monitoring.json'],
        },
      },
    },
  },
})

import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testIgnore: 'pilot-live.spec.ts',
  use: {
    baseURL: 'http://127.0.0.1:5193',
    viewport: { width: 1366, height: 768 },
    launchOptions: { executablePath: process.env.POSTCODE_CHROMIUM_PATH },
  },
  webServer: {
    env: { VITE_API_URL: '' },
    command: 'npm run dev -- --mode test --host 127.0.0.1 --port 5193 --strictPort',
    url: 'http://127.0.0.1:5193',
  },
})

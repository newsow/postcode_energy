import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: 'pilot-live.spec.ts',
  workers: 1,
  use: {
    baseURL: process.env.POSTCODE_PILOT_WEB_URL || 'http://127.0.0.1:5173',
    actionTimeout: 8000,
    viewport: { width: 1366, height: 768 },
    launchOptions: { executablePath: process.env.POSTCODE_CHROMIUM_PATH },
  },
})

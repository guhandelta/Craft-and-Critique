import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  use: { baseURL: "http://127.0.0.1:5187", ...devices["Desktop Chrome"], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } },
  webServer: [
    {
      command: "npm run dev -- --port 5187 --strictPort",
      url: "http://127.0.0.1:5187/",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npm run build && npm run preview -- --port 4187 --strictPort",
      url: "http://127.0.0.1:4187/",
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});

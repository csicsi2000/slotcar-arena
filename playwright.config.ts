import { defineConfig } from '@playwright/test';

/**
 * End-to-end browser smoke tests (`npm run test:e2e`).
 *
 * Files are named `*.e2e.ts` so Vitest's default `*.test.ts` / `*.spec.ts`
 * include pattern never picks them up. Uses the locally installed Google
 * Chrome (`channel: 'chrome'`) — no Playwright browser download needed.
 */
const PORT = 5199;

/**
 * Headless Chrome uses the real GPU (ANGLE/D3D11) by default, which runs the
 * game at ~60 fps. On a machine without a GPU set E2E_SWIFTSHADER=1 to force
 * software WebGL — it works but renders at only a few fps, so the simulation
 * (dt is capped per frame) runs far slower than real time.
 */
// Node global (declared here so the file typechecks without @types/node).
declare const process: { env: Record<string, string | undefined> };

const SOFTWARE_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [
        '--autoplay-policy=no-user-gesture-required',
        ...(process.env.E2E_SWIFTSHADER ? SOFTWARE_GL : []),
      ],
    },
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});

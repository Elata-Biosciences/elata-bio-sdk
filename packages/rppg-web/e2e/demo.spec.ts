import { test, expect } from '@playwright/test';
import { spawn, execFileSync, ChildProcess } from 'child_process';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// `npx http-server` downloads the package on a cold runner, so a fixed sleep
// is not enough: poll until the server answers.
async function waitForServer(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
}

function startServer(): ChildProcess {
  const cmd = 'npx';
  const args = ['http-server', 'demo', '-p', '8080', '--silent'];
  const proc = spawn(cmd, args, { stdio: 'inherit', shell: true });
  return proc;
}

test.beforeAll(async () => {
  const root = path.join(__dirname, '..', '..', '..');
  execFileSync(
    'npm',
    ['--prefix', 'packages/rppg-web', 'run', 'build:demo'],
    { stdio: 'inherit', cwd: root, shell: true }
  );
});

let server: ChildProcess | null = null;

test.beforeEach(async () => {
  server = startServer();
  await waitForServer('http://localhost:8080/');
});

test.afterEach(async () => {
  if (server) {
    server.kill();
    server = null;
  }
});

test('demo loads and exposes wasm backend when package exists', async ({ page }) => {
  await page.goto('http://localhost:8080/e2e.html');

  // wait for the demo to set the global
  await page.waitForFunction(() => (window as any).__rppg_demo !== undefined, null, { timeout: 10000 });
  const backendAvailable = await page.evaluate(() => (window as any).__rppg_demo.backendAvailable);
  expect(backendAvailable).toBe(true);
});

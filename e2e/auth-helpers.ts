import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type APIResponse, type Browser, type BrowserContext, type Page, type PlaywrightWorkerArgs, expect, test } from '@playwright/test';
import { API_URL } from './paths';

type Playwright = PlaywrightWorkerArgs['playwright'];
import { generateSync } from 'otplib';

export const API = API_URL;
/** The one password every demo person has in the test database (set when the database is rebuilt). */
export const PASSWORD = 'Demo-Passw0rd-2026';

const AUTH_DIR = join(__dirname, '.auth');
const SECRETS_FILE = join(AUTH_DIR, 'secrets.json');

interface TotpRecord {
  secret: string;
  /** The last 30-second step used, so the same code is never used twice. */
  lastStep: number;
}

function readSecrets(): Record<string, TotpRecord> {
  return existsSync(SECRETS_FILE) ? JSON.parse(readFileSync(SECRETS_FILE, 'utf8')) : {};
}
function writeSecrets(all: Record<string, TotpRecord>) {
  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(SECRETS_FILE, JSON.stringify(all));
}

/**
 * The next usable authenticator code for a person, as a real person with an authenticator app would get it.
 * The server accepts a code from the current 30-second step or the next one (one step of clock drift), and only a
 * step newer than the last one that person used (replay protection). So at most two fresh codes exist per window:
 * when both were just used, this WAITS for the next window instead of failing. A code is never used twice.
 */
export async function nextCode(empId: string): Promise<string> {
  for (;;) {
    const all = readSecrets();
    const rec = all[empId];
    if (!rec) throw new Error(`No authenticator secret stored for ${empId}`);
    const current = Math.floor(Date.now() / 30_000);
    const step = Math.max(current, rec.lastStep + 1);
    if (step <= current + 1) {
      rec.lastStep = step;
      all[empId] = rec;
      writeSecrets(all);
      return generateSync({ secret: rec.secret, epoch: step * 30 + 1 });
    }
    // Wait until the clock reaches the window just before `step`, when that step becomes acceptable.
    const waitMs = (step - 1) * 30_000 - Date.now() + 250;
    await new Promise((resolve) => setTimeout(resolve, Math.max(waitMs, 250)));
  }
}

export function rememberSecret(empId: string, secret: string) {
  const all = readSecrets();
  all[empId] = { secret: secret.replace(/\s/g, ''), lastStep: 0 };
  writeSecrets(all);
}

export const hasSecret = (empId: string) => !!readSecrets()[empId];

/** Logs in through the real login screen, finishing the authenticator step when the server asks for it. */
export async function loginViaUi(page: Page, empId: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.locator('#empId').fill(empId.replace('ACV-', ''));
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /^Sign in/ }).click();
  await page.waitForURL(/\/($|login\/(setup|verify)|first-login)/, { timeout: 30_000 });

  if (page.url().includes('/login/setup')) {
    const keyBox = page.locator('p.font-mono').first();
    await expect(keyBox).toHaveText(/^[A-Z2-7]{4}( [A-Z2-7]{4}){3,}$/); // wait until the key has loaded
    const key = await keyBox.innerText();
    rememberSecret(empId, key);
    const code = await nextCode(empId);
    await page.locator('input[aria-label="Digit 1"]').click();
    await page.keyboard.type(code);
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  } else if (page.url().includes('/login/verify')) {
    const code = await nextCode(empId);
    await page.locator('input[aria-label="Digit 1"]').click();
    await page.keyboard.type(code);
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  }
}

/** Whether the server still accepts a saved login. A session ends after 30 idle minutes (10 after a finance screen). */
async function savedLoginWorks(browser: Browser, stateFile: string): Promise<boolean> {
  const probe = await browser.newContext({ storageState: stateFile });
  try {
    return (await probe.request.get(`${API}/auth/me`)).status() === 200;
  } finally {
    await probe.close();
  }
}

/** A browser window already logged in as this person (logs in once through the screen, then reuses the session). */
export async function openAs(browser: Browser, empId: string, path: string): Promise<{ page: Page; context: BrowserContext }> {
  const stateFile = join(AUTH_DIR, `${empId}.state.json`);
  // A long run can leave a saved session idle for too long: then the person signs in again, as a real person would.
  if (!existsSync(stateFile) || !(await savedLoginWorks(browser, stateFile))) {
    const loginContext = await browser.newContext();
    await loginViaUi(await loginContext.newPage(), empId);
    mkdirSync(AUTH_DIR, { recursive: true });
    await loginContext.storageState({ path: stateFile });
    await loginContext.close();
  }
  const context = await browser.newContext({ storageState: stateFile });
  const page = await context.newPage();
  await page.goto(path);
  return { page, context };
}

export interface ApiClient {
  get: (path: string) => Promise<APIResponse>;
  post: (path: string, data?: unknown) => Promise<APIResponse>;
  patch: (path: string, data?: unknown) => Promise<APIResponse>;
  put: (path: string, data?: unknown) => Promise<APIResponse>;
  delete: (path: string, data?: unknown) => Promise<APIResponse>;
}

const clients = new Map<string, ApiClient>();

/**
 * Calls the real API directly as a person (own session, own CSRF token), the way any script or tool could.
 * The session is reused within ONE spec file only. All spec files run in the same worker process, so a run-wide cache
 * would carry session state (for example a recent "confirm again") from one spec into another.
 */
export async function apiAs(playwright: Playwright, empId: string): Promise<ApiClient> {
  const cacheKey = `${test.info().file}::${empId}`;
  const cached = clients.get(cacheKey);
  if (cached) return cached;
  const ctx = await playwright.request.newContext({ baseURL: API + '/' });
  const login = await ctx.post('auth/login', { data: { empId, password: PASSWORD } });
  expect(login.status()).toBe(200);
  const body = await login.json();
  let csrf: string = body.csrfToken;
  let status: string = body.status;
  const h = () => ({ 'X-CSRF-Token': csrf });
  if (status === '2fa_setup_required') {
    const setup = await (await ctx.post('auth/2fa/setup', { headers: h(), data: {} })).json();
    rememberSecret(empId, setup.secret);
    status = '2fa_required';
  }
  if (status === '2fa_required') {
    const res = await ctx.post('auth/2fa/verify', { headers: h(), data: { code: await nextCode(empId) } });
    expect(res.status()).toBe(200);
  }
  const rel = (p: string) => p.replace(/^\//, '');
  const client: ApiClient = {
    get: (p) => ctx.get(rel(p)),
    post: (p, data) => ctx.post(rel(p), { headers: h(), data: data ?? {} }),
    patch: (p, data) => ctx.patch(rel(p), { headers: h(), data: data ?? {} }),
    put: (p, data) => ctx.put(rel(p), { headers: h(), data: data ?? {} }),
    delete: (p, data) => ctx.delete(rel(p), { headers: h(), data: data ?? {} }),
  };
  clients.set(cacheKey, client);
  return client;
}

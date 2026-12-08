#!/usr/bin/env node
/**
 * Standalone site checker for two checks only (it replaces two checks of an external checker that is not in this repo):
 *
 *  1. Protected page /settings is not open to an anonymous visitor.
 *     The request does NOT follow redirects, so the website's own answer is judged (following them would judge the
 *     /login page instead). PASS: 401 or 403, or a 302/303/307/308 whose Location resolves to the path /login.
 *
 *  2. Home response time.
 *     One warm-up request (not counted), then five measured requests. Each time is from sending the request to the
 *     last byte of the body, following redirects like a browser does. PASS: the MEDIAN is below 5000 ms. Every
 *     measurement is printed, and any single request over the limit is flagged, so a slow request is never hidden.
 *
 * No dependencies (Node 18+ built-in fetch). Sends only anonymous GET requests: no cookies, no sign-in, no data.
 *
 * Run:  node scripts/site-check.mjs                       (checks https://flow.acevatech.com)
 *       node scripts/site-check.mjs https://other.host    (checks another address)
 * Exit code: 0 when both checks pass, 1 otherwise.
 */

const BASE = (process.argv[2] ?? 'https://flow.acevatech.com').replace(/\/+$/, '');
const PROTECTED_PATH = '/settings';
const LOGIN_PATH = '/login';
const HOME_PATH = '/';
const MEASURED_RUNS = 5;
const THRESHOLD_MS = 5000;
const TIMEOUT_MS = 30_000;

const REDIRECT_CODES = [302, 303, 307, 308];
const REFUSED_CODES = [401, 403];

async function checkProtectedPage() {
  const url = `${BASE}${PROTECTED_PATH}`;
  console.log(`\n[1] Protected page not open to anonymous: ${PROTECTED_PATH}`);
  console.log(`    GET ${url}  (redirects not followed, no cookies)`);
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.arrayBuffer(); // drain the body
    const location = res.headers.get('location');
    console.log(`    Status: ${res.status}`);
    console.log(`    Location: ${location ?? '(none)'}`);

    if (REFUSED_CODES.includes(res.status)) {
      console.log(`    Result: PASS (the visitor is refused with ${res.status})`);
      return true;
    }
    if (REDIRECT_CODES.includes(res.status)) {
      if (!location) {
        console.log('    Result: FAIL (a redirect without a Location header)');
        return false;
      }
      const target = new URL(location, url);
      const sameSite = target.origin === new URL(BASE).origin;
      if (target.pathname === LOGIN_PATH && sameSite) {
        console.log(`    Result: PASS (redirected to ${target.origin}${target.pathname})`);
        return true;
      }
      console.log(`    Result: FAIL (redirected to ${target.href}, not to ${new URL(BASE).origin}${LOGIN_PATH})`);
      return false;
    }
    console.log(`    Result: FAIL (status ${res.status}: expected 401, 403 or a redirect to ${LOGIN_PATH})`);
    return false;
  } catch (error) {
    console.log(`    Result: FAIL (request failed: ${error.message})`);
    return false;
  }
}

async function timedGet(url) {
  const started = performance.now();
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  await res.arrayBuffer(); // time until the last byte
  return { ms: Math.round(performance.now() - started), status: res.status, finalUrl: res.url };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

async function checkHomeResponseTime() {
  const url = `${BASE}${HOME_PATH}`;
  console.log(`\n[2] Home response time (median of ${MEASURED_RUNS} after 1 warm-up, threshold ${THRESHOLD_MS} ms)`);
  console.log(`    GET ${url}  (redirects followed, like a browser)`);
  try {
    const warm = await timedGet(url);
    console.log(`    Warm-up (not counted): ${warm.ms} ms  status ${warm.status}  final ${warm.finalUrl}`);

    const times = [];
    for (let i = 1; i <= MEASURED_RUNS; i++) {
      const run = await timedGet(url);
      times.push(run.ms);
      const flag = run.ms >= THRESHOLD_MS ? '  <-- over the threshold' : '';
      console.log(`    Run ${i}: ${run.ms} ms  status ${run.status}  final ${run.finalUrl}${flag}`);
      if (run.status >= 400) {
        console.log(`    Result: FAIL (run ${i} answered ${run.status})`);
        return false;
      }
    }
    const med = median(times);
    const slow = times.filter((t) => t >= THRESHOLD_MS).length;
    console.log(`    Measurements: ${times.join(', ')} ms`);
    console.log(`    Median: ${med} ms   (min ${Math.min(...times)}, max ${Math.max(...times)}; ${slow} of ${MEASURED_RUNS} over ${THRESHOLD_MS} ms)`);
    const pass = med < THRESHOLD_MS;
    console.log(`    Result: ${pass ? 'PASS' : 'FAIL'} (median ${med} ms ${pass ? '<' : '>='} ${THRESHOLD_MS} ms)`);
    return pass;
  } catch (error) {
    console.log(`    Result: FAIL (request failed: ${error.message})`);
    return false;
  }
}

console.log(`Site check: ${BASE}   (${new Date().toISOString()})`);
const protectedOk = await checkProtectedPage();
const homeOk = await checkHomeResponseTime();

console.log('\nVerdict');
console.log(`  Protected page not open to anonymous: ${PROTECTED_PATH}  ${protectedOk ? 'PASS' : 'FAIL'}`);
console.log(`  Home response time (median < ${THRESHOLD_MS} ms)           ${homeOk ? 'PASS' : 'FAIL'}`);
console.log(`  Overall: ${protectedOk && homeOk ? 'PASS' : 'FAIL'}`);
process.exitCode = protectedOk && homeOk ? 0 : 1;

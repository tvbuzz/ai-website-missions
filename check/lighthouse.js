// Lighthouse is not a dependency of this repository. If it is installed where
// Node can find it (npm install --no-save lighthouse) the check runs it with the
// same Chromium, as a second opinion on the home page.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

export async function runLighthouse(url, chromePath) {
  const require = createRequire(import.meta.url);
  let cli;
  try { cli = require.resolve('lighthouse/cli/index.js'); } catch { return 'Lighthouse is not installed here, so it was not run. To add it for one run: npm install --no-save lighthouse'; }
  // Not spawnSync: the site is served by this same process, which must keep answering.
  const run = await new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, url, '--quiet', '--output=json', '--only-categories=performance,accessibility,best-practices,seo', '--chrome-flags=--headless=new --no-sandbox'], {
      // The European time zone keeps the consent gate shut, as in the rest of the check.
      env: { ...process.env, CHROME_PATH: chromePath, TZ: 'Europe/London' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 180000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, out, err: String(e) }); });
  });
  let r;
  try { r = JSON.parse(run.out); } catch { return `Lighthouse did not run with the installed Chromium: ${run.err.trim().split('\n').slice(-2).join(' ') || `it ended with code ${run.code}`}`; }
  if (r.runtimeError) return `Lighthouse started with the installed Chromium but could not load the page: ${r.runtimeError.message}`;
  const cats = Object.values(r.categories).map((c) => `${c.title} ${Math.round(c.score * 100)}`).join(', ');
  const failed = Object.values(r.audits).filter((a) => a.score !== null && a.score < 0.9 && ['binary', 'numeric', 'metricSavings'].includes(a.scoreDisplayMode)).map((a) => a.title);
  return `Home page, Lighthouse ${r.lighthouseVersion} with the installed Chromium, phone emulation with its default throttling: ${cats}.${failed.length ? ` Audits below 90: ${failed.join('; ')}.` : ' No audit scored below 90.'}`;
}

// The assistant test, run: serve or reach the site, ask a real assistant the questions with
// access to that one site only, have a second reader grade the answers, and write it all down.
//
// The assistant is Claude Code, run once per session, non-interactively, in a clean folder and
// a configuration of its own: no settings, plugins, memory or project files of this machine;
// its one tool the web fetch, allowed for the site's host names alone (any other address is
// refused by its own permission rules); and the gate (gate.js) as its only route to the web.
// Its model service is reached directly, as it would be without the test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { buildSite } from '../../core/index.js';
import { startServer } from '../server.js';
import { makeCertificates, startHttpsFront, startGate, trustBundle, modelHosts } from './gate.js';
import { stripSite } from './strip.js';
import { askPrompt, answerSchema, SYSTEM_PROMPT, readTranscript, judgePrompt, judgeSchema, gradeRun, summarize, reportMarkdown, middleGrades } from './grade.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `assistant-test-${name}-`));

// ---------------------------------------------------------------------------------------------
// The site: served here (a site folder, a build, or a folder of static files, stripped or not)
// or reached live.

export async function prepareSite({ target, set, strip = false, quiet = true }) {
  const hosts = set.hosts;
  if (/^https:\/\//i.test(target)) {
    if (strip) throw new Error('A live site cannot be stripped: strip a build served here.');
    const host = new URL(target).hostname.toLowerCase();
    if (!hosts.includes(host)) throw new Error(`${target} is not on the question file's hosts (${hosts.join(', ')}).`);
    return { kind: 'live', localHosts: [], outHosts: hosts, frontPort: null, servedFrom: target, close: async () => {} };
  }
  const dir = path.resolve(target);
  let built;
  if (fs.existsSync(path.join(dir, 'brief.json'))) {
    built = tmp('build');
    await buildSite({ siteDir: dir, outDir: built, quiet });
  } else if (fs.existsSync(path.join(dir, 'public', 'index.html'))) built = dir;
  else if (fs.existsSync(path.join(dir, 'index.html'))) {
    built = tmp('static');
    fs.cpSync(dir, path.join(built, 'public'), { recursive: true });
  } else throw new Error(`${target}: not a site folder, a build or a folder of static files.`);
  let served = built;
  let stripped = null;
  if (strip) {
    served = tmp('stripped');
    stripped = stripSite(built, served, { hosts });
  }
  const site = await startServer({ dir: served });
  const certs = makeCertificates(path.join(tmp('certs')), hosts);
  const front = await startHttpsFront({ target: site.url, key: certs.key, cert: certs.cert });
  return {
    kind: 'local', localHosts: hosts, outHosts: [], frontPort: front.port, ca: certs.ca, front, stripped, servedFrom: served,
    close: async () => { await front.close(); await site.close(); },
  };
}

// ---------------------------------------------------------------------------------------------
// The text of a page as the site serves it, for the second reader: title, description, the
// main text, and the structured data, which a reader of the HTML could also take.

export function pageText(body, type = '') {
  if (!/html/i.test(type) && !/^\s*<!doctype html|^\s*<html/i.test(body)) return body;
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body) || [])[1] || '';
  const desc = (/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i.exec(body) || [])[1] || '';
  const data = [...body.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
  let main = (/<main\b[\s\S]*?<\/main>/i.exec(body) || /<body\b[\s\S]*<\/body>/i.exec(body) || [body])[0];
  main = main.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<a\b[^>]*href=["'](mailto:[^"']+|tel:[^"']+)["'][^>]*>/gi, ' [$1] ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(x?[0-9a-f]+);/gi, (m, n) => String.fromCodePoint(n[0] === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/\s+/g, ' ').trim();
  return [`Title: ${title.trim()}`, desc && `Description: ${desc}`, `Text: ${main}`, data.length ? `Structured data (JSON-LD): ${data.join(' ')}` : ''].filter(Boolean).join('\n');
}

// Fetch one page through the gate, as the assistant would reach it.
function fetchThroughGate(url, { gate, trust }) {
  return new Promise((resolve) => {
    execFile('curl', ['-sS', '-L', '--max-time', '30', '--max-filesize', '5000000', '--proxy', gate.url, ...(trust ? ['--cacert', trust] : []), '-w', '\n%{http_code} %{content_type}', url], { maxBuffer: 20 * 1024 * 1024, env: { PATH: process.env.PATH } }, (err, stdout, stderr) => {
      if (err && !stdout) { resolve({ status: 0, type: '', body: '', error: String(stderr || err.message).trim() }); return; }
      const i = stdout.lastIndexOf('\n');
      const [status, type = ''] = stdout.slice(i + 1).split(' ');
      resolve({ status: Number(status), type, body: stdout.slice(0, i) });
    });
  });
}

// On a stripped copy a page has moved: the reader is given it at its new address, as served.
export async function sourcePages(set, ctx, moved = {}) {
  const pages = {};
  const paths = [...new Set(set.questions.flatMap((q) => q.sources))];
  for (const p of paths) {
    const u = new URL(p, set.site);
    const r = await fetchThroughGate(new URL((moved[u.pathname] || u.pathname) + u.search, set.site).href, ctx);
    pages[p] = r.status === 200 ? pageText(r.body, r.type) : `(this page did not answer in this run: ${r.status || r.error})`;
  }
  return pages;
}

// ---------------------------------------------------------------------------------------------
// One assistant session, or one call of the second reader.

function childEnv({ gate, trust, home }) {
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    CLAUDE_CONFIG_DIR: path.join(home, '.config-claude'),
    HTTPS_PROXY: gate.url, https_proxy: gate.url, HTTP_PROXY: gate.url, http_proxy: gate.url,
    NO_PROXY: modelHosts().join(','), no_proxy: modelHosts().join(','),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
  };
  if (trust) {
    env.NODE_EXTRA_CA_CERTS = trust;
    // Only where this machine names a bundle of its own: then it is in the trust bundle too.
    if (process.env.SSL_CERT_FILE) env.SSL_CERT_FILE = trust;
  }
  for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'LANG']) if (process.env[k]) env[k] = process.env[k];
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  return env;
}

function runClaude(args, { env, cwd, timeoutMs, transcript }) {
  return new Promise((resolve) => {
    const child = spawn(process.env.ASSISTANT_TEST_CLAUDE || 'claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = fs.createWriteStream(transcript);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; out.write(d); });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', (e) => { stderr += String(e.message); });
    child.on('close', (code, signal) => { clearTimeout(timer); out.end(); resolve({ code, signal, stdout, stderr }); });
  });
}

export async function askAssistant(set, { gate, trust, runDir, budget, model, timeoutMs }) {
  const home = path.join(runDir, 'home');
  const work = path.join(runDir, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const allow = set.hosts.map((h) => `WebFetch(domain:${h})`);
  const args = ['-p', askPrompt(set),
    '--system-prompt', SYSTEM_PROMPT,
    '--tools', 'WebFetch', '--allowedTools', ...allow, '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--output-format', 'stream-json', '--verbose',
    '--json-schema', JSON.stringify(answerSchema(set)),
    ...(budget ? ['--max-budget-usd', String(budget)] : []),
    ...(model ? ['--model', model] : [])];
  const startedAt = new Date().toISOString();
  const r = await runClaude(args, { env: childEnv({ gate, trust, home }), cwd: work, timeoutMs, transcript: path.join(runDir, 'transcript.jsonl') });
  fs.rmSync(home, { recursive: true, force: true });
  const read = readTranscript(r.stdout);
  if (r.signal) read.error = `stopped after ${Math.round(timeoutMs / 60000)} minutes`;
  else if (!read.answers && !read.error) read.error = 'no structured answers';
  if (r.stderr.trim()) fs.writeFileSync(path.join(runDir, 'stderr.txt'), r.stderr);
  return { ...read, startedAt, endedAt: new Date().toISOString() };
}

export async function judgeRun(set, run, pages, { gate, trust, runDir, model, timeoutMs, tag = '' }) {
  const home = path.join(runDir, `judge-home${tag}`);
  const work = path.join(runDir, `judge-work${tag}`);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const prompt = judgePrompt(set, run, pages);
  fs.writeFileSync(path.join(runDir, 'judge-prompt.md'), prompt);
  const args = ['-p', '--system-prompt', 'You are a careful, strict grader. You judge only from the materials given.',
    '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--output-format', 'stream-json', '--verbose', '--json-schema', JSON.stringify(judgeSchema(set)),
    ...(model ? ['--model', model] : [])];
  // The prompt is long: it goes in on standard input, not as an argument.
  const r = await new Promise((resolve) => {
    const child = spawn(process.env.ASSISTANT_TEST_CLAUDE || 'claude', args, { cwd: work, env: childEnv({ gate, trust, home }), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', (e) => { stderr += String(e.message); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    child.stdin.end(prompt);
  });
  fs.writeFileSync(path.join(runDir, `judge-transcript${tag}.jsonl`), r.stdout);
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  const events = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const result = events.reverse().find((e) => e.type === 'result');
  const grades = result?.structured_output?.grades;
  return { grades: Array.isArray(grades) ? grades : null, cost: result?.total_cost_usd ?? null, error: Array.isArray(grades) ? null : String(result?.result || r.stderr || 'no grades').slice(0, 500) };
}

// Several readers grade the same run, one after another, each on its own; each question takes
// the middle of their grades (made up < wrong < partly < right). One reader alone grades the
// same answer differently from time to time; the middle of three is steadier.
export async function readRun(set, run, pages, { readers = 3, ...opts }) {
  const all = [];
  for (let i = 1; i <= readers; i += 1) all.push(await judgeRun(set, run, pages, { ...opts, tag: readers > 1 ? `-${i}` : '' }));
  const ok = all.filter((j) => j.grades);
  const cost = all.reduce((sum, j) => sum + (j.cost || 0), 0);
  if (!ok.length) return { grades: null, cost, error: all.map((j) => j.error).join(' | '), readers: all };
  return { grades: middleGrades(set, ok.map((j) => j.grades)), cost, error: null, readers: all.map((j) => ({ grades: j.grades, cost: j.cost, error: j.error })) };
}

// ---------------------------------------------------------------------------------------------
// The whole test for one site.

export async function runTest({ set, target, label, runs = 3, outDir, strip = false, budget = 3, model = null, judgeModel = null, judge = true, readers = 3, timeoutMs = 20 * 60 * 1000, log = () => {} }) {
  fs.mkdirSync(outDir, { recursive: true });
  const work = tmp('run');
  const site = await prepareSite({ target, set, strip });
  const gate = await startGate({ localHosts: site.localHosts, localPort: site.frontPort, outHosts: site.outHosts });
  const trust = trustBundle(work, { runCa: site.ca || null });
  const results = [];
  try {
    log(`${label}: ${site.kind === 'live' ? `live at ${site.servedFrom}` : `served here as ${set.site}${strip ? ' (stripped copy)' : ''}`}`);
    const pages = await sourcePages(set, { gate, trust }, site.stripped?.paths || {});
    fs.writeFileSync(path.join(outDir, 'reference-pages.json'), JSON.stringify(pages, null, 1));
    for (let i = 1; i <= runs; i += 1) {
      const runDir = path.join(outDir, `run-${i}`);
      fs.mkdirSync(runDir, { recursive: true });
      const gateFrom = gate.log.length;
      const frontFrom = site.front ? site.front.log.length : 0;
      log(`${label}: run ${i} of ${runs}, asking the assistant`);
      const run = await askAssistant(set, { gate, trust, runDir, budget, model, timeoutMs });
      run.gate = gate.log.slice(gateFrom);
      run.served = site.front ? site.front.log.slice(frontFrom) : null;
      let judged = { grades: null, cost: null, error: 'not asked' };
      if (judge && run.answers) {
        log(`${label}: run ${i}, the second reader grades`);
        judged = await readRun(set, run, pages, { readers, gate, trust, runDir, model: judgeModel, timeoutMs });
      }
      const graded = gradeRun(set, run, judged.grades);
      fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify({ run: { ...run, fetches: run.fetches.map((f) => ({ ...f, result: f.result.slice(0, 20000) })) }, judged, graded }, null, 1));
      log(`${label}: run ${i}: ${graded.score} of ${graded.of}${run.error ? ` (${run.error})` : ''}${judged.error && judge ? ` (reader: ${judged.error})` : ''}`);
      results.push({ run, judged, graded });
    }
  } finally {
    await gate.close();
    await site.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
  return writeSummary(set, results, { label, outDir, stripped: site.stripped ? { pages: site.stripped.pages, files: site.stripped.files, words: site.stripped.words } : null, kind: site.kind });
}

function writeSummary(set, results, { label, outDir, stripped, kind, regraded = null }) {
  const summary = summarize(set, results.map((r) => r.graded), { label });
  summary.stripped = stripped;
  summary.kind = kind;
  if (regraded) summary.regraded = regraded;
  summary.runsDetail = results.map((r, i) => ({
    run: i + 1,
    error: r.run.error,
    fetches: r.run.fetches.length,
    pagesRead: [...new Set(r.run.fetches.map((f) => f.url))],
    refusedByPermission: r.run.denials,
    hostsAsked: [...new Set(r.run.gate.map((g) => `${g.host} ${g.decision}`))],
    cost: r.run.cost,
    judgeCost: r.judged.cost,
    minutes: r.run.durationMs ? Math.round(r.run.durationMs / 6000) / 10 : null,
    readerError: r.judged.error,
  }));
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(outDir, 'report.md'), reportMarkdown(summary));
  return summary;
}

// Grade the runs of an earlier test again, with the second reader as it is now: the assistant
// is not asked again. The earlier grading of each run is kept beside it.
export async function regradeTest({ set, outDir, judgeModel = null, readers = 3, timeoutMs = 20 * 60 * 1000, log = () => {} }) {
  const before = JSON.parse(fs.readFileSync(path.join(outDir, 'summary.json'), 'utf8'));
  const pages = JSON.parse(fs.readFileSync(path.join(outDir, 'reference-pages.json'), 'utf8'));
  const work = tmp('regrade');
  const trust = trustBundle(work);
  const results = [];
  for (let i = 1; fs.existsSync(path.join(outDir, `run-${i}`, 'result.json')); i += 1) {
    const runDir = path.join(outDir, `run-${i}`);
    const file = path.join(runDir, 'result.json');
    const earlier = JSON.parse(fs.readFileSync(file, 'utf8'));
    const keep = path.join(runDir, `result-graded-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(keep, JSON.stringify(earlier, null, 1));
    const run = earlier.run;
    let judged = { grades: null, cost: null, error: 'not asked' };
    if (run.answers) {
      log(`${before.label}: run ${i}, the second reader grades again`);
      judged = await readRun(set, run, pages, { readers, gate: { url: 'http://127.0.0.1:9' }, trust, runDir, model: judgeModel, timeoutMs });
    }
    const graded = gradeRun(set, run, judged.grades);
    fs.writeFileSync(file, JSON.stringify({ run, judged, graded }, null, 1));
    log(`${before.label}: run ${i}: ${graded.score} of ${graded.of} (before: ${earlier.graded.score})`);
    results.push({ run, judged, graded });
  }
  fs.rmSync(work, { recursive: true, force: true });
  if (!results.length) throw new Error(`${outDir}: no runs to grade again.`);
  return writeSummary(set, results, { label: before.label, outDir, stripped: before.stripped ?? null, kind: before.kind, regraded: { at: new Date().toISOString(), before: before.runs.map((r) => r.score) } });
}

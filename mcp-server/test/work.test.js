// The work process and its limits (src/work.js, src/work-process.js).
//
// Every text is read and every site built in a process of its own, one a job,
// started with a memory limit, a stack limit and a time limit. These tests are
// about that boundary itself: that each limit ends the one job and nothing
// else, that a job which ends badly leaves no folder, no process and no line
// of waiting work behind, and that the boundary's own ways to fail (no process
// to be had, a process that will not end, a server that is gone) are each one
// plain refusal or a clean end.
//
// test/fixtures/work-faults.mjs lets a job's own words say how its process
// goes wrong, so that no test here needs a text that is costly to read. The
// texts that are costly are in stays-up.test.js, sent to a real server.
import './fixtures/work-faults.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWork, BUSY } from '../src/work.js';
import { InputError } from '../src/input-error.js';
import { allLimits, limitsFromFlags, limitLines, LIMITS } from '../src/limits.js';
import { tmp, rm, childrenOf, running } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');
const note = (words) => ({ kind: 'note', note: words });
const failed = (promise) => promise.then((v) => assert.fail(`the job was answered: ${JSON.stringify(v)}`), (e) => e);
const until = async (what, fn, ms = 5000) => { const t = Date.now(); while (!fn()) { assert.ok(Date.now() - t < ms, `${what}: not within ${ms} ms`); await new Promise((r) => setTimeout(r, 20)); } };

// A runner on a folder of its own; `after` says what must be true of it once its jobs are over.
function runner(limits = {}) {
  const root = tmp('work-test-');
  const work = createWork({ root, limits });
  return {
    work, root,
    nothingLeft: () => {
      assert.deepEqual(work.state(), { processes: 0, running: 0, waiting: 0 }, 'a job is still counted');
      assert.deepEqual(fs.readdirSync(root), [], 'a job left its folder behind');
      assert.deepEqual(childrenOf(process.pid), [], 'a work process is still there');
    },
    close: async () => { await work.close(); rm(root); },
  };
}

test('a job is done in a process of its own; the process and its folder are gone afterwards', async () => {
  const r = runner();
  try {
    let seen = null;
    const a = await r.work.run('north', note('A small note'), { then: (answer, dir) => { seen = { files: fs.readdirSync(dir).sort(), inside: path.dirname(dir) === r.root }; return answer; } });
    assert.equal(a.reason, 'A small note');
    assert.deepEqual(seen, { files: ['answer.json', 'job.json', 'tmp'], inside: true });
    r.nothingLeft();
    // What a job refuses in its own words comes back as those words.
    const e = await failed(r.work.run('north', note('x'.repeat(400))));
    assert.ok(e instanceof InputError);
    assert.match(e.message, /"note"/);
    r.nothingLeft();
  } finally { await r.close(); }
});

test('a reading that never comes back is ended when its time is up; another site is served meanwhile, and the same site afterwards', async () => {
  const r = runner({ workSeconds: 1 });
  try {
    const started = Date.now();
    let over = false;
    const doomed = failed(r.work.run('north', note('[test: spin]'))).finally(() => { over = true; });
    assert.equal((await r.work.run('south', note('From the other site'))).reason, 'From the other site');
    assert.equal(over, false, 'the other site was answered only after the doomed reading was over');
    const e = await doomed;
    assert.ok(e instanceof InputError, String(e));
    assert.match(e.message, /Nothing was changed: reading and building this took longer than the 1 second the server allows/);
    assert.ok(Date.now() - started >= 1000 && Date.now() - started < 4000, `it took ${Date.now() - started} ms`);
    r.nothingLeft();
    assert.equal((await r.work.run('north', note('And again'))).reason, 'And again');
  } finally { await r.close(); }
});

test('a reading that fills its memory is refused, whatever the environment asks of every Node process', async () => {
  const before = process.env.NODE_OPTIONS;
  // A host's own settings for Node, as they are found on real machines: a
  // large heap, and a file to load first. Neither may reach a work process:
  // the heap flag on its command line wins, and NODE_OPTIONS is not handed on
  // at all (the file would end the process before its job).
  process.env.NODE_OPTIONS = `${before || ''} --max-old-space-size=4096 --import=${pathToFileURL(path.join(here, 'fixtures', 'from-outside.mjs'))}`.trim();
  const r = runner({ workMemoryMb: 32 });
  try {
    const e = await failed(r.work.run('north', note('[test: fill the heap]')));
    assert.ok(e instanceof InputError, String(e));
    assert.match(e.message, /Nothing was changed: reading and building this took more memory than the server allows/);
    r.nothingLeft();
    assert.equal((await r.work.run('north', note('And again'))).reason, 'And again');
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before;
    await r.close();
  }
});

// Found by the look at ca5cc05: the work process was given the server's whole
// environment, and with it every key the server holds. It reads clients'
// texts and builds their sites, so it now gets only what a program needs.
test('a work process gets none of the server\'s keys and secrets, only what it needs to run', async () => {
  const kept = { CLOUDFLARE_API_TOKEN: 'made-up-key', INTERNAL_SECRET: 'made-up-secret', MAIL_API_KEY: 'made-up-mail', SOMETHING_ELSE: 'x' };
  for (const [k, v] of Object.entries(kept)) process.env[k] = v;
  const r = runner();
  const dir = tmp('work-env-');
  const file = path.join(dir, 'names.json');
  try {
    await r.work.run('north', note(`[test: env to ${file}]`));
    const names = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of Object.keys(kept)) assert.equal(names.includes(k), false, `${k} reached the work process`);
    assert.ok(names.includes('PATH') && names.includes('TMPDIR'));
    r.nothingLeft();
  } finally {
    for (const k of Object.keys(kept)) delete process.env[k];
    rm(dir);
    await r.close();
  }
});

// The same for the check: it runs the site's own code in a browser.
test('the check gets none of the server\'s keys and secrets either', async () => {
  const { childEnv } = await import('../src/childenv.js');
  const env = childEnv({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', CLOUDFLARE_API_TOKEN: 'k', INTERNAL_SECRET: 's', CHECK_SECRET: 'c', FRONT_SECRET: 'f', MAIL_API_KEY: 'm', NODE_OPTIONS: '--import=x', AWS_SECRET_ACCESS_KEY: 'a' }, { FORCE_COLOR: '0' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', LC_ALL: 'C', FORCE_COLOR: '0' });
  const build = fs.readFileSync(path.join(SRC, 'build.js'), 'utf8');
  assert.match(build, /spawn\(cmd, args, \{[^}]*env: childEnv\(/, 'the check is started with childEnv');
  assert.doesNotMatch(build, /\.\.\.process\.env/);
});

test('a work process that ends without an answer is a fault of the server, not of the text, and holds nothing up', async () => {
  const r = runner();
  try {
    const e = await failed(r.work.run('north', note('[test: no answer]')));
    assert.ok(!(e instanceof InputError), 'it was said to the client as if the text were at fault');
    assert.match(e.message, /a work process ended without an answer \(code 3/);
    r.nothingLeft();
    assert.equal((await r.work.run('north', note('And again'))).reason, 'And again');
  } finally { await r.close(); }
});

test('when the machine can start no process, a job is one plain refusal', async () => {
  const r = runner();
  try {
    process.env.WORK_FAULT = 'no-start';
    const e = await failed(r.work.run('north', note('A small note')));
    delete process.env.WORK_FAULT;
    assert.ok(e instanceof InputError, String(e));
    assert.match(e.message, /Nothing was changed: the server could not start the work for this request just now/);
    r.nothingLeft();
    assert.equal((await r.work.run('north', note('And again'))).reason, 'And again');
  } finally { delete process.env.WORK_FAULT; await r.close(); }
});

test('a process that cannot be ended and never says that it ended does not hold its site\'s line for ever', async () => {
  const r = runner({ workSeconds: 0.5 });
  try {
    const started = Date.now();
    process.env.WORK_FAULT = 'never-ends';
    const stuck = failed(r.work.run('north', note('A small note')));
    delete process.env.WORK_FAULT; // the stuck one has been started; the next start is a real one
    const behind = r.work.run('north', note('Behind it'));
    const e = await stuck;
    assert.ok(e instanceof InputError, String(e));
    assert.match(e.message, /took longer than the 0.5 seconds/);
    assert.ok(Date.now() - started >= 5000, 'it was given up before it had its time to end');
    assert.equal((await behind).reason, 'Behind it');
    assert.deepEqual(r.work.state(), { processes: 0, running: 0, waiting: 0 });
    assert.deepEqual(fs.readdirSync(r.root), []);
  } finally { delete process.env.WORK_FAULT; await r.close(); }
});

test('one site\'s requests wait in a line of set length; one more is refused at once and changes nothing', async () => {
  const r = runner({ workSeconds: 1, workWaiting: 2, workAtOnce: 1 });
  try {
    const first = failed(r.work.run('north', note('[test: never leave]')));
    const order = [];
    const next = ['second', 'third', 'fourth', 'fifth'].map((name) => r.work.run('north', note(name)).then((a) => { order.push(a.reason); return a.reason; }, (e) => e));
    // The fourth and fifth find the line full, and know at once.
    const refused = await Promise.all(next.slice(2));
    assert.equal(r.work.state().waiting, 2, 'they were told only after the line had moved');
    for (const e of refused) { assert.ok(e instanceof InputError, String(e)); assert.equal(e.message, BUSY); }
    assert.match((await first).message, /took longer than the 1 second/);
    assert.deepEqual(await Promise.all(next.slice(0, 2)), ['second', 'third']);
    assert.deepEqual(order, ['second', 'third'], 'the line was not served in its order');
    r.nothingLeft();
  } finally { await r.close(); }
});

test('sites are served in turn: a site with a long line does not keep another site waiting behind all of it', async () => {
  const r = runner({ workAtOnce: 1 });
  try {
    const order = [];
    const job = (site, name) => r.work.run(site, note(name)).then((a) => { order.push(a.reason); });
    await Promise.all([job('north', 'north 1'), job('north', 'north 2'), job('north', 'north 3'), job('north', 'north 4'), job('south', 'south 1')]);
    assert.deepEqual(order, ['north 1', 'north 2', 'south 1', 'north 3', 'north 4']);
    r.nothingLeft();
  } finally { await r.close(); }
});

test('several sites are worked on at the same time, up to the set number of processes', async () => {
  const r = runner({ workAtOnce: 2, workSeconds: 1 });
  try {
    const held = ['north', 'south'].map((site) => failed(r.work.run(site, note('[test: never leave]'))));
    const third = r.work.run('east', note('The third site'));
    await until('two work processes', () => childrenOf(process.pid).length === 2);
    assert.deepEqual(r.work.state(), { processes: 2, running: 2, waiting: 1 });
    await Promise.all(held);
    assert.equal((await third).reason, 'The third site');
    r.nothingLeft();
  } finally { await r.close(); }
});

test('closing ends what runs, refuses what waits, and leaves no process and no folder', async () => {
  const lines = [];
  const work = createWork({ limits: { workSeconds: 60 }, log: (l) => lines.push(l) }); // a folder of its own in the temporary folder
  const under = failed(work.run('north', note('[test: spin]')));
  const waiting = failed(work.run('north', note('Behind it')));
  await until('the work process', () => childrenOf(process.pid).length === 1);
  const started = Date.now();
  await work.close();
  assert.ok(Date.now() - started < 3000, 'closing waited for the reading to run out its time');
  assert.match((await waiting).message, /the server is closing/);
  // The one that was ended is told the same, and not that it ran out of memory: no limit ran out.
  const ended = await under;
  assert.match(ended.message, /the server is closing/);
  assert.ok(!(ended instanceof InputError), 'a job that the closing server ended was answered as a refusal of its text');
  assert.deepEqual(lines.filter((l) => l.level === 'limit'), [], 'a limit was written down for a job that the closing server ended');
  assert.deepEqual(childrenOf(process.pid), []);
  assert.equal(fs.existsSync(work.root), false, 'the runner\'s own folder is still there');
  await assert.rejects(work.run('north', note('After the close')), /the server is closing/);
});

test('a work process ends itself when the server that started it is gone; the next start clears what it left', async () => {
  const root = tmp('work-test-');
  const parent = spawn(process.execPath, [path.join(here, 'fixtures', 'parent-of-work.mjs'), root], { stdio: 'ignore' });
  try {
    // The job is done and its process stays, as a reading that never ends would.
    await until('the job', () => fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, 'answer.json'))), 10000);
    const [child] = childrenOf(parent.pid);
    assert.ok(child && running(child), 'the work process is not there');
    parent.kill('SIGKILL'); // no code of the server runs: nothing ends the work process but itself
    await until('the work process to end itself', () => !running(child), 5000);
    assert.equal(fs.readdirSync(root).length, 1, 'the folder of the job that was cut off');
    const work = createWork({ root });
    assert.deepEqual(fs.readdirSync(root), [], 'a new start did not clear the folder');
    await work.close();
  } finally { parent.kill('SIGKILL'); rm(root); }
});

test('a work process ends itself at its deadline, should nobody end it', async () => {
  const dir = tmp('work-test-');
  try {
    fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(note('[test: never leave]')));
    const started = Date.now();
    const child = spawn(process.execPath, ['--import', path.join(here, 'fixtures', 'in-work.mjs'), path.join(SRC, 'work-process.js'), dir, '700', String(process.pid)], { stdio: 'ignore' });
    const end = await new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
    assert.deepEqual(end, { code: null, signal: 'SIGKILL' });
    assert.ok(Date.now() - started >= 700 && Date.now() - started < 5000, `after ${Date.now() - started} ms`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'answer.json'), 'utf8')).ok, true, 'the job itself was done');
  } finally { rm(dir); }
});

test('the limits have set figures; another figure is given at the start, and a wrong one stops the start', () => {
  const all = allLimits();
  assert.deepEqual(Object.keys(LIMITS).map((name) => all[LIMITS[name].key]), Object.values(LIMITS).map((l) => l.is));
  assert.deepEqual(limitsFromFlags(['work-memory=96', 'work-seconds=2.5', 'built-size=4']), { workMemoryMb: 96, workSeconds: 2.5, builtBytes: 4 * 1024 * 1024 });
  assert.equal(limitLines({ workMemoryMb: 96 })[0], 'work-memory=96 MB (the JavaScript heap one reading and building may use)');
  for (const wrong of ['work-memory=8', 'work-memory=64.5', 'work-memory=lots', 'work-seconds=0', 'work-seconds=', 'nesting=0', 'heap=64', 'work-memory', 'work-memory=64=65']) assert.throws(() => limitsFromFlags([wrong]), /limit/i, wrong);
  assert.throws(() => createWork({ limits: { workMemoryMb: 1 } }), /The limit "work-memory" must be a whole number from 32 to 8192 \(MB\); it was given as 1\./);
  const data = tmp('work-test-');
  try {
    const r = spawnSync(process.execPath, [path.join(here, '..', 'bin', 'serve.js'), '--data', data, '--port', '0', '--limit', 'work-memory=8'], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /The limit "work-memory" must be a whole number from 32 to 8192/);
  } finally { rm(data); }
});

// What the boundary rests on: the Markdown library and the generator are not
// in the server's process at all. The walk below follows every import from
// the start command; the same walk from the work process's own file must find
// them, or it would prove nothing.
test('the server\'s own process loads neither the Markdown library nor the generator; the work process does', () => {
  const reach = (entry) => {
    const files = new Set(), packages = new Set(), todo = [entry];
    while (todo.length) {
      const file = todo.pop();
      if (files.has(file)) continue;
      files.add(file);
      const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /\bimport\s*\(\s*[^'"\s)]/, `${file} imports something that cannot be read from its text`);
      for (const m of code.matchAll(/\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s*['"]([^'"]+)['"]/g)) {
        const name = m[1] || m[2] || m[3];
        if (name.startsWith('.')) todo.push(path.resolve(path.dirname(file), name));
        else if (!name.startsWith('node:')) packages.add(name);
      }
    }
    return { files: [...files].map((f) => path.relative(path.join(here, '..', '..'), f)), packages: [...packages] };
  };
  const heavy = (r) => [...r.files.filter((f) => /^core\//.test(f) || /^mcp-server\/src\/(text|edits|jobs|work-process)\.js$/.test(f)), ...r.packages.filter((p) => p === 'marked')].sort();
  const server = reach(path.join(here, '..', 'bin', 'serve.js'));
  assert.ok(server.files.includes('mcp-server/src/tools.js') && server.files.includes('mcp-server/src/work.js'), 'the walk did not follow the server\'s imports');
  assert.deepEqual(heavy(server), []);
  const work = heavy(reach(path.join(SRC, 'work-process.js')));
  for (const part of ['core/index.js', 'marked', 'mcp-server/src/edits.js', 'mcp-server/src/jobs.js', 'mcp-server/src/text.js']) assert.ok(work.includes(part), `the walk from the work process did not reach ${part}`);
});

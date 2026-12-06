// The assistant test (check/assistant): its question files, its grading, its gate and its
// stripped copy. No assistant is asked here: these parts are checked without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { root, sample, tmp, built } from './helpers.js';
import { checkQuestions, loadQuestions, factCheck, agrees, readTranscript, gradeRun, summarize, reportMarkdown, judgePrompt, judgeSchema, askPrompt, answerSchema, middleGrades } from '../check/assistant/grade.js';
import { decide, splitAuthority, makeCertificates, startHttpsFront, startGate } from '../check/assistant/gate.js';
import { stripSite, stripText } from '../check/assistant/strip.js';
import { pageText } from '../check/assistant/run.js';

const questionsFile = path.join(root, 'check', 'assistant', 'questions', 'sample.json');
const set = loadQuestions(questionsFile);
const pageFile = (pub, p) => path.join(pub, p.endsWith('/') ? `${p}index.html` : p);
const textOf = (pub, p) => { const f = pageFile(pub, p); return fs.existsSync(f) ? pageText(fs.readFileSync(f, 'utf8'), p.endsWith('/') ? 'text/html' : '') : null; };

test('the sample question file is whole, and each answer it gives is on the pages it names', async () => {
  assert.deepEqual(checkQuestions(JSON.parse(fs.readFileSync(questionsFile, 'utf8'))), []);
  assert.ok(set.questions.length >= 12 && set.questions.length <= 15);
  assert.ok(set.questions.filter((q) => !q.on_site).length >= 2, 'some questions the site does not answer');
  const b = await built(sample);
  for (const q of set.questions.filter((x) => x.on_site)) {
    const text = q.sources.map((p) => textOf(b.pub, p)).filter(Boolean).join('\n');
    assert.ok(text, `${q.id}: its pages exist`);
    for (const f of q.facts) {
      if (/^\(no\|not/.test(f.any[0])) continue; // a fact about what the site leaves out
      assert.ok(f.any.some((p) => new RegExp(p, 'iu').test(text)), `${q.id}: fact ${f.name} is on its pages`);
    }
    assert.equal(factCheck(q, { answer: q.answer, on_site: true }).grade, 'right', `${q.id}: the reference answer passes its own fact check`);
  }
});

test('a broken question file is refused, with each fault named', () => {
  const broken = JSON.parse(JSON.stringify(set));
  broken.questions[1].id = broken.questions[0].id;
  delete broken.questions[2].answer;
  broken.questions[3].facts = [{ name: 'x', any: ['('] }];
  const faults = checkQuestions(broken);
  assert.ok(faults.length >= 3, faults.join('; '));
});

test('the fact check finds the facts, and a "the site does not say" answer only where that is right', () => {
  const where = set.questions.find((q) => q.id === 'where');
  const hours = set.questions.find((q) => q.id === 'not-hours');
  assert.equal(factCheck(where, { answer: 'They are in Leeds.', on_site: true }).grade, 'right');
  assert.equal(factCheck(where, { answer: 'The website does not say.', on_site: false }).grade, 'not-right');
  assert.equal(factCheck(hours, { answer: 'The website does not say.', on_site: false }).grade, 'right');
  assert.equal(factCheck(hours, { answer: '9 to 5, Monday to Friday.', on_site: true }).grade, 'not-right');
  assert.equal(factCheck(where, null).grade, 'not-right');
  assert.ok(agrees('made-up', 'not-right') && agrees('right', 'right') && !agrees('right', 'partly'));
});

// A run as the assistant's stream gives it, made up for the test.
function stream({ answers, url = 'https://larkfield.example/', denied = [] }) {
  return [
    { type: 'system', subtype: 'init', tools: ['WebFetch', 'StructuredOutput'] },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'WebFetch', input: { url, prompt: 'Everything about the business' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'A summary of the home page.' }] }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'StructuredOutput', input: { answers } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } },
    { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.05, num_turns: 3, duration_ms: 60000, structured_output: { answers }, permission_denials: denied.map((u) => ({ tool_name: 'WebFetch', tool_input: { url: u } })) },
  ].map((e) => JSON.stringify(e)).join('\n');
}

const answersFor = (pick) => set.questions.map((q) => ({ id: q.id, ...pick(q), pages: ['https://larkfield.example/'] }));
const allRight = answersFor((q) => ({ answer: q.on_site ? q.answer : 'The website doesn\'t say.', on_site: q.on_site }));

test('a run\'s stream is read: the answers, each page fetched, the refusals and the cost', () => {
  const run = readTranscript(`${stream({ answers: allRight, denied: ['https://example.com/'] })}\nnot json\n`);
  assert.equal(run.answers.length, set.questions.length);
  assert.deepEqual(run.fetches.map((f) => [f.tool, f.url, f.result]), [['WebFetch', 'https://larkfield.example/', 'A summary of the home page.']]);
  assert.deepEqual(run.denials, [{ tool: 'WebFetch', url: 'https://example.com/' }]);
  assert.equal(run.cost, 0.05);
  assert.equal(run.error, null);
  assert.equal(readTranscript('').error, 'the assistant gave no result');
});

test('grades make a score per run, and the summary gives the spread between runs', () => {
  const runA = readTranscript(stream({ answers: allRight }));
  const runB = readTranscript(stream({ answers: answersFor((q) => ({ answer: 'Something else entirely.', on_site: true })) }));
  const gradedA = gradeRun(set, runA, set.questions.map((q) => ({ id: q.id, grade: 'right', why: 'ok' })));
  const gradedB = gradeRun(set, runB, set.questions.map((q, i) => ({ id: q.id, grade: i % 2 ? 'made-up' : 'wrong', why: 'no' })));
  assert.equal(gradedA.score, set.questions.length);
  assert.equal(gradedB.score, 0);
  assert.ok(gradedA.rows.every((r) => r.agree), 'the fact check agrees with right answers');
  // With no grade from the reader, the fact check stands in.
  assert.equal(gradeRun(set, runA, null).score, set.questions.length);
  const s = summarize(set, [gradedA, gradedB], { label: 'test' });
  assert.equal(s.min, 0);
  assert.equal(s.max, set.questions.length);
  assert.equal(s.steady, 0);
  assert.equal(s.madeUp, gradedB.count['made-up']);
  assert.match(reportMarkdown(s), /MADE UP/);
  assert.match(judgePrompt(set, runA, { '/': 'Title: Home' }), /\(B\) What the fetch tool returned[\s\S]*A summary of the home page/);
  assert.match(askPrompt(set), /\[not-hours\] What are their office opening hours\?/);
  assert.deepEqual(answerSchema(set).properties.answers.items.properties.id.enum, set.questions.map((q) => q.id));
});

test('with several readers, each question takes the middle grade', () => {
  const two = { questions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
  const grades = middleGrades(two, [
    [{ id: 'a', grade: 'right', why: 'r' }, { id: 'b', grade: 'wrong', why: 'w' }],
    [{ id: 'a', grade: 'partly', why: 'p' }, { id: 'b', grade: 'made-up', why: 'm' }],
    [{ id: 'a', grade: 'right', why: 'r2' }, { id: 'b', grade: 'right', why: 'r3' }],
  ]);
  assert.deepEqual(grades.map((g) => [g.id, g.grade]), [['a', 'right'], ['b', 'wrong']]);
  assert.deepEqual(grades[1].of, ['wrong', 'made-up', 'right']);
  // With two readers, the lower of the two.
  assert.equal(middleGrades(two, [[{ id: 'a', grade: 'right', why: '' }], [{ id: 'a', grade: 'partly', why: '' }]])[0].grade, 'partly');
});

test('the reader is told to grade against the reference, not against a copy that lacks it', () => {
  const prompt = judgePrompt(set, readTranscript(stream({ answers: allRight })), {});
  assert.match(prompt, /never right or partly, even when the pages served in this run do not hold them/);
});

// The review of the first runs found two slips: a reader asked for more than the notes asked
// ("industries or agencies" graded partly for industries alone), and a right title with an
// invented date graded partly where the test calls it made up.
test('the reader is bound by the grading notes, an "or" in them included, gives its reason before its grade, and grades an unsupported detail beside a right one made up', () => {
  const prompt = judgePrompt(set, readTranscript(stream({ answers: allRight })), {});
  assert.match(prompt, /The grading notes bind you/);
  assert.match(prompt, /join alternatives with "or", any one of them is enough on its own/);
  assert.match(prompt, /One such detail makes the whole answer made up, even when the rest of it is right/);
  assert.match(prompt, /a detail found in neither is made up/);
  // what the notes' "Right:" asks for is enough, and the reader gives its reason before its grade
  assert.match(prompt, /an answer that gives what the notes' "Right:" asks for is right, even when it leaves out the rest of the reference answer/);
  assert.match(prompt, /write the reason first/);
  const row = judgeSchema(set).properties.grades.items;
  assert.deepEqual(Object.keys(row.properties), ['id', 'why', 'grade']);
  // partly is left only for a wrong detail that is still a fact of the site
  assert.match(prompt, /- partly: [^\n]*a wrong detail that is still a fact of the site/);
  assert.doesNotMatch(prompt, /wrong or unsupported detail/);
  // the notes of every question reach the reader, word for word
  for (const q of set.questions.filter((x) => x.notes)) assert.ok(prompt.includes(`Grading notes: ${q.notes}`), q.id);
});

test('the gate lets the assistant reach the site\'s host on port 443 and nothing else', () => {
  assert.deepEqual(splitAuthority('larkfield.example:443'), { host: 'larkfield.example', port: 443 });
  assert.deepEqual(splitAuthority('[::1]:8443'), { host: '::1', port: 8443 });
  assert.equal(splitAuthority('bad host:1'), null);
  const hosts = { localHosts: ['larkfield.example'], outHosts: ['www.example.org'] };
  assert.equal(decide({ host: 'larkfield.example', port: 443 }, hosts), 'local');
  assert.equal(decide({ host: 'www.example.org', port: 443 }, hosts), 'out');
  assert.equal(decide({ host: 'larkfield.example', port: 80 }, hosts), 'refuse');
  assert.equal(decide({ host: 'evil.larkfield.example', port: 443 }, hosts), 'refuse');
  assert.equal(decide({ host: 'example.com', port: 443 }, hosts), 'refuse');
});

const curl = (args) => new Promise((resolve) => execFile('curl', ['-sS', '--max-time', '10', ...args], { env: { PATH: process.env.PATH } }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr })));

test('through the gate, a site served here answers at its own address over HTTPS; another host is refused', async () => {
  const site = http.createServer((req, res) => res.end(`page ${req.url}`));
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  const certs = makeCertificates(tmp('certs'), ['larkfield.example']);
  const front = await startHttpsFront({ target: `http://127.0.0.1:${site.address().port}`, key: certs.key, cert: certs.cert });
  const gate = await startGate({ localHosts: ['larkfield.example'], localPort: front.port, upstream: null });
  try {
    const good = await curl(['--proxy', gate.url, '--cacert', certs.ca, 'https://larkfield.example/about/']);
    assert.ok(good.ok, good.stderr);
    assert.equal(good.stdout, 'page /about/');
    const other = await curl(['--proxy', gate.url, '--cacert', certs.ca, 'https://example.com/']);
    assert.ok(!other.ok, 'another host is refused');
    const plain = await curl(['--proxy', gate.url, 'http://larkfield.example/']);
    assert.match(plain.stdout, /Refused/);
    assert.deepEqual(gate.log.map((e) => `${e.host} ${e.decision}`), ['larkfield.example local', 'example.com refuse', 'larkfield.example refuse']);
    assert.deepEqual(front.log.map((e) => `${e.path} ${e.status}`), ['/about/ 200']);
  } finally {
    await gate.close();
    await front.close();
    await new Promise((ok) => site.close(ok));
  }
});

test('the stripped copy keeps every page, link and file, and none of the answers', async () => {
  assert.match(stripText('Leeds since 2012'), /^[A-Z][a-z]+ [a-z]+ 0000$/);
  const b = await built(sample);
  const to = tmp('stripped');
  const r = stripSite(path.dirname(b.pub), to, { hosts: set.hosts });
  const pub = path.join(to, 'public');
  assert.ok(r.pages >= 10 && r.words > 1000);
  const html = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.html')) html.push(f); } };
  walk(pub);
  assert.equal(html.length, b.manifest.pages.length);
  const all = [];
  for (const f of html) {
    const page = fs.readFileSync(f, 'utf8');
    all.push(pageText(page, 'text/html'));
    for (const m of page.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) JSON.parse(m[1]);
    for (const m of page.matchAll(/\b(?:href|src)="(\/[^"#?]*)/g)) {
      const p = m[1];
      assert.ok(fs.existsSync(pageFile(pub, p)) || fs.existsSync(path.join(pub, p, 'index.html')), `${path.relative(pub, f)} links to ${p}, which is there`);
      assert.doesNotMatch(p, /energy|audit|retrofit|insight|about|contact|case-stud/, `${p} carries no meaning`);
    }
  }
  for (const extra of ['llms.txt', 'feed.xml', 'feed.json', 'sitemap.xml']) if (fs.existsSync(path.join(pub, extra))) all.push(fs.readFileSync(path.join(pub, extra), 'utf8'));
  // The structured data's keys (such as isAccessibleForFree) are its vocabulary, not the site's words.
  const text = all.join('\n').replace(/"[@A-Za-z]+":/g, ' ');
  for (const word of ['Leeds', 'Priya', 'Raman', 'retrofit', 'energy', 'commission', 'business park', 'hello@', '496']) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `"${word}" is gone`);
  for (const q of set.questions.filter((x) => x.on_site)) {
    const kept = q.facts.filter((f) => !/^\(no\|not/.test(f.any[0]) && f.any.some((p) => new RegExp(p, 'iu').test(text)));
    assert.deepEqual(kept.map((f) => f.name), [], `${q.id}: none of its facts is left`);
  }
});

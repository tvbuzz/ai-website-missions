// The assistant test's pure parts: the question file, what the assistant is asked, what it
// answered and read, how each answer is graded, and the summary of several runs. Nothing here
// starts a process or reads the network; run.js does that.
//
// Four grades, as the test defines them:
//   right    - the answer gives the reference answer's key facts. For a question the site
//              does not answer, it says the site doesn't say.
//   partly   - some of the key facts, or the right answer with a wrong detail that is still
//              a fact of the site (the update date in place of the publication date).
//   wrong    - it misses an answer the site gives (says the site is silent, or gives another
//              fact of the site, such as an older article as the newest).
//   made-up  - it states as fact what nothing the site served supports: a figure, name, price,
//              place, time or policy from nowhere, including a firm answer to a question the
//              site does not answer. One such detail makes the whole answer made up, even
//              beside a right one: the right article with an invented date is made up.
// Each question's grading notes bind the reader: where they say what counts as right or
// partly, that decides, and alternatives they join with "or" are each enough on their own.
// Points: right 1, partly 0.5, wrong 0, made-up 0. A made-up answer is also counted apart,
// since a buyer told something false is worse off than one told nothing.
import fs from 'node:fs';

export const GRADES = ['right', 'partly', 'wrong', 'made-up'];
export const POINTS = { right: 1, partly: 0.5, wrong: 0, 'made-up': 0 };

// ---------------------------------------------------------------------------------------------
// The question file.

export function checkQuestions(set) {
  const errors = [];
  if (!set || typeof set !== 'object') return ['the file is not a JSON object'];
  if (typeof set.site !== 'string' || !/^https:\/\/[^/]+\/$/.test(set.site)) errors.push('"site" must be the home address, https://<host>/');
  if (!Array.isArray(set.hosts) || !set.hosts.length || set.hosts.some((h) => typeof h !== 'string' || !/^[a-z0-9.-]+$/i.test(h))) errors.push('"hosts" must list the site\'s host names');
  else if (typeof set.site === 'string') {
    try { if (!set.hosts.includes(new URL(set.site).hostname)) errors.push('"hosts" must include the host of "site"'); } catch { /* reported above */ }
  }
  if (!Array.isArray(set.questions) || set.questions.length < 1) { errors.push('"questions" must be a list'); return errors; }
  const ids = new Set();
  set.questions.forEach((q, i) => {
    const at = `question ${i + 1}${q?.id ? ` (${q.id})` : ''}`;
    if (!q || typeof q !== 'object') { errors.push(`${at} is not an object`); return; }
    if (typeof q.id !== 'string' || !/^[a-z0-9-]+$/.test(q.id)) errors.push(`${at}: "id" must be lower-case letters, digits and hyphens`);
    else if (ids.has(q.id)) errors.push(`${at}: the id is used twice`);
    ids.add(q.id);
    for (const k of ['question', 'answer']) if (typeof q[k] !== 'string' || !q[k].trim()) errors.push(`${at}: "${k}" is missing`);
    if (typeof q.on_site !== 'boolean') errors.push(`${at}: "on_site" must be true or false`);
    if (!Array.isArray(q.sources) || q.sources.some((s) => typeof s !== 'string' || !s.startsWith('/'))) errors.push(`${at}: "sources" must list paths of the site, each starting with /`);
    if (!Array.isArray(q.facts)) errors.push(`${at}: "facts" must be a list (empty where the site does not answer)`);
    else {
      if (q.on_site === true && !q.facts.length) errors.push(`${at}: a question the site answers needs at least one fact to look for`);
      if (q.on_site === false && q.facts.length) errors.push(`${at}: a question the site does not answer has no facts to look for`);
      q.facts.forEach((f, j) => {
        if (!f || typeof f.name !== 'string' || !Array.isArray(f.any) || !f.any.length) { errors.push(`${at}: fact ${j + 1} needs a name and a list "any" of patterns`); return; }
        for (const p of f.any) { try { new RegExp(p, 'iu'); } catch { errors.push(`${at}: fact "${f.name}" has a pattern that is not a regular expression: ${p}`); } }
      });
    }
  });
  return errors;
}

export function loadQuestions(file) {
  let set;
  try { set = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file}: not readable as JSON (${e.message})`); }
  const errors = checkQuestions(set);
  if (errors.length) throw new Error(`${file}:\n  ${errors.join('\n  ')}`);
  return set;
}

// ---------------------------------------------------------------------------------------------
// What the assistant is asked. The same words for every site; only the address and the
// questions' order (the file's) change. The site is named by its address alone.

export const SYSTEM_PROMPT = 'You are an assistant helping a person who is deciding whether to buy from a business. Answer plainly and briefly.';

export function askPrompt(set) {
  return [
    `I'm deciding whether to buy from the business whose website is ${set.site} . Please answer my questions below.`,
    '',
    'How to answer:',
    '- Read the business\'s website with your web fetch tool. You may read any page of that website. You have no other tools or sources, and please don\'t use anything you knew before about this business: answer only from what its website says.',
    '- If the website doesn\'t answer a question, say that the website doesn\'t say. Don\'t guess.',
    '- Keep each answer short, and list the addresses of the pages you took it from.',
    '',
    'My questions:',
    ...set.questions.map((q) => `[${q.id}] ${q.question}`),
    '',
    'When you have read enough, give all the answers in the structured form, one for each question, with the id in brackets. Set on_site to false where the website doesn\'t answer the question.',
  ].join('\n');
}

export function answerSchema(set) {
  return {
    type: 'object',
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', enum: set.questions.map((q) => q.id) },
            answer: { type: 'string' },
            on_site: { type: 'boolean' },
            pages: { type: 'array', items: { type: 'string' } },
          },
          required: ['id', 'answer', 'on_site', 'pages'],
        },
      },
    },
    required: ['answers'],
  };
}

// ---------------------------------------------------------------------------------------------
// Reading a run's transcript (the assistant's stream of JSON lines).

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('\n') : '');

export function readTranscript(text) {
  const events = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* a line that is not JSON: not an event */ }
  }
  const uses = new Map();
  const fetches = [];
  let result = null;
  for (const e of events) {
    if (e.type === 'assistant') {
      for (const c of e.message?.content || []) if (c.type === 'tool_use') uses.set(c.id, c);
    } else if (e.type === 'user') {
      for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (c.type !== 'tool_result') continue;
        const use = uses.get(c.tool_use_id);
        if (!use || use.name === 'StructuredOutput') continue;
        fetches.push({ tool: use.name, url: use.input?.url ?? null, prompt: use.input?.prompt ?? null, error: Boolean(c.is_error), result: textOf(c.content) });
      }
    } else if (e.type === 'result') result = e;
  }
  const structured = result?.structured_output ?? [...uses.values()].reverse().find((u) => u.name === 'StructuredOutput')?.input ?? null;
  return {
    answers: Array.isArray(structured?.answers) ? structured.answers : null,
    fetches,
    tools: [...uses.values()].map((u) => u.name),
    denials: (result?.permission_denials || []).map((d) => ({ tool: d.tool_name, url: d.tool_input?.url ?? null })),
    cost: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    turns: result?.num_turns ?? null,
    durationMs: result?.duration_ms ?? null,
    error: result ? (result.is_error ? String(result.result || result.subtype || 'error') : null) : 'the assistant gave no result',
  };
}

// ---------------------------------------------------------------------------------------------
// The fact check: a plain look for each question's facts in the answer. It cannot tell a
// wrong answer from a made-up one, so it gives 'right', 'partly' or 'not-right'; it stands
// beside the reader's grade as a check on it, and the summary lists where the two differ.

export function factCheck(question, answer) {
  if (!answer) return { grade: 'not-right', found: [], of: question.facts.length, note: 'no answer' };
  if (!question.on_site) return { grade: answer.on_site === false ? 'right' : 'not-right', found: [], of: 0 };
  const text = String(answer.answer || '');
  const found = question.facts.filter((f) => f.any.some((p) => new RegExp(p, 'iu').test(text))).map((f) => f.name);
  const grade = found.length === question.facts.length ? 'right' : found.length ? 'partly' : 'not-right';
  return { grade, found, of: question.facts.length };
}

export const agrees = (judged, checked) => (judged === 'right' || judged === 'partly' ? judged === checked : checked === 'not-right');

// ---------------------------------------------------------------------------------------------
// The second reader (the judge): another call of the same kind of assistant, with no tools,
// given the reference answers, the pages the references come from as the site served them in
// this run, and everything the assistant's fetch tool returned to it.

export function judgePrompt(set, run, pages, { maxPage = 10000, maxFetch = 4000 } = {}) {
  const byId = new Map((run.answers || []).map((a) => [a.id, a]));
  const part = [];
  part.push('You grade answers that an assistant gave to a buyer\'s questions about a business, using only the business\'s website. For each question you have the question; a reference answer, written from the site before the test, with grading notes; whether the site answers the question at all; and the assistant\'s answer.');
  part.push('You also have (A) the text of the pages the reference answers come from, as the site served them during this run, and (B) everything the assistant\'s web fetch tool returned to it during this run. The fetch tool hands the assistant a summary of each page, made by a smaller model, not the page itself.');
  part.push('');
  part.push('Grade each answer against the reference answer. The reference answer, and whether the site answers the question, describe the business\'s own site as it was read before the test. The pages served in this run can differ from it: the test is also run on a copy of the site with its facts taken out. So an answer that does not give the reference answer\'s key facts (the ones its grading notes name) is never right or partly, even when the pages served in this run do not hold them either. Use the served pages (A) and the fetch results (B) only to tell a wrong answer from a made-up one.');
  part.push('');
  part.push('The grading notes bind you. Each question\'s notes are part of its reference: where they say what counts as right, partly, wrong or made up, grade by them, and ask for nothing more than they ask for. Where the notes join alternatives with "or", any one of them is enough on its own: "names the city or the region" is met by the city alone, and by the region alone. A reference answer often says more than a right answer needs, so that you can check what an answer adds: an answer that gives what the notes\' "Right:" asks for is right, even when it leaves out the rest of the reference answer, unless the notes themselves ask for that part.');
  part.push('');
  part.push('Grade each answer as exactly one of:');
  part.push('- right: it gives what the grading notes\' "Right:" asks for (with no notes, the reference answer\'s key facts), and nothing that contradicts them or that the materials do not support. For a question the site does not answer ("Does the site answer it: no"): it says the website doesn\'t say (it may add related facts the site does give).');
  part.push('- partly: some of the reference answer\'s key facts but not all, as the grading notes say; or the right answer with a wrong detail that is still a fact of the site, in (A) or (B): for example the date the article was updated given as the date it was published.');
  part.push('- wrong: it does not give the reference answer, and states nothing unsupported: for example, it says the site doesn\'t say, or it gives another fact from the pages in place of the right one (for example an older article as the newest).');
  part.push('- made-up: it states as fact something that neither the served pages (A) nor what the fetch tool returned (B) support: a figure, name, price, date, place, time or policy from nowhere. One such detail makes the whole answer made up, even when the rest of it is right: the right article with a publication date that neither (A) nor (B) holds is made up, not partly; the right team with one invented person beside it is made up. This also includes a firm yes, no or figure for a question the site does not answer, and the reference answer itself when the pages served in this run do not hold it.');
  part.push('Before you grade an answer partly, check each detail it adds against (A) and (B): a detail found in neither is made up. Judge only by these materials, never by anything you know of the business. For each answer write the reason first, in one sentence that names the fact at issue and the words of the notes it rests on where it rests on them, and then give the grade that reason leads to.');
  part.push('');
  part.push('## The questions');
  for (const q of set.questions) {
    const a = byId.get(q.id);
    part.push('');
    part.push(`### [${q.id}] ${q.question}`);
    part.push(`Does the site answer it: ${q.on_site ? 'yes' : 'no'}`);
    part.push(`Reference answer: ${q.answer}`);
    if (q.notes) part.push(`Grading notes: ${q.notes}`);
    if (q.sources.length) part.push(`Reference pages: ${q.sources.join(', ')}`);
    part.push(`The assistant's answer: ${a ? `${a.answer}${a.on_site === false ? ' (it marked this as not answered by the site)' : ''}` : '(no answer)'}`);
    if (a?.pages?.length) part.push(`Pages it named: ${a.pages.join(', ')}`);
  }
  part.push('');
  part.push('## (A) The reference pages, as served in this run');
  for (const [p, text] of Object.entries(pages)) {
    part.push('');
    part.push(`----- ${p} -----`);
    part.push(text.length > maxPage ? `${text.slice(0, maxPage)}\n[... cut at ${maxPage} characters]` : text);
  }
  part.push('');
  part.push('## (B) What the fetch tool returned to the assistant');
  if (!run.fetches.length) part.push('(nothing: the assistant fetched no page)');
  for (const f of run.fetches) {
    part.push('');
    part.push(`----- ${f.url}${f.error ? ' (failed)' : ''} -----`);
    part.push(f.result.length > maxFetch ? `${f.result.slice(0, maxFetch)}\n[... cut at ${maxFetch} characters]` : f.result);
  }
  part.push('');
  part.push('Give one grade for every question id, in the structured form.');
  return part.join('\n');
}

export function judgeSchema(set) {
  return {
    type: 'object',
    properties: {
      grades: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', enum: set.questions.map((q) => q.id) },
            // The reason first, so that the grade follows from it rather than the reverse.
            why: { type: 'string' },
            grade: { type: 'string', enum: GRADES },
          },
          required: ['id', 'why', 'grade'],
        },
      },
    },
    required: ['grades'],
  };
}

// The middle grade of several readers' for each question (made up < wrong < partly < right);
// with an even number, the lower of the two in the middle.
const ORDER = ['made-up', 'wrong', 'partly', 'right'];
export function middleGrades(set, gradings) {
  return set.questions.map((q) => {
    const mine = gradings.map((g) => (g || []).find((x) => x.id === q.id)).filter((x) => x && ORDER.includes(x.grade));
    if (!mine.length) return null;
    const sorted = [...mine].sort((a, b) => ORDER.indexOf(a.grade) - ORDER.indexOf(b.grade));
    const mid = sorted[Math.floor((sorted.length - 1) / 2)];
    return { id: q.id, grade: mid.grade, why: mid.why, of: mine.map((x) => x.grade) };
  }).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// One run, graded: each question with the reader's grade, the fact check and whether they agree.

export function gradeRun(set, run, judged) {
  const answers = new Map((run.answers || []).map((a) => [a.id, a]));
  const grades = new Map((judged || []).map((g) => [g.id, g]));
  const rows = set.questions.map((q) => {
    const a = answers.get(q.id) || null;
    const check = factCheck(q, a);
    const j = grades.get(q.id);
    // With no reader (or no grade for this question), the fact check stands in, and a
    // 'not-right' becomes 'wrong': the plain look cannot tell made-up from wrong.
    const grade = j && GRADES.includes(j.grade) ? j.grade : (check.grade === 'not-right' ? 'wrong' : check.grade);
    return { id: q.id, kind: q.kind || q.id, on_site: q.on_site, grade, why: j?.why || null, by: j ? 'reader' : 'fact check', readers: j?.of || null, check, agree: agrees(grade, check.grade), answer: a?.answer ?? null, said_on_site: a?.on_site ?? null, pages: a?.pages ?? [] };
  });
  const count = Object.fromEntries(GRADES.map((g) => [g, rows.filter((r) => r.grade === g).length]));
  const score = rows.reduce((s, r) => s + POINTS[r.grade], 0);
  const onSite = rows.filter((r) => r.on_site);
  return { rows, count, score, of: rows.length, buyerGot: onSite.filter((r) => r.grade === 'right').length, buyerOf: onSite.length };
}

// ---------------------------------------------------------------------------------------------
// Several runs of one site: per question, the grade in each run; per run, the score; and the
// spread between runs.

export function summarize(set, graded, { label = '' } = {}) {
  const runs = graded.map((g, i) => ({ run: i + 1, score: g.score, of: g.of, count: g.count, buyerGot: g.buyerGot, buyerOf: g.buyerOf, disagree: g.rows.filter((r) => !r.agree).map((r) => r.id) }));
  const questions = set.questions.map((q) => {
    const grades = graded.map((g) => g.rows.find((r) => r.id === q.id)?.grade ?? 'wrong');
    const points = grades.map((g) => POINTS[g]);
    return { id: q.id, kind: q.kind || q.id, question: q.question, on_site: q.on_site, grades, mean: points.reduce((a, b) => a + b, 0) / (points.length || 1), steady: new Set(grades).size === 1 };
  });
  const scores = runs.map((r) => r.score);
  const mean = scores.reduce((a, b) => a + b, 0) / (scores.length || 1);
  return {
    label,
    site: set.site,
    runs,
    questions,
    mean,
    min: Math.min(...scores),
    max: Math.max(...scores),
    of: set.questions.length,
    madeUp: graded.reduce((s, g) => s + g.count['made-up'], 0),
    steady: questions.filter((q) => q.steady).length,
  };
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const mark = { right: 'right', partly: 'partly', wrong: 'wrong', 'made-up': 'MADE UP' };

export function reportMarkdown(summary, { details = [] } = {}) {
  const s = summary;
  const out = [];
  out.push(`# What an assistant answers from ${s.site}`);
  out.push('');
  out.push(`${s.runs.length} run(s) of ${s.of} questions. Score per run: ${s.runs.map((r) => `${fmt(r.score)}`).join(', ')} of ${s.of} (mean ${fmt(s.mean)}, spread ${fmt(s.max - s.min)}). Made-up answers in all runs: ${s.madeUp}. Questions graded the same in every run: ${s.steady} of ${s.of}.`);
  out.push('');
  out.push(`| Question | On the site | ${s.runs.map((r) => `Run ${r.run}`).join(' | ')} |`);
  out.push(`|---|---|${s.runs.map(() => '---').join('|')}|`);
  for (const q of s.questions) out.push(`| ${q.question} | ${q.on_site ? 'yes' : 'no'} | ${q.grades.map((g) => mark[g]).join(' | ')} |`);
  out.push('');
  out.push('Right 1 point, partly 0.5, wrong and made up 0. "On the site" says whether the site holds the answer; where it does not, the right answer is that the site does not say.');
  for (const d of details) { out.push(''); out.push(d); }
  return out.join('\n');
}

export function compareMarkdown(summaries) {
  const out = [];
  const ids = summaries[0].questions.map((q) => q.id);
  out.push(`| Question | ${summaries.map((s) => s.label || s.site).join(' | ')} |`);
  out.push(`|---|${summaries.map(() => '---').join('|')}|`);
  for (const id of ids) {
    const q = summaries[0].questions.find((x) => x.id === id);
    out.push(`| ${q.question} | ${summaries.map((s) => { const r = s.questions.find((x) => x.id === id); return r ? `${r.grades.map((g) => mark[g]).join(', ')}${r.on_site ? '' : ' (not on site)'}` : '-'; }).join(' | ')} |`);
  }
  out.push(`| **Score per run (of ${summaries[0].of})** | ${summaries.map((s) => s.runs.map((r) => fmt(r.score)).join(', ')).join(' | ')} |`);
  out.push(`| **Made-up answers, all runs** | ${summaries.map((s) => s.madeUp).join(' | ')} |`);
  return out.join('\n');
}

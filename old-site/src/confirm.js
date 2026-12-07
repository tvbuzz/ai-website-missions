// The step between the old site and the brief: someone at the client's company answers each
// drafted fact, and only what they confirm or correct goes into the brief, as their word.
//
// answers: { <fact id>: "confirm" | "drop" | { correct: <the value as they give it> } }.
// A fact with no answer is left out, never taken as a yes. A line of proof they confirm becomes
// may_show "yes", with who confirmed it and when; one they want kept but not shown yet can be
// answered { correct: { ..., may_show: "confirm_first" } }.
import Ajv2020 from 'ajv/dist/2020.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assemble } from './facts.js';

const schema = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../core/schema/brief.schema.json', import.meta.url)), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addFormat('uri', (s) => { try { return Boolean(new URL(s)); } catch { return false; } });
ajv.addFormat('date', (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)));
ajv.addFormat('date-time', (s) => !Number.isNaN(Date.parse(s)));
ajv.addFormat('email', (s) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
const part = (name) => ajv.compile({ ...schema.properties[name], $defs: schema.$defs });

// Whether the drafted parts fit the brief's format, part by part, as they would stand in a brief.
export function checkParts(parts) {
  const problems = [];
  for (const name of ['company', 'offers', 'buying', 'proof']) {
    if (parts[name] === undefined) continue;
    const v = part(name);
    if (!v(parts[name])) problems.push(...v.errors.map((e) => `/${name}${e.instancePath}: ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`));
  }
  return problems;
}

export function confirmFacts(drafted, answers, { by, at = new Date().toISOString().slice(0, 10) } = {}) {
  if (!by) throw new Error('confirmFacts needs the stakeholder id of whoever answered (by).');
  const taken = [], corrected = [], dropped = [], open = [], unknown = [];
  const kept = [];
  const ids = new Set(drafted.facts.map((f) => f.id));
  for (const k of Object.keys(answers || {})) if (!ids.has(k)) unknown.push(k);
  for (const f of drafted.facts) {
    const a = answers?.[f.id];
    if (a === undefined || a === null) { open.push(f.id); continue; }
    if (a === 'drop') { dropped.push(f.id); continue; }
    let value = f.value;
    if (a === 'confirm') taken.push(f.id);
    else if (typeof a === 'object' && 'correct' in a) {
      value = typeof f.value === 'object' && f.value && !Array.isArray(f.value) && typeof a.correct === 'object' && !Array.isArray(a.correct) ? { ...f.value, ...a.correct } : a.correct;
      corrected.push(f.id);
    } else { open.push(f.id); continue; }
    // A line of proof that someone confirmed may be shown, unless they said otherwise.
    if (f.pointer === '/proof/-') {
      const { note: _n, ...rest } = value;
      value = { ...rest, may_show: value.may_show && value.may_show !== 'confirm_first' ? value.may_show : (typeof a === 'object' && a.correct?.may_show) || 'yes' };
      if (value.may_show === 'yes') Object.assign(value, { confirmed_by: by, confirmed_at: at });
      else value.note = `Confirmed by ${by} on ${at}, not yet to be shown.`;
    }
    kept.push({ ...f, value });
  }
  const parts = assemble(kept);
  // A prices block needs its line when prices are published; first steps keep their order.
  const problems = checkParts(parts);
  const sources = [];
  const seen = new Set();
  for (const f of kept) {
    const what = `${f.pointer.replace(/\/-$/, '')}: on the old site, ${corrected.includes(f.id) ? 'corrected' : 'confirmed'} by ${by} on ${at}`;
    const key = `${f.from.url} ${f.pointer}`;
    if (!seen.has(key)) { seen.add(key); sources.push({ url: f.from.url, what }); }
  }
  return { by, at, parts, sources, taken, corrected, dropped, open, unknown, problems };
}

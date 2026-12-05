// The brief's own rules ("must have", "must not"), tested on what was built.
// A rule passes when its check holds. Checks that need a browser (a CSS
// selector) are left for the check command; checks only a person can make are
// listed as such and never counted as passed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTags } from './util.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const here = path.dirname(fileURLToPath(import.meta.url));

// The marks a built page carries, for a rule's test to look for (core/schema/marks.json).
// A test that names a mark no block writes would pass or fail without testing anything.
export const MARKS = JSON.parse(fs.readFileSync(path.join(here, '..', 'schema', 'marks.json'), 'utf8'));
const WRITTEN = new Set(Object.keys(MARKS.marks));
const NEVER = new Set(Object.keys(MARKS.never));
export function marksIn(selector) {
  const names = [...new Set(String(selector ?? '').match(/\bdata-[a-z][a-z0-9-]*/g) || [])];
  return { names, unknown: names.filter((n) => !WRITTEN.has(n) && !NEVER.has(n)), never: names.filter((n) => NEVER.has(n)) };
}

// Where a rule must hold.
//
// The brief's optional "scope" line is read first, and is exact: every_page, home_page or
// any_page. Without it the place is read from the client's own words:
//   "on every page", "on all our pages", "on every screen", "everywhere", "site-wide",
//   "across the whole site"                                   -> every page;
//   "on the home page", "linked from the home page"           -> the home page;
//   anything else                                             -> somewhere on the site.
// Words can also name some pages only ("each page of the services section", "every page
// except the legal ones", "not needed on every page"). The build cannot tell which pages
// those are. Such a rule is never passed on a guess: it fails when the thing is nowhere,
// passes when it is on every page, and otherwise goes to a person.
//
// A "no" or "not" before the place does not make it some pages: "Say that we sell no
// equipment on every page" and "A phone number, not a form, on every page" mean every page.
// Only a "not" that belongs to the place itself does ("not on every page", "not needed everywhere").
const OWN = '(?:(?:the|our|its|their|your|these)\\s+)?';
const PAGES = '(?:web\\s?)?(?:pages?|screens?)';
const QUANT = `(?:every|each|all)\\s+(?:single\\s+)?(?:one\\s+)?(?:of\\s+)?${OWN}${PAGES}`;
const WHOLE_SITE = `(?:the|our|this)\\s+(?:(?:whole|entire)\\s+)?(?:web\\s?)?site`;
const ALL = new RegExp(`\\b${QUANT}\\b|\\beverywhere\\b|\\bsite[- ]?wide\\b|\\b(?:throughout|across)\\s+${WHOLE_SITE}\\b|\\b(?:of|on|over|in)\\s+(?:the|our|this)\\s+(?:whole|entire)\\s+(?:web\\s?)?site\\b`, 'i');
// "every page of the site" is every page; "every page of the services section" is not.
const NARROWED = new RegExp(`\\b${QUANT}\\s+(?:of|in|under|within|about|for|except|but|apart|other|that|which|where|with)\\b(?!\\s+${WHOLE_SITE}\\b)`, 'i');
const FILL = '(?:(?:be|is|it|have|need|needed|required|necessary|shown|show|appear|to|go|put|placed|repeated|repeat|wanted|there)\\s+){0,3}';
const NEGATED = new RegExp(`\\b(?:not|never|needn't|need\\s+not|isn't|aren't|doesn't|don't|shouldn't|no\\s+need(?:\\s+for\\s+it)?)\\s+${FILL}(?:(?:on|in|at|across|for)\\s+)?(?:every|each|all|everywhere|site[- ]?wide)\\b`, 'i');
const EXCEPT = /\b(?:except|apart\s+from|other\s+than|excluding|unless|but\s+not)\b/i;
const HOME_PAGE = '(?:the|our)\\s+(?:home\\s?page|front\\s+page)';
const HOME = new RegExp(`\\b(?:on|from|at\\s+the\\s+top\\s+of)\\s+${HOME_PAGE}\\b`, 'i');
const HOME_NEGATED = new RegExp(`\\b(?:not|never|no)\\s+(?:\\w+\\s+){0,2}(?:on|from)\\s+${HOME_PAGE}\\b|\\b${HOME_PAGE}\\s+(?:and|or|as\\s+well\\s+as)\\b`, 'i');
const FIELD = { every_page: 'every', home_page: 'home', any_page: 'any' };

// 'every', 'home', 'any', or 'some' when the words name some pages that cannot be told apart here.
export function pageScope(rule) {
  const asked = rule?.scope_asked ?? rule?.scope;
  if (FIELD[asked]) return FIELD[asked];
  const t = String(rule?.text ?? '');
  const all = ALL.test(t), home = HOME.test(t);
  if (all && home) return 'some';
  if (all) return NARROWED.test(t) || NEGATED.test(t) || EXCEPT.test(t) ? 'some' : 'every';
  if (home) return HOME_NEGATED.test(t) || EXCEPT.test(t) ? 'some' : 'home';
  return 'any';
}
export const scopeReadFrom = (rule) => (FIELD[rule?.scope_asked ?? rule?.scope] ? 'the brief\'s scope line' : 'the rule\'s words');
export const everyPage = (rule) => pageScope(rule) === 'every';

// The verdict on a rule that counts pages: `on` pages of `total` have the thing, and
// `home` says whether the home page is one of them.
export function countVerdict(rule, on, total, home) {
  const type = rule.check?.type ?? rule.check;
  const absent = type === 'element_absent' || type === 'text_absent';
  const scope = pageScope(rule);
  const from = scopeReadFrom(rule);
  const out = (result, scopeName, need) => ({ result, scope: scopeName, need, on, total });
  if (absent) {
    if (scope === 'home' && home !== undefined) return out(home ? 'fail' : 'pass', 'home_page', `must not be on the home page (${from})`);
    return out(on === 0 ? 'pass' : 'fail', 'no_page', 'must be on none');
  }
  if (scope === 'every') return out(on === total && total > 0 ? 'pass' : 'fail', 'every_page', `the rule says every page (${from})`);
  if (scope === 'home' && home !== undefined) return out(home ? 'pass' : 'fail', 'home_page', `the rule says the home page (${from}), and it is ${home ? 'there' : 'not there'}`);
  if (scope === 'some' || scope === 'home') {
    // Never a pass on a guess.
    const need = 'the rule\'s words name some pages only, which cannot be told apart here: a person checks where, or the brief gives the rule a scope line';
    if (on === 0) return out('fail', 'unsure', `${need}; it is on no page at all`);
    if (on === total) return out('pass', 'unsure', 'it is on every page, so wherever the rule means, it holds');
    return out('person', 'unsure', need);
  }
  return out(on > 0 ? 'pass' : 'fail', 'any_page', 'the rule asks for it somewhere on the site');
}

export function evaluateRules(brief, { theme, homeSections, pages }) {
  const counted = pages.filter((p) => p.kind !== 'notfound');
  const texts = () => counted.map((p) => ({ home: p.kind === 'home', text: stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')).toLowerCase() }));
  let all;
  const phrase = (rule, out) => {
    all ??= texts();
    const target = String(rule.check.target).toLowerCase();
    const has = all.filter((t) => t.text.includes(target));
    const v = countVerdict(rule, has.length, all.length, has.some((t) => t.home));
    return { ...out, result: v.result, scope: v.scope, detail: `"${rule.check.target}" is on ${v.on} of ${v.total} pages; ${v.need}` };
  };
  const run = (rule, list) => {
    const { type, target, value } = rule.check;
    const out = { id: rule.id, list, text: rule.text, check: type, target, ...(rule.scope ? { scope_asked: rule.scope } : {}) };
    const verdict = (ok, detail) => ({ ...out, result: ok ? 'pass' : 'fail', detail });
    switch (type) {
      case 'section_present': return verdict(homeSections.includes(target), `home sections: ${homeSections.join(', ')}`);
      case 'section_absent': return verdict(!homeSections.includes(target), `home sections: ${homeSections.join(', ')}`);
      case 'text_present':
      case 'text_absent': return phrase(rule, out);
      case 'setting_equals': return verdict(same(theme.settings[target], value), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'setting_in': return verdict([].concat(value).some((v) => same(theme.settings[target], v)), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'setting_not': return verdict(![].concat(value).some((v) => same(theme.settings[target], v)), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'element_present':
      case 'element_absent': {
        // A test that looks for a mark no block writes tests nothing: it would fail a site
        // that keeps the rule, or pass one that breaks it. It goes to a person, and says why.
        const { unknown, never } = marksIn(target);
        if (unknown.length) return { ...out, result: 'person', unknown_marks: unknown, detail: `the test looks for ${unknown.join(', ')}, which no building block writes (the marks a page carries are in core/schema/marks.json): it would test nothing, so a person checks this rule until its test names a mark that is written` };
        const note = never.length ? `; ${never.map((n) => `${n}: ${MARKS.never[n]}`).join(' ')}` : '';
        return { ...out, result: 'browser', detail: `needs a browser: the check command tests it${note}`, ...(never.length ? { by_construction: never } : {}) };
      }
      default: return { ...out, result: 'person', detail: 'only a person can check this' };
    }
  };
  return [...brief.must_haves.map((r) => run(r, 'must_have')), ...brief.must_nots.map((r) => run(r, 'must_not'))];
}

// Words the brief asks the copy to avoid. A warning, not a stop: the writer decides.
// An entry that is a sentence ("anything that sounds like a hard sell") is an instruction
// to a writer, not a word a program can look for: it is said once, and not searched.
const AS_WORDS = 4;
export function avoidedWords(brief, pages) {
  const given = brief.content.vocabulary?.avoid || [];
  const words = given.filter((w) => w.trim().split(/\s+/).length <= AS_WORDS);
  const hits = given.filter((w) => !words.includes(w)).map((w) => `the brief's words to avoid hold a sentence, not a word or a phrase ("${w.slice(0, 80)}"): no program can look for it, so a person reads the pages for it`);
  for (const p of pages) {
    const t = stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')).toLowerCase();
    for (const w of words) if (new RegExp(`(^|[^a-z])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(t)) hits.push(`${p.path} uses "${w}", which the brief asks to avoid`);
  }
  return hits;
}

// The brief's own rules ("must have", "must not"), tested on what was built.
// A rule passes when its check holds. Checks that need a browser (a CSS
// selector) are left for the check command; checks only a person can make are
// listed as such and never counted as passed.
import { stripTags } from './util.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Where a rule must hold. The brief's format has no field for it, so it is read from the
// client's own words: "on every page", "on all pages", "everywhere", "site-wide". A rule that
// says so must hold on every page, and one page is not enough. Any other rule holds when
// the thing is somewhere on the site.
//
// Words can also name some pages only ("each page of the services section", "every page except
// the legal ones", "not needed on every page"). The build cannot tell which pages those are, so
// such a rule is asked for somewhere on the site, and its detail says that a person checks where.
const ALL = /\b(?:every|each|all)\s+(?:single\s+)?(?:(?:of\s+)?the\s+)?pages?\b|\beverywhere\b|\bsite[- ]?wide\b|\b(?:throughout|across)\s+the\s+(?:whole\s+|entire\s+)?(?:web\s?)?site\b/i;
const PART = /\b(?:every|each|all)\s+(?:single\s+)?(?:(?:of\s+)?the\s+)?pages?\s+(?:of|in|under|within|about|for|except|but|apart|other|that|which|where|with)\b|\b(?:not|never|no|without|needn't|isn't|doesn't|don't)\b[^.;:]{0,40}\b(?:every|each|all|everywhere|site[- ]?wide)\b|\b(?:except|apart\s+from|other\s+than|excluding|unless)\b/i;
export function pageScope(rule) {
  const t = String(rule?.text ?? '');
  if (!ALL.test(t)) return 'any';
  return PART.test(t) ? 'some' : 'every';
}
export const everyPage = (rule) => pageScope(rule) === 'every';

// The verdict on a rule that counts pages: `on` pages of `total` have the thing.
export function countVerdict(rule, on, total) {
  const type = rule.check?.type ?? rule.check;
  const absent = type === 'element_absent' || type === 'text_absent';
  const scope = pageScope(rule);
  const all = !absent && scope === 'every';
  const ok = absent ? on === 0 : all ? on === total && total > 0 : on > 0;
  const need = absent ? 'must be on none' : all ? 'the rule says every page' : scope === 'some' ? 'the rule names some pages only, which cannot be told apart here: it is asked for somewhere on the site, and a person checks where' : 'the rule asks for it somewhere on the site';
  return { result: ok ? 'pass' : 'fail', scope: absent ? 'no_page' : all ? 'every_page' : 'any_page', need, on, total };
}

export function evaluateRules(brief, { theme, homeSections, pages }) {
  const texts = () => pages.filter((p) => p.kind !== 'notfound').map((p) => stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')).toLowerCase());
  let all;
  const phrase = (rule, out) => {
    all ??= texts();
    const target = String(rule.check.target).toLowerCase();
    const v = countVerdict(rule, all.filter((t) => t.includes(target)).length, all.length);
    return { ...out, result: v.result, scope: v.scope, detail: `"${rule.check.target}" is on ${v.on} of ${v.total} pages; ${v.need}` };
  };
  const run = (rule, list) => {
    const { type, target, value } = rule.check;
    const out = { id: rule.id, list, text: rule.text, check: type, target };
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
      case 'element_absent': return { ...out, text: rule.text, result: 'browser', detail: 'needs a browser: the check command tests it' };
      default: return { ...out, result: 'person', detail: 'only a person can check this' };
    }
  };
  return [...brief.must_haves.map((r) => run(r, 'must_have')), ...brief.must_nots.map((r) => run(r, 'must_not'))];
}

// Words the brief asks the copy to avoid. A warning, not a stop: the writer decides.
export function avoidedWords(brief, pages) {
  const words = brief.content.vocabulary?.avoid || [];
  const hits = [];
  for (const p of pages) {
    const t = stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')).toLowerCase();
    for (const w of words) if (new RegExp(`(^|[^a-z])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(t)) hits.push(`${p.path} uses "${w}", which the brief asks to avoid`);
  }
  return hits;
}

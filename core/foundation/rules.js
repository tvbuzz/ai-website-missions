// The brief's own rules ("must have", "must not"), tested on what was built.
// A rule passes when its check holds. Checks that need a browser (a CSS
// selector) are left for the check command; checks only a person can make are
// listed as such and never counted as passed.
import { stripTags } from './util.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function evaluateRules(brief, { theme, homeSections, pages }) {
  const text = () => pages.map((p) => stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' '))).join(' ').toLowerCase();
  let all;
  const run = (rule, list) => {
    const { type, target, value } = rule.check;
    const out = { id: rule.id, list, text: rule.text, check: type, target };
    const verdict = (ok, detail) => ({ ...out, result: ok ? 'pass' : 'fail', detail });
    switch (type) {
      case 'section_present': return verdict(homeSections.includes(target), `home sections: ${homeSections.join(', ')}`);
      case 'section_absent': return verdict(!homeSections.includes(target), `home sections: ${homeSections.join(', ')}`);
      case 'text_present': all ??= text(); return verdict(all.includes(String(target).toLowerCase()), `looked for "${target}" on every page`);
      case 'text_absent': all ??= text(); return verdict(!all.includes(String(target).toLowerCase()), `looked for "${target}" on every page`);
      case 'setting_equals': return verdict(same(theme.settings[target], value), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'setting_in': return verdict([].concat(value).some((v) => same(theme.settings[target], v)), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'setting_not': return verdict(![].concat(value).some((v) => same(theme.settings[target], v)), `${target} is ${JSON.stringify(theme.settings[target])}`);
      case 'element_present':
      case 'element_absent': return { ...out, result: 'browser', detail: 'needs a browser: the check command tests it' };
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

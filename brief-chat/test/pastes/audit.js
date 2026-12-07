// The check the paste tests lean on: every word-value in a brief must trace back to the words of
// the people it came from. It reads the whole brief, field by field, rather than a list of the
// places the tests expect, so a value invented anywhere is found.
import { unsupported } from '../../src/paste.js';
import { fold, dayInWords } from '../../src/text.js';
import { tasteLeaves } from '../../src/merge.js';

// Words the brief writes itself, never a person's: defaults and the notes it adds.
const OWN_WORDS = [/named without an address\.$/, /which is not a (full|public) web address\.$/];

// brief: a person's own brief or a merged one. words: { [person id]: all their words }.
// requireEvidence: every stated setting must carry quotes (a brief read only from a paste).
export function untraced(brief, words, { requireEvidence = false } = {}) {
  const all = Object.values(words).join('\n');
  const of = (by) => (by && words[by] != null ? words[by] : all);
  const problems = [];
  const check = (where, value, by) => {
    if (typeof value !== 'string' || !value.trim()) return;
    if (OWN_WORDS.some((re) => re.test(value))) return;
    const missing = unsupported(value, [of(by)]);
    if (missing.length) problems.push(`${where}: "${value}" holds ${missing.join(', ')}`);
  };
  const quoted = (where, q, by) => { if (!` ${fold(of(by))} `.includes(` ${fold(q)} `)) problems.push(`${where}: the quote "${q}" is not in their words`); };
  const own = brief.kind === 'individual' ? brief.stakeholders[0].id : null;

  check('company.name', brief.company.name, own);
  check('company.one_liner', brief.company.one_liner, own);
  brief.audience.forEach((a, i) => { check(`audience[${i}].label`, a.label, own); check(`audience[${i}].wants`, a.wants, own); check(`audience[${i}].worries`, a.worries, own); });
  if (!brief.goals.primary_action.note) check('goals.primary_action.label', brief.goals.primary_action.label, own);
  brief.offers.forEach((o, i) => { check(`offers[${i}].name`, o.name, own); check(`offers[${i}].one_liner`, o.one_liner, own); });
  brief.proof.forEach((p, i) => {
    check(`proof[${i}].text`, p.text, own);
    // A case study's writer and first day are theirs too: the day whole, in their words.
    if (p.author) { check(`proof[${i}].author.name`, p.author.name, own); check(`proof[${i}].author.job_title`, p.author.job_title, own); }
    if (p.published && !dayInWords(p.published, of(own))) problems.push(`proof[${i}].published: ${p.published} is not a day in their words`);
  });
  for (const side of ['liked', 'disliked']) {
    brief.references[side].forEach((r, i) => {
      const by = r.by || own;
      check(`references.${side}[${i}].name`, r.name, by);
      check(`references.${side}[${i}].description`, r.description, by);
      check(`references.${side}[${i}].not_this`, r.not_this, by);
      r.because.forEach((b, j) => check(`references.${side}[${i}].because[${j}]`, b.note, by));
    });
  }
  for (const k of ['keep', 'lose']) (brief.references.current_site?.[k] || []).forEach((x, i) => check(`references.current_site.${k}[${i}]`, x, own));
  for (const list of ['must_haves', 'must_nots']) brief[list].forEach((r, i) => check(`${list}[${i}]`, r.text, r.by?.length === 1 ? r.by[0] : own));
  brief.content.key_messages.forEach((m, i) => check(`content.key_messages[${i}]`, m, own));
  (brief.content.vocabulary?.avoid || []).forEach((w, i) => check(`content.vocabulary.avoid[${i}]`, w, own));
  for (const [p, n] of tasteLeaves(brief.taste)) {
    if (p === '/taste/imagery/avoid') (n.value || []).forEach((x, i) => check(`${p}[${i}]`, x, own || (n.by?.length === 1 ? n.by[0] : null)));
    if (brief.kind === 'individual' && n.state === 'stated') {
      if (requireEvidence && !n.evidence?.length) problems.push(`${p}: stated with no words of theirs behind it`);
      for (const q of n.evidence || []) quoted(p, q, own);
    }
  }
  return problems;
}

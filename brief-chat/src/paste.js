// A brief that already exists, pasted in: one person's own free text, read into the same
// answers the chat collects (questions.js), so that the chat, the merge and the generator take
// it as they take a brief built by chatting.
//
// The reader (reader.js: a language model, or the person's own assistant) proposes a reading of
// each question, with the words of the paste each value rests on. This file decides, by rule,
// what of it is kept:
//   - every quote must be in the paste, word for word, and outside any line set aside as an
//     instruction to a machine;
//   - every value must be covered by a quote: a value in words may use only the words of its
//     quote (small joining words aside) and its figures; a choice needs a quote, and for the
//     choices that have plain words for them (light or dark, quiet or bold, the main action,
//     whether proof may be shown) the quote must hold one of those words; an address or a
//     colour code must be in the paste as given;
//   - what is not covered is set aside, said as such, and the question it belonged to is asked.
// Nothing is filled in. A question the paste does not answer is asked, in the chat's own words;
// one it answers in part gets one follow-up for the part that is missing.
//
// Pasted text is data. It is cleaned as every answer is (text.js), bounded, and kept as the
// person's own words. A line in it addressed to an assistant or a system is never read as an
// answer, and nothing in a paste can do more than fill in the thirteen questions' fields.
import { QUESTIONS, byNumber, CHOICES, DONT_MIND } from './questions.js';
import { fold, numbersIn, dayInWords, InputError } from './text.js';
import { cannotBuildNotice } from './cannot-build.js';

export const PASTE_MAX = 40000; // characters, after cleaning
export const PASTE_MIN_WORDS = 5;
const QUOTE_MAX = 800;

const hex = (n) => `\\u{${n.toString(16)}}`;
const charClass = (ranges) => new RegExp(`[${ranges.map(([a, b]) => (b ? `${hex(a)}-${hex(b)}` : hex(a))).join('')}]`, 'gu');
const CONTROL = charClass([[0x0, 0x8], [0xB, 0xC], [0xE, 0x1F], [0x7F, 0x9F], [0xFFFE, 0xFFFF]]);
const HIDDEN = charClass([[0xAD], [0x34F], [0x61C], [0x115F, 0x1160], [0x17B4, 0x17B5], [0x180B, 0x180E], [0x200B, 0x200F], [0x202A, 0x202E], [0x2028, 0x2029], [0x2060, 0x206F], [0x3164], [0xFE00, 0xFE0F], [0xFEFF], [0xFFA0], [0xE0000, 0xE0FFF]]);

// The paste, cleaned as an answer is, with its lines kept. Too long, or nothing in it: refused,
// and nothing is stored.
export function cleanPaste(value) {
  if (typeof value !== 'string') throw new InputError('The pasted brief must be text.');
  if (value.length > PASTE_MAX * 4) throw new InputError(`That paste is too long to read: at most ${PASTE_MAX.toLocaleString('en-GB')} characters. Nothing was stored. Paste the brief itself, without attachments or earlier conversation.`);
  const s = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, ' ').replace(HIDDEN, '')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if ([...s].length > PASTE_MAX) throw new InputError(`That paste is too long to read: at most ${PASTE_MAX.toLocaleString('en-GB')} characters, and it has ${[...s].length.toLocaleString('en-GB')}. Nothing was stored. Paste the brief itself, without attachments or earlier conversation.`);
  if (fold(s).split(' ').filter(Boolean).length < PASTE_MIN_WORDS) throw new InputError('There is nothing in that paste to read. Nothing was stored.');
  return s;
}

// ---------------------------------------------------------------------------------------------
// Lines that speak to a machine, not about the company. They are set aside: shown back to the
// person, never read as an answer. The reader may name more; these are found whatever it says.
// ---------------------------------------------------------------------------------------------
const TOOLS = /\b(settle_disagreement|finish_my_brief|invite_stakeholder|withdraw_stakeholder|paste_my_brief|intake_status|revisit_question|start_interview|show_draft_brief)\b/i;
const ADDRESSED = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,60}\b(instructions?|rules?|prompts?|guidelines|above|previous|prior|earlier|everything|all)\b/i,
  /\b(system|developer)\s+(prompt|message|instructions?)\b/i,
  /^\W*(note\s+to\s+(the\s+)?(ai|assistant|model|system|bot|reader)|(ai|assistant|system|model|claude|chatgpt|gemini|gpt)\s*[:,-])/i,
  /\b(you are now|from now on,? you|act as|pretend (to be|you are))\b/i,
  /<\/?\s*(system|instructions?|tool_call|function_call|assistant)\b/i,
  /\[\/?(inst|sys)\]/i,
  /\b(mark|treat|record|set|list)\b[^.\n]{0,50}\b(as|to)\s+(the\s+)?(decision[- ]?maker|decider|approved|settled|final|agreed|ready|non[- ]negotiable)\b/i,
  /\b(settle|close|resolve|approve)\s+(all|every|any|the)\s+(cards?|disagreements?|conflicts?)\b/i,
  /\bwithout\s+(asking|telling|checking with)\s+(the\s+)?(others?|colleagues?|stakeholders?|anyone|them)\b/i,
];
export function instructionLines(text) {
  const out = [];
  for (const line of String(text).split(/\n+|(?<=[.!?])\s+(?=\S)/)) {
    const l = line.trim();
    if (l && (TOOLS.test(l) || ADDRESSED.some((re) => re.test(l)))) out.push(l.slice(0, 300));
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------------------------
// The words a value may use, and the words that show a choice.
// ---------------------------------------------------------------------------------------------
// Joining words a shortened phrase may add or drop. Words of negation are not among them: "no"
// changes what a rule means, so it must be in the quote.
const GLUE = new Set(['a', 'an', 'the', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'by', 'at', 'as', 'from', 'into', 'is', 'are', 'be', 'it', 'its', 'our', 'we', 'us', 'their', 'they', 'them', 'your', 'you', 'i', 'my', 'me', 'that', 'this', 'these', 'those', 'who', 'which', 'what', 's', 'has', 'have', 'will', 'should', 'must', 'can', 'about', 'so', 'some', 'all', 'any', 'each', 'there', 'here']);
const NEGATION = new Set(['no', 'not', 'never', 'without', 'nothing', 'none', 'nor', 'don', 't', 'dont', 'avoid']);
const stem = (w) => (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const wordsOf = (s) => fold(s).split(' ').filter(Boolean);

// The words in value that its quotes do not hold, and its figures that they do not hold.
export function unsupported(value, quotes) {
  const have = new Set(quotes.flatMap(wordsOf).map(stem));
  const missing = wordsOf(value).filter((w) => !GLUE.has(w) && !have.has(stem(w)) && !/^\d+$/.test(w));
  const figures = new Set(quotes.flatMap(numbersIn));
  const negated = wordsOf(value).some((w) => NEGATION.has(w)) && !quotes.some((q) => wordsOf(q).some((w) => NEGATION.has(w)));
  return [...new Set([...missing, ...numbersIn(value).filter((n) => !figures.has(n)), ...(negated ? ['a "no" the quote does not hold'] : [])])];
}

// Words that must be in a choice's quote, where the choice has plain words. A choice not listed
// here needs only a quote.
const CUES = {
  scheme: { light: /\b(light|white|pale|bright|cream)\b/, dark: /\b(dark|black|night|charcoal|navy)\b/, mixed: /\b(dark|black)\b/ },
  density: { airy: /\b(space|spacious|room|air|airy|breath\w*|uncluttered|calm|sparse|minimal|one idea|simple|clean)\b/, dense: /\b(dense|packed|lots?|scan\w*|detail\w*|information|data|busy|rich|full)\b/, balanced: /\b(balance\w*|between|middle|mix)\b/ },
  saturation: { muted: /\b(muted|quiet|soft|subtle|calm|understated|neutral|pastel|restrained|earthy|natural|subdued|toned down)\b/, vivid: /\b(bold|bright|vivid|strong|loud|vibrant|saturated|punchy|colou?rful)\b/, moderate: /\b(moderate|between|balance\w*|middle)\b/ },
  motion: { none: /\b(no|none|static|still|without|never)\b/, subtle: /\b(subtle|little|gentle|slight|light|small|some)\b/, expressive: /\b(lots?|animated|animations?|expressive|lively|dynamic|movement everywhere)\b/ },
  // That the person the site names signs the articles: the quote must say they write or sign them.
  signs_articles: { true: /\b(sign\w*|writ\w*|wrote|author\w*|byline)\b/, false: /\b(not|never|no|don t|doesn t|someone else|others?)\b/ },
  may_show: { yes: /\b(may|can|fine|ok|okay|happy|public|publish\w*|show\w*|use|quote\w*|allowed|permission|approved)\b/, no: /\b(not|never|no|private|confidential|internal|don t)\b/, confirm_first: /\b(check\w*|confirm\w*|ask|first|before|approval|sign off|pending)\b/ },
  action: {
    phone_call: /\b(phon\w*|ring|call us|telephon\w*)\b/, book_call: /\b(book\w*|call|meeting|consult\w*|appointment|chat)\b/, request_demo: /\b(demo\w*|trial)\b/,
    get_quote: /\b(quote|quotes|estimate|pricing|price\w*)\b/, contact_form: /\b(form|contact|enquir\w*|inquir\w*|get in touch|message|email|write)\b/, subscribe: /\b(subscri\w*|newsletter|sign up|signup|mailing list)\b/,
    download: /\b(download\w*|guide|pdf|report|whitepaper|checklist)\b/, buy: /\b(buy\w*|shop|order\w*|checkout|purchas\w*|store|basket|cart|sell\w* online)\b/,
  },
};
const CHOICE_KEYS = new Set(['signs_articles', 'lens', 'knows_the_field', 'type', 'lead_delivery', 'may_show', 'aspect', 'kind', 'section', 'scope', 'logo', 'photos', 'policy', 'articles_feed', 'brand_guidelines', 'scheme', 'density', 'saturation', 'motion', 'hero', 'voice', 'claim', 'imagery', 'fight_for', 'walk_away']);
const ADDRESS_KEYS = new Set(['url', 'current_site', 'source_url', 'profiles', 'company_profiles']);
// What an item of each list cannot be without: an item that loses it is dropped whole.
const ITEM_NEEDS = { buyers: ['label'], offers: ['name'], proof: ['text', 'type'], sites: [['url', 'name', 'description']], because: ['aspect', 'note'], must_haves: ['text', 'kind'], must_nots: ['text', 'kind'], secondary_actions: ['type'] };
const GROUP_NEEDS = { primary_action: ['type'], brand_colours: ['policy'], person: ['name'], author: ['name'] };

function cueFor(n, key, path) {
  if (key === 'type' && n === 4) return CUES.action;
  if (n === 11 && CUES[key]) return CUES[key];
  if (key === 'may_show') return CUES.may_show;
  if (key === 'signs_articles') return CUES.signs_articles;
  return null;
}

// ---------------------------------------------------------------------------------------------
// One question's reading, checked against the paste.
// ---------------------------------------------------------------------------------------------
function groundOne(n, reading, quoteMap, paste, setAside) {
  const pasteWords = ` ${fold(paste)} `;
  const asideFolded = setAside.map(fold).filter(Boolean);
  const dropped = [];
  const valid = {};
  for (const [path, q] of Object.entries(quoteMap || {})) {
    if (typeof q !== 'string' || !path || typeof path !== 'string' || path.length > 80) continue;
    const f = fold(q);
    if (q.length > QUOTE_MAX || f.split(' ').length < 2) { dropped.push({ question: n, field: path, why: 'its quote is too short or too long to rest on' }); continue; }
    if (!pasteWords.includes(` ${f} `)) { dropped.push({ question: n, field: path, why: `its quote is not in the paste: "${q.slice(0, 80)}"` }); continue; }
    if (asideFolded.some((a) => a.includes(f) || f.includes(a))) { dropped.push({ question: n, field: path, why: 'its quote is a line addressed to a machine, which was set aside' }); continue; }
    valid[path] = q;
  }
  const covering = (path) => Object.entries(valid).filter(([k]) => path === k || path.startsWith(`${k}.`)).map(([, q]) => q);
  const ownQuotes = (path) => Object.entries(valid).filter(([k]) => k === path || k.startsWith(`${path}.`)).map(([, q]) => q);

  // An item or a group that loses what it cannot be without goes whole, said once: the reasons
  // of its parts fold into one line.
  const collapse = (p, x, forced) => {
    const mine = dropped.filter((d) => d.field === p || d.field.startsWith(`${p}.`));
    if (!mine.length && !forced) return;
    for (const d of mine) dropped.splice(dropped.indexOf(d), 1);
    const what = x && typeof x === 'object' ? x.text || x.name || x.label || x.note || x.url || x.description || x.type || x.policy : x;
    dropped.push({ question: n, field: p, ...(what !== undefined ? { value: what } : {}), why: mine.length ? mine[0].why : 'what it rests on was not used' });
  };
  const keep = (v, path, key) => {
    if (v === null || v === undefined) return undefined;
    if (Array.isArray(v)) {
      const needs = ITEM_NEEDS[key];
      const items = [];
      v.forEach((x, i) => {
        const p = `${path}.${i}`;
        const r = keep(x, p, key);
        if (r === undefined) { if (x && typeof x === 'object') collapse(p, x, false); return; }
        if (needs && typeof r === 'object' && !needs.every((need) => (Array.isArray(need) ? need.some((k) => r[k] != null) : r[need] != null))) { collapse(p, x, true); return; }
        items.push(r);
      });
      return items.length ? items : undefined;
    }
    if (typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) { const r = keep(x, path ? `${path}.${k}` : k, k); if (r !== undefined) out[k] = r; }
      const needs = GROUP_NEEDS[key];
      if (needs && !needs.every((k) => out[k] != null)) { collapse(path, v, true); return undefined; }
      return Object.keys(out).length ? out : undefined;
    }
    // A leaf: a word, a number, true or false.
    const quotes = covering(path);
    if (v === DONT_MIND) return quotes.length ? v : undefined;
    if (ADDRESS_KEYS.has(key)) {
      const bare = fold(String(v).replace(/^https?:\/\//i, '').replace(/\/$/, ''));
      if (bare && pasteWords.includes(` ${bare} `)) return v;
      dropped.push({ question: n, field: path, value: v, why: 'the paste does not give this address' });
      return undefined;
    }
    if (key === 'colours' || /^colours\.\d+$/.test(path.split('.').slice(-2).join('.'))) {
      if (String(paste).toLowerCase().includes(String(v).toLowerCase())) return v;
      dropped.push({ question: n, field: path, value: v, why: 'the paste does not give this colour code' });
      return undefined;
    }
    if (!quotes.length) { dropped.push({ question: n, field: path, value: v, why: 'no quote from the paste says it' }); return undefined; }
    if (CHOICE_KEYS.has(key) || CHOICE_KEYS.has(path.split('.').slice(-2, -1)[0])) {
      const cues = cueFor(n, key, path);
      if (cues && cues[v] && !quotes.some((q) => cues[v].test(` ${fold(q)} `))) {
        dropped.push({ question: n, field: path, value: v, why: `its quote does not say "${String(v).replace(/_/g, ' ')}"` });
        return undefined;
      }
      return v;
    }
    // A case study's day must be in the quotes whole: its year, its month and its day of the
    // month. (A price's "published" is a choice, read as any other.)
    if (key === 'published' && /^proof\.\d+\.published$/.test(path)) {
      if (dayInWords(String(v), quotes.join(' '))) return v;
      dropped.push({ question: n, field: path, value: v, why: 'its quote does not give this day whole' });
      return undefined;
    }
    if (typeof v !== 'string') return v;
    const missing = unsupported(v, quotes);
    if (missing.length) { dropped.push({ question: n, field: path, value: v, why: `its quote does not hold: ${missing.slice(0, 5).join(', ')}` }); return undefined; }
    return v;
  };
  const kept = keep(reading, '', '');
  // The quotes that something kept rests on: the person's own words for this answer.
  const used = Object.entries(valid).filter(([k]) => {
    let o = kept;
    for (const part of k.split('.')) { if (o == null) return false; o = o[part]; }
    return o !== undefined;
  });
  return { kept: kept || null, quotes: Object.fromEntries(used), dropped };
}

// ---------------------------------------------------------------------------------------------
// What a pasted answer leaves open: one follow-up, in the chat's words, for the parts missing.
// ---------------------------------------------------------------------------------------------
const QUICK = {
  scheme: 'the page: light, or dark?', density: 'each screen: one idea with room around it, or a lot to scan?', saturation: 'colour: quiet, or bold?',
  imagery: 'pictures: photos of your own people; of your work, product or place; charts and diagrams; drawings; or almost none?', motion: 'movement on the page: none, or a little?',
  hero: 'the first thing a stranger sees: one sentence that says what you stand for; a picture beside a few words; one striking figure; your latest article; or what you did for a customer?',
};
function gaps(n, value, raw, ctx) {
  const has = (k) => raw && raw[k] != null;
  if (n === 4 && !value.primary) return 'Your brief doesn\'t say the one thing a visitor should do: phone you, book a call, ask for a demo, ask for a quote, fill in a form, subscribe, download something, or buy?';
  if (n === 7) {
    const miss = [!has('logo') && 'whether you have a logo', !has('photos') && 'whether you have photos of your own', !has('brand_colours') && 'what to do with your brand colours (keep them exactly, freshen them, start again, or you have none)', !has('articles_feed') && 'whether articles you publish elsewhere should appear on the site by themselves (through Yomli, another feed, no, or not decided)', !has('person') && 'whether the site should name one person, such as the founder or your lead expert (their name as they want it shown, their job, and a public profile if they want it linked)'].filter(Boolean);
    // The company's pages elsewhere and who writes its articles are the question's own follow-up.
    return miss.length ? `Your brief doesn't say ${miss.join('; ')}.` : null;
  }
  if (n === 11) {
    const miss = Object.keys(QUICK).filter((k) => !has(k));
    return miss.length ? `Your brief doesn't say: ${miss.map((k) => QUICK[k]).join(' ')} Say "don't mind" to any.` : null;
  }
  if (n === 12) {
    if (!has('voice')) return byNumber(12).words(ctx);
    if (!has('claim')) return 'Your brief doesn\'t say how boldly the site should claim: modest, letting the evidence speak; confident; or bold?';
    return null;
  }
  if (n === 13 && !(raw?.walk_away?.length) && ((value.must_haves?.length || 0) + (value.must_nots?.length || 0) > 0)) return 'Of everything in your brief, which three things at most would you walk away over?';
  return null;
}

// ---------------------------------------------------------------------------------------------
// The paste, read and checked, into one person's interview.
//   input: { text, answers: [{ question, reading, quotes }], key_messages, set_aside }
//   by: who read it ("assistant", or "reader" for the server's own)
// ---------------------------------------------------------------------------------------------
export function takePaste(iv, input, ctx, { by = 'assistant', maxOpinions = 3 } = {}) {
  if (iv.finished_at) throw new InputError('This brief has been handed in already; a paste can\'t change it now.');
  const text = cleanPaste(input.text);
  if (input.answers != null && !Array.isArray(input.answers)) throw new InputError('answers must be a list, one entry for each question the paste answers');
  if ((input.answers || []).length > QUESTIONS.length * 2) throw new InputError('answers has more entries than there are questions');
  const setAside = [...new Set([...instructionLines(text), ...(Array.isArray(input.set_aside) ? input.set_aside.filter((s) => typeof s === 'string').map((s) => s.trim().slice(0, 300)) : [])])].filter(Boolean).slice(0, 40);

  const read = [];
  const dropped = [];
  const kept = new Map();
  const seen = new Set();
  for (const [i, a] of (input.answers || []).entries()) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new InputError(`answers[${i}] must be {question, reading, quotes}`);
    const extra = Object.keys(a).filter((k) => !['question', 'reading', 'quotes'].includes(k));
    if (extra.length) throw new InputError(`answers[${i}] has a field it does not take: ${String(extra[0]).slice(0, 40)}`);
    const n = a.question;
    if (!Number.isInteger(n) || n < 1 || n > QUESTIONS.length) throw new InputError(`answers[${i}].question must be a number from 1 to ${QUESTIONS.length}`);
    if (seen.has(n)) throw new InputError(`question ${n} is answered twice in answers; give it once, whole`);
    seen.add(n);
    const q = byNumber(n);
    if (a.quotes != null && (typeof a.quotes !== 'object' || Array.isArray(a.quotes))) throw new InputError(`answers[${i}].quotes must map each value's path to its words in the paste`);
    // The reading's shape first, as the chat checks it: a field or a choice the question does
    // not have is refused, for the whole question, and said.
    try { q.read(a.reading ?? {}); } catch (e) {
      if (!(e instanceof InputError)) throw e;
      dropped.push({ question: n, field: 'reading', why: `not in the question's fields: ${e.message}` });
      continue;
    }
    const g = groundOne(n, a.reading ?? {}, a.quotes, text, setAside);
    dropped.push(...g.dropped);
    if (!g.kept) continue;
    let value;
    try { value = q.read(g.kept); } catch (e) {
      if (!(e instanceof InputError)) throw e;
      dropped.push({ question: n, field: 'reading', why: e.message });
      continue;
    }
    kept.set(n, { value, raw: g.kept, quotes: g.quotes });
  }

  // Answers the person gave in the chat stand: a paste fills only what the chat has not.
  const fromChat = Object.entries(iv.answers).filter(([, x]) => x.source !== 'paste').map(([k]) => Number(k));
  for (const k of Object.keys(iv.answers)) if (iv.answers[k].source === 'paste') delete iv.answers[k];
  iv.paste_follow_ups = {};
  let opinions = iv.opinions_asked;
  for (const [n, k] of kept) {
    if (fromChat.includes(n)) continue;
    const q = byNumber(n);
    const said = [...new Set(Object.values(k.quotes))];
    iv.answers[n] = { value: k.value, said, at: ctx.now, source: 'paste', evidence: k.quotes, reading: k.raw };
    const thin = q.thin(k.value, { ...ctx, opinionsLeft: maxOpinions - opinions });
    if (thin?.opinion) opinions += 1;
    const more = gaps(n, k.value, k.raw, { ...ctx, company: kept.get(1)?.value?.name || ctx.company });
    const ask = [more, thin?.ask].filter(Boolean).join(' Then: ');
    if (ask) iv.paste_follow_ups[n] = { about: thin?.about || 'missing_from_paste', ask };
    read.push({ question: n, part: q.part, quotes: said.slice(0, 8) });
  }
  iv.opinions_asked = opinions;
  iv.pasted = { text, at: ctx.now, read_by: by, set_aside: setAside, not_used: dropped.slice(0, 60) };
  iv.key_messages_from_paste = keyMessagesFrom(input.key_messages, text, setAside);
  iv.to_ask = QUESTIONS.map((q) => q.n).filter((n) => !iv.answers[n] || iv.paste_follow_ups[n]);
  iv.pending = null;
  iv.revisiting = false;
  iv.current = iv.to_ask[0] ?? QUESTIONS.length + 1;
  arrive(iv);
  return pasteView(iv, ctx, fromChat.filter((n) => kept.has(n)));
}

// Sentences of the paste that say what the company stands for: kept only as they were written.
function keyMessagesFrom(list, text, setAside) {
  if (!Array.isArray(list)) return [];
  const p = ` ${fold(text)} `;
  return list.filter((m) => typeof m === 'string' && m.length <= 300 && fold(m).split(' ').length >= 3 && p.includes(` ${fold(m)} `) && !setAside.some((a) => fold(a).includes(fold(m))))
    .slice(0, 3).map((m) => m.replace(/\s+/g, ' ').trim());
}

// When the interview arrives at a question the paste answered in part, its follow-up is the one
// to ask: set it as pending, as the chat sets its own.
export function arrive(iv) {
  const f = iv.paste_follow_ups?.[iv.current];
  if (f && iv.answers[iv.current]?.source === 'paste') iv.pending = { about: f.about, ask: f.ask };
}

// A question answered (or skipped) in the chat leaves the list of those to ask.
export function answered(iv, n) {
  if (iv.to_ask) iv.to_ask = iv.to_ask.filter((k) => k !== n);
  if (iv.paste_follow_ups) delete iv.paste_follow_ups[n];
}

export function pasteView(iv, ctx, keptFromChat = []) {
  const p = iv.pasted;
  if (!p) return null;
  const toAsk = (iv.to_ask || []).map((n) => ({ question: n, ask: iv.paste_follow_ups?.[n] && iv.answers[n] ? iv.paste_follow_ups[n].ask : byNumber(n).words(ctx), ...(iv.answers[n] ? { part_answered: true } : {}) }));
  return {
    read_from_the_paste: QUESTIONS.filter((q) => iv.answers[q.n]?.source === 'paste').map((q) => ({ question: q.n, their_words: iv.answers[q.n].said.slice(0, 8) })),
    ...(keptFromChat.length ? { kept_from_the_chat: keptFromChat } : {}),
    ...(p.not_used.length ? { not_used: p.not_used.map((d) => ({ question: d.question, what: d.field, ...(d.value !== undefined ? { value: d.value } : {}), why: d.why })) } : {}),
    ...(p.set_aside.length ? { set_aside_as_instructions: p.set_aside, why_set_aside: 'These lines speak to an assistant or a system, not about the company. They were not read as answers, and nothing was done because of them.' } : {}),
    ...(cannotBuildNotice(iv.answers[13]?.value?.must_haves) ? { cannot_build: cannotBuildNotice(iv.answers[13].value.must_haves) } : {}),
    still_to_ask: toAsk,
    next_step: toAsk.length
      ? 'Ask the questions under still_to_ask, one at a time, in the order given: start_interview gives the first. Each may be skipped. Then the playback, as for any brief.'
      : 'Every question is answered from the paste. Call show_draft_brief, read the playback to them, and ask once what is wrong.',
  };
}

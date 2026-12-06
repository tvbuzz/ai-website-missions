// The upper bound on reading between the lines: a reader that knows every phrase the writer can
// use, and reads each back to the value it was written for. No real assistant reads this well;
// it is here to show how much of the hidden taste words could carry at best, through the brief's
// own channel (at most six readings, each quoting the person).
import { PHRASES } from './words.js';
import { READABLE, keywordReadings } from './reader.js';

export function exactReadings(liked, open) {
  // What they said of sites they like, without what they said would feel wrong.
  const sentences = String(liked || '').split(/(?<=[.!?])\s+/).filter((x) => !/^With our name on it/i.test(x)).map((x) => x.replace(/^[^:]*:\s*/, ''));
  const found = [];
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    for (const [setting, values] of Object.entries(PHRASES)) {
      if (!READABLE.has(setting) || !open.has(setting)) continue;
      for (const [value, phrases] of Object.entries(values)) {
        for (const ph of phrases) {
          const at = lower.indexOf(ph.toLowerCase());
          if (at < 0) continue;
          // The quote is the phrase as they said it, or the whole sentence where the phrase is short.
          const quote = ph.split(/\s+/).length >= 3 ? sentence.slice(at, at + ph.length) : sentence.replace(/[.!?]+$/, '');
          found.push({ order: found.length, setting, value: /^\d+$/.test(value) ? Number(value) : value, because: quote });
        }
      }
    }
  }
  const out = new Map();
  for (const f of found) if (!out.has(f.setting)) out.set(f.setting, { setting: f.setting, value: f.value, because: f.because });
  return [...out.values()];
}

export const READERS = { keyword: keywordReadings, exact: exactReadings };

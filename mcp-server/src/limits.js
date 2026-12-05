// The limits a server is started with, each with the figure it has when
// nothing is said. bin/serve.js takes others as --limit <name>=<value>.
//
// The first five are those of the work process (see work.js), in which every
// text is read and every site built; the next two are refused before the
// Markdown library reads a text (see text.js); the last is checked after a
// build.
export const LIMITS = {
  'work-memory': { key: 'workMemoryMb', is: 128, least: 32, most: 8192, whole: true, unit: 'MB', what: 'the JavaScript heap one reading and building may use' },
  'work-stack': { key: 'workStackKb', is: 984, least: 256, most: 4096, whole: true, unit: 'KB', what: 'the call stack of one reading and building' },
  'work-seconds': { key: 'workSeconds', is: 15, least: 0.5, most: 600, unit: 's', what: 'how long one reading and building may take' },
  'work-at-once': { key: 'workAtOnce', is: 2, least: 1, most: 32, whole: true, unit: '', what: 'how many work processes run at the same time' },
  'work-waiting': { key: 'workWaiting', is: 8, least: 0, most: 1000, whole: true, unit: '', what: 'how many requests of one site may wait for their turn' },
  'table-cells': { key: 'tableCells', is: 10000, least: 1, most: 1e9, whole: true, unit: '', what: 'the cells of all tables in one text, columns times rows' },
  nesting: { key: 'nesting', is: 32, least: 1, most: 1e6, whole: true, unit: '', what: 'how deep one line of a text may be nested' },
  'built-size': { key: 'builtBytes', is: 16 * 1024 * 1024, least: 0.01, most: 4096, unit: 'MB', scale: 1024 * 1024, what: 'the pages and feeds one site may be built into' },
};

// The whole set as { workMemoryMb: 128, ... }, with what the caller gave in
// place of the defaults. A figure that is no number, or out of its range, is
// a mistake in how the server was started, and stops the start.
export function allLimits(given = {}) {
  const out = { ...given };
  for (const [name, l] of Object.entries(LIMITS)) {
    const v = given[l.key] ?? l.is;
    const shown = l.scale ? v / l.scale : v;
    if (typeof v !== 'number' || !Number.isFinite(v) || shown < l.least || shown > l.most || (l.whole && !Number.isInteger(v))) throw new Error(`The limit "${name}" must be ${l.whole ? 'a whole number' : 'a number'} from ${l.least} to ${l.most}${l.unit ? ` (${l.unit})` : ''}; it was given as ${JSON.stringify(shown)}.`);
    out[l.key] = v;
  }
  return out;
}

// --limit work-memory=96 --limit built-size=4, as { workMemoryMb: 96, builtBytes: 4194304 }.
export function limitsFromFlags(pairs = []) {
  const out = {};
  for (const pair of pairs) {
    const [name, value, ...rest] = String(pair).split('=');
    const l = LIMITS[name];
    if (!l || value === undefined || value.trim() === '' || rest.length) throw new Error(`--limit takes <name>=<number>, with one of these names: ${Object.keys(LIMITS).join(', ')}. It was given "${pair}".`);
    out[l.key] = Number(value) * (l.scale || 1);
  }
  allLimits(out);
  return out;
}

// One line a limit, for the start-up output and the read-me.
export function limitLines(limits) {
  const all = allLimits(limits);
  return Object.entries(LIMITS).map(([name, l]) => `${name}=${l.scale ? all[l.key] / l.scale : all[l.key]}${l.unit ? ` ${l.unit}` : ''} (${l.what})`);
}

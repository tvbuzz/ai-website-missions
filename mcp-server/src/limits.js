// The limits a server is started with, each with the figure it has when
// nothing is said. bin/serve.js takes others as --limit <name>=<value>.
//
// The first five are those of the work process (see work.js), in which every
// text is read and every site built; read-seconds holds one reading of one
// text inside it (text.js); the next two are refused before the Markdown
// library reads a text (text.js); built-size is checked after a build.
// The rest bound what one caller can make the server hold or write: requests
// as they arrive (server.js), sign-ins under way and assistants that are
// known (auth.js), the log (server.js), and the line of previews (tools.js).
// Why each figure is what it is: the read-me, "Limits on what one request
// and one caller cost".
const MB = 1024 * 1024;
export const LIMITS = {
  'work-memory': { key: 'workMemoryMb', is: 128, least: 32, most: 8192, whole: true, unit: 'MB', what: 'the JavaScript heap one reading and building may use' },
  'work-stack': { key: 'workStackKb', is: 984, least: 256, most: 4096, whole: true, unit: 'KB', what: 'the call stack of one reading and building' },
  'work-seconds': { key: 'workSeconds', is: 15, least: 0.5, most: 600, unit: 's', what: 'how long one reading and building may take' },
  'work-at-once': { key: 'workAtOnce', is: 2, least: 1, most: 32, whole: true, unit: '', what: 'how many work processes run at the same time' },
  'inbox-seconds': { key: 'inboxSeconds', is: 120, least: 1, most: 1800, unit: 's', what: 'how long one job of the Yomli inbox may take in its work process: writing the articles in, each tried in a build, and the build' },
  'work-waiting': { key: 'workWaiting', is: 8, least: 0, most: 1000, whole: true, unit: '', what: 'how many requests of one site may wait for their turn' },
  'read-seconds': { key: 'readSeconds', is: 2, least: 0.05, most: 600, unit: 's', what: 'how long the Markdown library may take to read one text' },
  'table-cells': { key: 'tableCells', is: 10000, least: 1, most: 1e9, whole: true, unit: '', what: 'the cells of all tables in one text, columns times rows' },
  nesting: { key: 'nesting', is: 32, least: 1, most: 1e6, whole: true, unit: '', what: 'how deep one line of a text may be nested' },
  'built-size': { key: 'builtBytes', is: 16 * MB, least: 0.01, most: 4096, unit: 'MB', scale: MB, what: 'the pages and feeds one site may be built into' },
  'request-seconds': { key: 'requestSeconds', is: 30, least: 1, most: 3600, unit: 's', what: 'how long one request may take to arrive, its body included' },
  'bodies-held': { key: 'bodiesHeld', is: 64 * MB, least: 1, most: 4096, unit: 'MB', scale: MB, what: 'the request bodies held at once while they arrive' },
  'bodies-unsigned': { key: 'bodiesUnsigned', is: 8 * MB, least: 0.1, most: 4096, unit: 'MB', scale: MB, what: 'of those, the most that callers with no sign-in may hold together; the rest is kept for signed-in callers' },
  connections: { key: 'connections', is: 1024, least: 1, most: 1e6, whole: true, unit: '', what: 'connections open at once' },
  'signin-per-minute': { key: 'signinPerMinute', is: 30, least: 1, most: 1e6, whole: true, unit: '', what: 'requests of a person\'s browser that begin or go on with a sign-in, from one address a minute' },
  'machine-per-minute': { key: 'machinePerMinute', is: 600, least: 1, most: 1e7, whole: true, unit: '', what: 'requests that register an assistant or ask for a token, from one address a minute (an assistant\'s servers speak for many people)' },
  'signins-pending': { key: 'signinsPending', is: 20000, least: 1, most: 1e7, whole: true, unit: '', what: 'sign-ins under way at once, over all addresses' },
  'mail-per-address': { key: 'mailPerAddress', is: 5, least: 1, most: 1000, whole: true, unit: '', what: 'sign-in codes mailed to one address an hour' },
  'mail-per-minute': { key: 'mailPerMinute', is: 60, least: 1, most: 1e6, whole: true, unit: '', what: 'sign-in codes the server is asked for a minute, mailed or not, to all addresses' },
  'signins-per-address': { key: 'signinsPerAddress', is: 20, least: 1, most: 1e6, whole: true, unit: '', what: 'sign-ins under way at once from one address' },
  'clients-unused': { key: 'clientsUnused', is: 1000, least: 1, most: 1e6, whole: true, unit: '', what: 'assistants kept on record that hold no grant' },
  'log-size': { key: 'logBytes', is: 16 * MB, least: 0.01, most: 65536, unit: 'MB', scale: MB, what: 'the log, before it is set aside as server.log.1 and begun anew' },
  'log-unsigned': { key: 'logUnsigned', is: 60, least: 0, most: 1e6, whole: true, unit: '', what: 'log lines a minute for requests with no sign-in, from one address' },
  'log-unsigned-all': { key: 'logUnsignedAll', is: 600, least: 0, most: 1e7, whole: true, unit: '', what: 'log lines a minute for requests with no sign-in, from all addresses' },
  'previews-waiting': { key: 'previewsWaiting', is: 8, least: 0, most: 1000, whole: true, unit: '', what: 'previews, of all sites together, that may wait for the check' },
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

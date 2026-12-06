// A draft to hand over as files.
//
// A built site opens through a server: every address starts at the site's root, and its form
// is sent to one. A client who gets a draft as a folder has neither. This makes that folder:
// every direction of one brief, built as a draft (so each unconfirmed fact carries its mark,
// and each page says which direction it is), with addresses that lead from file to file, the
// form switched off, no visit counted, and one cover page that lists the directions.
//
// Nothing here draws a page of the site. Each direction's pages are the build's own, changed
// in their addresses, their form and their scripts alone, so a change to the core reaches a
// handed-over draft at its next build. The cover is the one page written here, and it is read
// by the same rule on unconfirmed facts as every page of a build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSite, claimOutput, MARKER } from './build.js';
import { loadSite } from './foundation/load.js';
import { exitGate, sayFinds, WAYS_OUT } from './foundation/unconfirmed.js';
import { html, raw, BuildError } from './foundation/util.js';
import { S } from './foundation/strings.js';
import { directionsBuilt } from './theme/samples.js';

// Files a host reads and a folder on a disk has no use for.
const FOR_A_HOST = new Set(['_headers', '_redirects']);
// The scripts that send a form, ask before counting a visit or keep a visitor's campaign tags:
// none belongs in a folder of files.
const SCRIPT = /<script\b[^>]*\bsrc="\/assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js"[^>]*><\/script>\n?/g;
const SCRIPT_FILE = /^assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js$/;
const CONSENT_DATA = /<script type="application\/json" id="consent-config">[\s\S]*?<\/script>\n?/g;

// An address of the site, as the way from one of its files to another. `has` says whether
// the site wrote a file of that name. An address the site has no file for (the form's own,
// another host's) is left as it is.
function wayTo(address, fromFile, has, origin) {
  let given = address;
  if (origin && (given === origin || given.startsWith(`${origin}/`))) given = given.slice(origin.length) || '/';
  if (!given.startsWith('/') || given.startsWith('//')) return null;
  const [, p, , anchor = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(given);
  // An address that is not well formed, like one with a lone percent sign, names no file of
  // the site: it is left as it is, as the build left it.
  let file;
  try { file = decodeURI(p.endsWith('/') ? `${p}index.html` : p).slice(1); } catch { return null; }
  if (!has(file)) { if (has(`${file}/index.html`)) file = `${file}/index.html`; else return null; }
  // A file knows nothing of a query: what follows the question mark is left out.
  return `${encodeURI(path.posix.relative(path.posix.dirname(fromFile), file) || path.posix.basename(file))}${anchor}`;
}

// One page of a build, for a folder of files.
export function pageForDisk(pageHtml, file, has, origin) {
  const local = (address, own = false) => wayTo(address, file, has, own ? origin : null) ?? address;
  const withoutScripts = pageHtml.replace(SCRIPT, '').replace(CONSENT_DATA, '');
  // Addresses stand in tags. What a script block holds (the schema data) keeps the site's real addresses.
  const tags = withoutScripts.replace(/<(?!script\b|style\b)[a-zA-Z][^>]*>/g, (tag) => {
    const link = /^<a\b/i.test(tag);
    return tag
      .replace(/(?<![\w-])(href|src|poster)="([^"]*)"/g, (m, name, value) => `${name}="${local(value, link && name === 'href')}"`)
      .replace(/(?<![\w-])srcset="([^"]*)"/g, (m, set) => `srcset="${set.split(',').map((one) => { const [address, ...size] = one.trim().split(/\s+/); return [local(address), ...size].join(' '); }).join(', ')}"`);
  });
  // A form that would be sent to a server: its button is switched off, and it says so.
  return tags.replace(/<form\b[^>]*\bmethod="post"[^>]*>[\s\S]*?<\/form>/g, (form) => form
    .replace(/<button\b(?![^>]*\btype="button")(?![^>]*\sdisabled)([^>]*)>/g, '<button$1 disabled>')
    .replace(/<\/form>$/, `<p class="meta form-off">${S.formOff}</p></form>`));
}

function coverPage({ company, lang, notice, directions }) {
  return `<!doctype html>\n${html`<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${S.draftTitle}${company}</title>
<style>${raw('body{margin:0;font:1.0625rem/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#16181d;background:#f6f6f3}main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem 4rem}h1{font-size:2rem;line-height:1.15;margin:0 0 1rem}h2{font-size:1.3rem;line-height:1.25;margin:0 0 .4rem}p{margin:0 0 .7rem}ol,ul{margin:0;padding:0;list-style:none}.notice{padding:.6rem .9rem;background:#fff3c4;border:1px solid #d9b200;border-radius:.4rem}.direction{margin-top:1.25rem;padding:1.25rem;background:#fff;border:1px solid #d5d5cf;border-radius:.6rem}.direction a{display:inline-flex;align-items:center;min-height:2.75rem;padding:.3rem 1.1rem;background:#16181d;color:#fff;border-radius:.4rem;text-decoration:none;font-weight:600}.direction a:focus-visible,.direction a:hover{outline:3px solid #1d4ed8;outline-offset:3px}.meta{color:#4a4f57;font-size:.95rem}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.to-confirm{padding:0 .3em;background:#fff3c4;border:1px solid #d9b200;border-radius:.25em;font-size:.8em;white-space:nowrap}section{margin-top:2.25rem}section li{margin-bottom:.4rem;padding-left:1.1rem;position:relative}section li::before{content:"";position:absolute;left:0;top:.7em;width:.4rem;height:.4rem;border-radius:50%;background:#4a4f57}')}</style>
</head>
<body>
<main>
<h1>${company}: ${directions.length === 1 ? S.handoverTitleOne : html`${directions.length} ${S.handoverTitle}`}</h1>
<p class="notice">${notice}</p>
<p>${S.handoverLead}</p>
<ul>
${directions.map((d) => html`<li class="direction"><h2>${S.direction} ${d.nth}: ${d.name}</h2>
${d.idea ? html`<p>${d.idea}</p>` : ''}
<p class="meta">${d.pages} ${S.handoverPages}${d.marked ? html` · ${S.handoverMarked} ${d.marked} ${d.marked === 1 ? S.handoverPlace : S.handoverPlaces}` : ''}</p>
<p><a href="${d.id}/index.html">${S.handoverOpen}<span class="sr"> (${d.name})</span></a></p></li>`)}
</ul>
<section><h2>${S.handoverNotes}</h2>
<ul><li>${S.handoverSame}</li><li>${S.handoverOff}</li></ul></section>
</main>
</body>
</html>`}\n`;
}

// Fill a new folder beside `out`, then put it in the place of `out`. Until the last step the
// folder asked for is not touched; if filling fails, the new folder goes, and with it any
// folder above it that this run made.
function swapIn(out, fill) {
  const parent = path.dirname(out);
  const made = fs.mkdirSync(parent, { recursive: true });
  const name = path.basename(out);
  let next, old = null;
  try {
    next = fs.mkdtempSync(path.join(parent, `.${name}.new-`));
    fill(next);
    // The earlier folder steps aside into a folder of its own, and comes back if the new one cannot take its place.
    if (fs.existsSync(out)) { old = fs.mkdtempSync(path.join(parent, `.${name}.old-`)); fs.renameSync(out, path.join(old, name)); }
    try { fs.renameSync(next, out); } catch (e) { if (old) fs.renameSync(path.join(old, name), out); throw e; }
  } catch (e) {
    if (next) fs.rmSync(next, { recursive: true, force: true });
    if (old && !fs.existsSync(path.join(old, name))) fs.rmSync(old, { recursive: true, force: true });
    if (made) fs.rmSync(made, { recursive: true, force: true });
    throw e;
  }
  if (old) fs.rmSync(old, { recursive: true, force: true });
}

// Build every direction of a site as a draft, into one folder that opens from a disk.
//   siteDir     the site's folder
//   outDir      the folder to hand over: new, empty, or one an earlier run wrote
//   directions  the ids to build; by default every direction of the brief that its round of
//               sample first screens did not set aside (theme/samples.js)
export async function handOver({ siteDir, outDir, directions: wanted, quiet = false } = {}) {
  const input = loadSite(siteDir, { allowDraft: true });
  const all = input.brief.directions || [];
  const ids = [...new Set(wanted?.length ? wanted : directionsBuilt(input.brief).map((d) => d.id))];
  for (const id of ids) if (!all.some((d) => d.id === id)) throw new BuildError(`The brief has no direction "${id}" (it has: ${all.map((d) => d.id).join(', ') || 'none'})`);
  if (!ids.length) throw new BuildError('The brief names no direction to hand over');
  const out = claimOutput(outDir, input.dir);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-website-handover-'));
  try {
    const built = [];
    for (const id of ids) built.push(await buildSite({ siteDir, outDir: path.join(work, id), direction: id, draft: true, quiet: true }));

    // The cover: the company's name and each direction's own words, read by the rule on
    // unconfirmed facts like any page. In a draft a find is marked; what may not be shown at all stops.
    const first = built[0];
    // Directions are numbered among those that are built, unless one set aside is named.
    const shown = directionsBuilt(input.brief);
    const numbered = ids.every((id) => shown.some((d) => d.id === id)) ? shown : all;
    const cover = [{ file: 'index.html', html: coverPage({
      company: first.site.name, lang: first.site.language, notice: first.draftNotice,
      directions: built.map((b) => {
        const d = all.find((x) => x.id === b.theme.direction.id);
        return { id: d.id, nth: numbered.indexOf(d) + 1, name: d.name, idea: d.organising_idea, pages: b.pages.length, marked: b.manifest.unconfirmed.marked.reduce((n, m) => n + m.places, 0) };
      }),
    }) }];
    const gate = exitGate({ pages: cover, files: {}, facts: first.waiting, draft: true });
    if (gate.stops.length) throw new BuildError([...sayFinds(gate.stops).map((line) => `the cover page: ${line}`), WAYS_OUT]);

    // Whole or nothing: the folder is written new beside the one asked for, and takes its
    // place only once every file is in it. A run that fails leaves an earlier folder as it was.
    const result = [];
    swapIn(out, (next) => {
      const write = (rel, data) => { const f = path.join(next, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
      write(MARKER, 'Written by a build of the ai-website core, which empties this folder each time it builds.\n');
      write('index.html', cover[0].html);
      for (const b of built) {
        const id = b.theme.direction.id;
        const files = fs.readdirSync(b.pub, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(b.pub, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
        const kept = files.filter((f) => !FOR_A_HOST.has(f) && !SCRIPT_FILE.test(f));
        const has = (f) => kept.includes(f);
        const origin = new URL(b.pages[0].url).origin;
        for (const f of kept) {
          const data = fs.readFileSync(path.join(b.pub, f));
          write(path.join(id, f), /\.html?$/.test(f) ? pageForDisk(data.toString('utf8'), f, has, origin) : data);
        }
        result.push({ id, name: b.theme.direction.name, home: path.join(out, id, 'index.html'), pages: b.pages.length, first_screen: b.manifest.theme.structure.first_screen, warnings: b.warnings });
      }
    });
    if (!quiet) {
      console.log(`Handed over ${result.length} direction${result.length > 1 ? 's' : ''} of ${first.site.name} as drafts -> ${path.relative(process.cwd(), out) || out}`);
      console.log(`  open ${path.join(path.relative(process.cwd(), out) || out, 'index.html')} from the disk: it needs no server`);
    }
    return { out, cover: path.join(out, 'index.html'), directions: result };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

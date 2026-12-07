// One of the threads that draw a round's layout changes (previews.js): it builds the site from a
// brief it is handed, in a folder of its own, and says where the build put it. It reads and
// writes nothing but those two folders, and asks no host.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { buildSite } from '../core/build.js';

parentPort.on('message', async ({ id, siteDir, outDir, brief, direction }) => {
  try {
    fs.writeFileSync(path.join(siteDir, 'brief.json'), brief);
    const built = await buildSite({ siteDir, outDir, direction, draft: true, quiet: true });
    const home = built.manifest.pages.find((p) => p.kind === 'home');
    parentPort.postMessage({ id, ok: true, pub: built.pub, home: home.file, theme: { structure: built.manifest.theme.structure, settings: built.manifest.theme.settings } });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, why: Array.isArray(e.problems) && e.problems.length ? e.problems.join(' ') : String(e.message) });
  }
});

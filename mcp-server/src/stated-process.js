#!/usr/bin/env node
// Which entries of a site's own list of what is unconfirmed the client's
// cleared proof lines state whole, by the core's rule (statedByProof in
// core/foundation/unconfirmed.js), read in a process of its own: the core
// roll-out (rollout.js) runs it for its hold, so that nothing of the core
// loads in the server's process.
//
//   node src/stated-process.js < { "brief": ..., "settings": ... }
// Answers a JSON list of the entries' ids, [] where the core cannot read the
// brief and settings so (the check names what is wrong).
import { waitingFacts, statedByProof } from '../../core/foundation/unconfirmed.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const { brief, settings } = JSON.parse(input || '{}');
let ids = [];
try {
  const { facts, problems } = waitingFacts({ ...brief, proof: Array.isArray(brief?.proof) ? brief.proof : [] }, settings && typeof settings === 'object' ? settings : {});
  if (!problems.length) ids = facts.filter((f) => statedByProof(f)).map((f) => f.id);
} catch { ids = []; }
process.stdout.write(JSON.stringify(ids));

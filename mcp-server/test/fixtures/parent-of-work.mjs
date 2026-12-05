// For tests only. A process that stands for the server: it starts one work
// process whose job is done and which then never ends, and stays. The test
// ends this process without a word and looks at what becomes of the other.
//
//   node test/fixtures/parent-of-work.mjs <folder for the jobs>
import './work-faults.mjs';
import { createWork } from '../../src/work.js';

const work = createWork({ root: process.argv[2], limits: { workSeconds: 600 } });
work.run('north', { kind: 'note', note: '[test: never leave]' }).catch(() => {});
setInterval(() => {}, 1000);

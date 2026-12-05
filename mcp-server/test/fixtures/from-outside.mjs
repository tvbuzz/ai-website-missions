// Stands for whatever a host's NODE_OPTIONS loads into every Node process.
// A work process must never be given it: its limits and what it runs are set
// by the server's own command line and by nothing else. Should this file be
// loaded by one all the same, the process ends before its job, with no answer.
if (process.argv.some((a) => String(a).endsWith('work-process.js'))) process.exit(9);

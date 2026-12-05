// For tests only. Loaded into a server under test with `node --import`.
//
// On the signal SIGUSR2 it does, inside the server's process, the two things
// that end a Node process when nothing is prepared for them: it raises an
// error that nothing listens for, and it leaves a promise that nothing handles.
import { EventEmitter } from 'node:events';

process.on('SIGUSR2', () => {
  Promise.reject(new Error('a stray promise, made by the test'));
  new EventEmitter().emit('error', new Error('a stray error, made by the test'));
});

// For tests only. Loaded into a server under test with `node --import`.
//
// It gives that one process a name table of its own and takes away every way
// out of the machine, so that a test can ask the server to fetch from a host
// name whose address cannot be reached: on any machine, with or without a
// network, and with no special rights.
//
//   NO_ROUTE_NAMES   JSON, { "<host name>": "<address>" }
//
// A host name is found only in that table. A connection to this machine itself
// works as always. Every other connection fails in the very call that starts
// it, with the system's own "network is unreachable", which is what the system
// does when it has no route to an address. Each one is written to stderr as
//   no-route: refused <address>
// so that a test can see the server really tried.
import dns from 'node:dns';
import net from 'node:net';
import util from 'node:util';

const names = JSON.parse(process.env.NO_ROUTE_NAMES || '{}');

// Names: from the table, or not found. Nothing asks a real resolver.
if ((await import('node:dns/promises')).default !== dns.promises) throw new Error('no-route: this version of Node keeps its name lookups somewhere else');
dns.promises.lookup = async (host, options = {}) => {
  const address = names[String(host).toLowerCase()];
  if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host });
  const found = { address, family: net.isIPv6(address) ? 6 : 4 };
  return options.all ? [found] : found;
};

// Connections: the place where Node hands an address to the system.
const probe = new net.Socket();
probe.on('error', () => {});
probe.connect({ host: '127.0.0.1', port: 9 });
const tcp = probe._handle ? Object.getPrototypeOf(probe._handle) : null;
probe.destroy();
const unreachable = [...util.getSystemErrorMap()].find(([, [name]]) => name === 'ENETUNREACH')?.[0];
if (!tcp || typeof tcp.connect !== 'function' || typeof tcp.connect6 !== 'function' || !unreachable) throw new Error('no-route: this version of Node starts its connections somewhere else; the fixture cannot take the routes away');

const thisMachine = (address) => address === '::1' || /^127\./.test(address) || /^::ffff:127\./i.test(address);
for (const method of ['connect', 'connect6']) {
  const real = tcp[method];
  tcp[method] = function connect(req, address, port) {
    if (thisMachine(String(address))) return real.call(this, req, address, port);
    process.stderr.write(`no-route: refused ${address}\n`);
    return unreachable;
  };
}

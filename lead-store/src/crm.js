// Passing a lead on to a client's CRM goes through one interface. No CRM is built.
//
//   adapter = {
//     name: 'a-short-name',
//     async forward({ lead, site, settings, env, fetch }) -> { reference }
//   }
//
//   lead      one lead, as the export gives it (id, received_at, name, email, message,
//             offers, offers_unlisted, page, campaign, host, returning_visitor, announced_at)
//   site      { id, name, origin }
//   settings  what the site's settings hold under crm.settings: plain values only, such as
//             a pipeline's name. Never a key: an adapter reads its secret from `env`, the
//             Worker's own secret store, under a name that the settings may give
//   env       the Worker's bindings and secrets
//   fetch     how to call out
//
// It answers with the CRM's own reference for what it made, and throws a CrmError when it
// could not: `temporary: true` to be tried again later, false to give up.
//
// A site names its adapter in its settings (crm: { adapter, settings }). A lead is handed
// over once, after it is kept; the store tries again on a temporary fault, the same way as
// for mail. A lead that is deleted from the store is NOT deleted from a CRM that already
// has it: that is the client's own system, and the read-me says so.

export class CrmError extends Error {
  constructor(message, { temporary = true, code = '' } = {}) {
    super(message);
    this.name = 'CrmError';
    this.temporary = temporary;
    this.code = code;
  }
}

// The adapters a store knows, by name.
export function crmRegistry(adapters = []) {
  const byName = new Map();
  for (const a of adapters) {
    if (!a || !/^[a-z0-9-]{1,40}$/.test(String(a.name)) || typeof a.forward !== 'function') throw new Error('a CRM adapter needs a short name and a forward function');
    byName.set(a.name, a);
  }
  return { get: (name) => byName.get(name) || null, names: () => [...byName.keys()] };
}

// The stand-in that the tests read: it keeps what it was handed and calls nothing.
export function memoryCrm(name = 'stand-in') {
  const forwarded = [];
  const failures = [];
  return {
    name,
    forwarded,
    failNext(n = 1, { temporary = true } = {}) { for (let i = 0; i < n; i += 1) failures.push({ temporary }); },
    async forward({ lead, site, settings }) {
      const failure = failures.shift();
      if (failure) throw new CrmError('the stand-in was told to fail', { temporary: failure.temporary });
      forwarded.push({ lead, site, settings });
      return { reference: `stand-in-${forwarded.length}` };
    },
  };
}

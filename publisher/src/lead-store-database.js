// The lead store, for the step in store-token.js, reached where it keeps its
// data: its own database, through Cloudflare's interface, with the owner's
// Cloudflare key. Look a site up, add it, list its tokens, make a write token,
// withdraw one: the same five things as the store's admin interface
// (lead-store-admin.js), with the same answers, so that the step does not
// tell the two apart.
//
// WHY THIS WAY, AND NOT THE ADMIN INTERFACE. The store has no public address,
// and should keep none: whoever reaches its admin interface with the admin
// token opens every site's enquiries, so an address for it would be a second
// way into all of them, beside the Cloudflare account. The step needs
// Cloudflare's key in any case, to set the token on the site's Worker, and
// that key can already do all that the admin token can: it can replace the
// store's own code. So the step writes the few rows it needs with that key,
// and needs no other. No admin token is read, and the store can run with its
// admin interface closed (no ADMIN_TOKEN_SHA256 set). The readme ("Where the
// store's admin door answers") says what each other way would have cost.
//
// WHICH DATABASE. The one that the store's live version reads as "DB", as
// Cloudflare's own answer for that version lists it: not an id typed into a
// settings file, which could name a trial database or another account's. If
// the answer does not show it, or two versions are live with two databases,
// nothing is written. Read before anything else, by ready().
//
// THE STATEMENTS are the store's own (lead-store/src/direct.js), kept beside
// its tables, so that the store's tests see a change to either. They are read
// from this repository when the step first needs them, so that no other
// command of the publisher needs the store's folder.
//
// THE TOKEN is made here, by the store's own rule, and only its SHA-256 goes
// to the database. The token itself is handed to the caller and to nobody
// else: it is in no statement, no message and no answer of this module.
//
// What a refusal says. Cloudflare's refusal of a statement (a 4xx, 408 aside)
// says that the statement did nothing: one statement goes in a call, and a
// statement that fails changes nothing. A server error, an answer that broke
// off or did not come, or a yes whose rows cannot be read, leave open what
// was done. Like the admin interface's client, this one never says that a
// call is over in the store's own words (no "code"), so the step waits out
// its quiet time after any call that left that open.

import { createHash } from 'node:crypto';
import { CloudflareError } from './cloudflare-client.js';
import { LeadStoreError } from './lead-store-admin.js';

// The name under which the store's Worker reads its database
// (lead-store/wrangler.example.jsonc, lead-store/src/worker.js).
export const DATABASE_BINDING = 'DB';

const TOKEN_ID = /^[0-9a-f]{12}$/;
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

// The store's own statements, read from this repository once.
let statements = null;
async function storeStatements() {
  if (statements) return statements;
  try {
    statements = await import('../../lead-store/src/direct.js');
  } catch (error) {
    throw new LeadStoreError(`The lead store's own statements (lead-store/src/direct.js in this repository) could not be read, so nothing was asked of Cloudflare: ${error.message}`);
  }
  return statements;
}

// client: the Cloudflare client of the run (cloudflare-client.js).
// storeWorker: the name of the lead store's Worker, as the site's settings
// name it. makeToken: for the tests, the store's own rule otherwise.
export function createLeadStoreDatabase({ client, accountId, storeWorker, clock = () => new Date(), makeToken }) {
  let database = null;
  let mark = null;
  let direct = null;
  const now = () => Math.floor(clock().getTime() / 1000);

  // One statement. A refusal comes back as the store's client gives one, with
  // its status, and with no short word of the store's: Cloudflare answered,
  // not the store.
  async function run(statement, step, { once = false } = {}) {
    if (database === null) throw new LeadStoreError(`"${step}" was asked before the lead store's database was found, so nothing was sent`, { step });
    try {
      return await client.queryDatabase(database, { sql: statement.sql, params: statement.params }, { step, once });
    } catch (error) {
      if (error instanceof CloudflareError) throw new LeadStoreError(error.message, { status: error.status, step });
      throw error;
    }
  }

  // Finds the database that the store's live version reads. Nothing is
  // written before this has answered; each call below asks it first.
  async function ready() {
    if (database !== null) return;
    direct = await storeStatements();
    const step = "find the lead store's database";
    let live;
    try {
      live = await client.currentDeployment(storeWorker);
    } catch (error) {
      if (error instanceof CloudflareError) throw new LeadStoreError(`${error.message}. The lead store's database is found through its Worker "${storeWorker}", so nothing was written.`, { status: error.status, step });
      throw error;
    }
    const ids = (Array.isArray(live?.versions) ? live.versions : []).map((entry) => entry?.version_id).filter((id) => typeof id === 'string' && id !== '');
    if (ids.length === 0) {
      throw new LeadStoreError(`The lead store's Worker "${storeWorker}" has nothing live, as Cloudflare answers, so the database it reads cannot be told. Nothing was written.`, { step });
    }
    const found = new Set();
    for (const id of new Set(ids)) {
      let bindings;
      try {
        bindings = await client.versionBindings(storeWorker, id);
      } catch (error) {
        if (error instanceof CloudflareError) throw new LeadStoreError(`${error.message}. Nothing was written.`, { status: error.status, step });
        throw error;
      }
      if (bindings === null) {
        throw new LeadStoreError(
          `Cloudflare's answer for the live version of the lead store's Worker "${storeWorker}" lists no bindings, so the database it reads cannot be told. Nothing was written. The readme says what a first real run must show ("What only a real run can show").`,
          { step },
        );
      }
      const named = bindings.filter((binding) => binding.name === DATABASE_BINDING);
      if (named.length !== 1 || named[0].type !== 'd1' || named[0].database === null) {
        throw new LeadStoreError(
          `The live version of the Worker "${storeWorker}" reads no D1 database as "${DATABASE_BINDING}", as Cloudflare's answer lists its bindings, so it is not the lead store as this repository builds it, and nothing was written. Check "leadStore.service" in the site's settings.`,
          { step },
        );
      }
      found.add(named[0].database);
    }
    if (found.size !== 1) {
      throw new LeadStoreError(`The lead store's Worker "${storeWorker}" has ${ids.length} versions live, and they read ${found.size} different databases, so which one holds the sites cannot be told. Nothing was written.`, { step });
    }
    database = [...found][0];
    mark = sha256Hex(`d1\0${accountId}\0${database}`).slice(0, 12);
  }

  return {
    // A mark of which store a note was made at: the account and the
    // database, from which neither can be had. Null until ready().
    get mark() {
      return mark;
    },

    ready,

    // Whether the store knows the site.
    async getSite(site) {
      await ready();
      const rows = await run(direct.siteThere(site), 'look the site up at the lead store');
      return rows.length > 0 ? { there: true } : null;
    },

    // Adds a site that the store does not have, with its settings checked by
    // the store's own rule first: settings it would refuse are refused here,
    // in its words, before anything is sent. A site that is there by the
    // time the statement runs is left as it is: { added: false }. The
    // statement changes nothing when run twice, so it may be tried again.
    async putSite(site, settings) {
      await ready();
      const step = 'add the site to the lead store';
      const statement = direct.addSite(site, settings, now());
      if (!statement.ok) {
        throw new LeadStoreError(`The lead store would refuse the site's settings, so nothing was sent: ${Object.values(statement.errors).join(' ')}`, { status: 422, step });
      }
      const rows = await run(statement, step);
      return { added: rows.length > 0 };
    },

    // A site's tokens, as the admin interface lists them. An empty list for a
    // site that the store does not have.
    async listTokens(site) {
      await ready();
      const step = "list the site's tokens at the lead store";
      const rows = await run(direct.listTokens(site), step);
      return rows.map((row) => {
        if (!TOKEN_ID.test(String(row?.id ?? ''))) throw new LeadStoreError("The lead store's list of tokens holds an entry with no id", { step });
        return { id: row.id, scope: String(row.scope ?? ''), label: String(row.label ?? ''), revoked: row.revoked_at !== null && row.revoked_at !== undefined };
      });
    },

    // A write token for the site, made here by the store's own rule. Its hash
    // goes to the database in one statement, sent once. No row back means
    // that the store has no such site, and nothing was written. A row with
    // another id, or an answer whose rows cannot be read, leaves open what
    // was done, and nothing of the answer is repeated.
    async mintWriteToken(site, label) {
      await ready();
      const step = 'have the lead store make a write token';
      const made = await direct.newWriteToken(site, label, now(), makeToken ? { makeToken } : {});
      const rows = await run({ sql: made.sql, params: made.params }, step, { once: true });
      if (rows.length === 0) throw new LeadStoreError(`The lead store has no site "${site}", so no token was made`, { status: 404, step });
      if (rows.length !== 1 || rows[0]?.id !== made.id) {
        throw new LeadStoreError("Cloudflare's answer to the statement that adds the token does not name the token it added, so what it did is not known", { step });
      }
      return { token: made.token, id: made.id };
    },

    // Withdraws one token of a site. Answers false when the site has no such
    // token in use. Run twice, it changes nothing more, so it may be tried
    // again.
    async revokeToken(site, tokenId) {
      await ready();
      const step = 'withdraw a token at the lead store';
      if (!TOKEN_ID.test(String(tokenId))) throw new LeadStoreError('A token is withdrawn by its id, twelve hexadecimal characters', { step });
      const rows = await run(direct.withdrawToken(site, tokenId, now()), step);
      return rows.length > 0;
    },
  };
}

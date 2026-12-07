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
// from this repository when they are first needed, so that only the commands
// that reach the store (store-token, store-admin, and live's look at the
// site's offers) need the store's folder.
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
import { LeadStoreError, storeCertainlyRefused } from './lead-store-admin.js';

// The name under which the store's Worker reads its database
// (lead-store/wrangler.example.jsonc, lead-store/src/worker.js).
export const DATABASE_BINDING = 'DB';

// The secret that arms the store's admin interface. On Cloudflare it is left
// unset (lead-store/README.md, "The boundary"): a live version that lists it
// among its bindings is named in the step's log. The step does not need it,
// and does not refuse it: the store has no address, and whether to arm it
// for some other tool is the owner's choice.
export const ADMIN_SECRET = 'ADMIN_TOKEN_SHA256';

const TOKEN_ID = /^[0-9a-f]{12}$/;
// A D1 database's id, as Cloudflare gives it: 32 hexadecimal characters,
// with or without the dashes of a UUID. Anything else is not put into an
// address.
const DATABASE_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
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

// The store's database, found and reached: ready() finds it, run() sends one
// statement to it, and direct holds the store's own statements once ready()
// has answered. For the step below and for the owner's command for the
// store's other admin jobs (lead-store-jobs.js), so that both find the
// database the same way and send their statements the same way.
// client: the Cloudflare client of the run (cloudflare-client.js).
// storeWorker: the name of the lead store's Worker, as the site's settings
// name it.
export function openStoreDatabase({ client, accountId, storeWorker }) {
  let database = null;
  let mark = null;
  let direct = null;
  let notes = [];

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
    const spelled = new Map();
    let armed = false;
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
      if (!DATABASE_ID.test(named[0].database)) {
        throw new LeadStoreError(`The live version of the Worker "${storeWorker}" names its database "${DATABASE_BINDING}" by an id that is not a D1 database's id, as Cloudflare's answer lists it, so nothing was written.`, { step });
      }
      // One database written two ways (capitals, dashes) is one database.
      const key = named[0].database.toLowerCase().replace(/-/g, '');
      if (!spelled.has(key)) spelled.set(key, named[0].database);
      found.add(key);
      if (bindings.some((binding) => binding.name === ADMIN_SECRET)) armed = true;
    }
    if (found.size !== 1) {
      throw new LeadStoreError(`The lead store's Worker "${storeWorker}" has ${new Set(ids).size} versions live, and they read ${found.size} different databases, so which one holds the sites cannot be told. Nothing was written.`, { step });
    }
    const [key] = found;
    database = spelled.get(key);
    mark = sha256Hex(`d1\0${accountId}\0${key}`).slice(0, 12);
    notes = armed
      ? [
          `The lead store's live version holds ${ADMIN_SECRET} among its bindings, so its admin interface may answer whoever can reach it with the admin token. This step does not use it; on Cloudflare the store's read-me leaves it unset.`,
        ]
      : [];
  }

  return {
    ready,
    run,
    get mark() {
      return mark;
    },
    get notes() {
      return [...notes];
    },
    // The store's own statements (lead-store/src/direct.js); null until ready().
    get direct() {
      return direct;
    },
  };
}

// A site's offers as the store keeps them ({ key: { title, download_url? } }),
// read from its database as store-admin reads a site's settings; null for a
// site that the store does not have. For "live", which holds them to the
// version's own (offers.js). Reads, and writes nothing.
export async function readStoreOffers({ client, accountId, storeWorker, site }) {
  const db = openStoreDatabase({ client, accountId, storeWorker });
  await db.ready();
  const made = db.direct.siteSettings(site);
  const rows = await db.run(made.statements[0], "read the site's offers at the lead store");
  const found = made.shape([rows]);
  return found === null ? null : found.offers;
}

// makeToken: for the tests, the store's own rule otherwise.
export function createLeadStoreDatabase({ client, accountId, storeWorker, clock = () => new Date(), makeToken }) {
  const db = openStoreDatabase({ client, accountId, storeWorker });
  const { ready, run } = db;
  const now = () => Math.floor(clock().getTime() / 1000);

  return {
    // A mark of which store a note was made at: the account and the
    // database, from which neither can be had. Null until ready().
    get mark() {
      return db.mark;
    },

    // What the step should say of the store it found, once ready() has
    // answered: today only that its admin interface is armed.
    get notes() {
      return db.notes;
    },

    ready,

    // Whether the store knows the site.
    async getSite(site) {
      await ready();
      const rows = await run(db.direct.siteThere(site), 'look the site up at the lead store');
      return rows.length > 0 ? { there: true } : null;
    },

    // The site's offers as the store keeps them; null for a site that it
    // does not have.
    async siteOffers(site) {
      await ready();
      const made = db.direct.siteSettings(site);
      const rows = await run(made.statements[0], "read the site's offers at the lead store");
      return made.shape([rows])?.offers ?? null;
    },

    // Adds a site that the store does not have, with its settings checked by
    // the store's own rule first: settings it would refuse are refused here,
    // in its words, before anything is sent. A site that is there by the
    // time the statement runs is left as it is: { added: false }. The
    // statement changes nothing when run twice, so it may be tried again.
    async putSite(site, settings) {
      await ready();
      const step = 'add the site to the lead store';
      const statement = db.direct.addSite(site, settings, now());
      if (!statement.ok) {
        throw new LeadStoreError(`The lead store would refuse the site's settings, so nothing was sent: ${Object.values(statement.errors).join(' ')}`, { status: 422, step });
      }
      const rows = await run(statement, step);
      if (rows.length > 0) return { added: true };
      // No row: the site is there, or a deletion of a site of this id was
      // cut off and left its leads behind, which the statement will not
      // hand to a new site.
      const there = await run(db.direct.siteThere(site), 'look the site up at the lead store');
      if (there.length === 0) {
        throw new LeadStoreError(
          `The lead store still holds leads, notices or tokens of a site "${site}" that was being deleted, so the site was not added: they would become the new site's. Finish the deletion first ("publisher store-admin delete-site ${site} --confirm ${site}"), or give the new site another id.`,
          { status: 409, step },
        );
      }
      return { added: false };
    },

    // A site's tokens, as the admin interface lists them. An empty list for a
    // site that the store does not have.
    async listTokens(site) {
      await ready();
      const step = "list the site's tokens at the lead store";
      const rows = await run(db.direct.listTokens(site), step);
      return rows.map((row) => {
        if (!TOKEN_ID.test(String(row?.id ?? ''))) throw new LeadStoreError("The lead store's list of tokens holds an entry with no id", { step });
        return { id: row.id, scope: String(row.scope ?? ''), label: String(row.label ?? ''), revoked: row.revoked_at !== null && row.revoked_at !== undefined };
      });
    },

    // A write token for the site, made here by the store's own rule. Its hash
    // goes to the database in one statement, sent once. No row back means
    // that the store has no such site, and nothing was written; a refusal
    // means that the statement did nothing. Neither is taken on the answer
    // alone: the site's tokens are read first, and if this token is among
    // them after all, or they cannot be read, what was done is not known. A
    // row with another id, or an answer whose rows cannot be read, leaves it
    // open too, and nothing of the answer is repeated.
    async mintWriteToken(site, label) {
      await ready();
      const step = 'have the lead store make a write token';
      const made = await db.direct.newWriteToken(site, label, now(), makeToken ? { makeToken } : {});
      const notThere = async (answer) => {
        let listed;
        try {
          listed = await run(db.direct.listTokens(site), "list the site's tokens at the lead store");
        } catch (error) {
          if (error instanceof LeadStoreError) throw new LeadStoreError(`${answer}, and the store's list of tokens could not be read to see that the token is not there, so what was done is not known: ${error.message}`, { step });
          throw error;
        }
        if (listed.some((row) => row?.id === made.id)) throw new LeadStoreError(`${answer}, and yet the token is in the store's list of tokens, so what was done is not known`, { step });
      };
      let rows;
      try {
        rows = await run({ sql: made.sql, params: made.params }, step, { once: true });
      } catch (error) {
        if (storeCertainlyRefused(error)) await notThere(error.message);
        throw error;
      }
      if (rows.length === 0) {
        await notThere("Cloudflare's answer to the statement that adds the token names no row");
        throw new LeadStoreError(`The lead store has no site "${site}", so no token was made`, { status: 404, step });
      }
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
      const rows = await run(db.direct.withdrawToken(site, tokenId, now()), step);
      return rows.length > 0;
    },
  };
}

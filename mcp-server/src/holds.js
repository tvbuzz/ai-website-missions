// A pause on a site's changes, set from outside site control: the journey's conductor
// (../../journey) sets it when sign-up says the client may no longer edit (their payments
// finally failed), and lifts it when sign-up says they may again (the payment was settled).
//
// While a site is paused, the tools that change it refuse with the reason kept here, and the
// reading tools answer as before (tools.js); articles that Yomli hands in are written into the
// draft and not sent (inbox.js). The live site is left exactly as it is: nothing here takes
// it down. Site control does not ask sign-up itself: the pause is a row in its own database,
// so a client's tools answer the same whether or not sign-up can be reached at that moment.
//
// One row a site: the site is what a client pays for, and an account in site control can hold
// sites that two sign-ups paid for (the conductor's seeding, journey/src/conductor.js).
const SITE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_REASON = 600;

export function siteHolds(db, { now = () => Date.now() } = {}) {
  const clean = (reason) => String(reason ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_REASON);
  const check = (site) => { if (!SITE.test(String(site ?? ''))) throw new Error('A site id is lower-case letters, digits and hyphens'); return String(site); };
  return {
    // The pause on this site, { site, reason, since }, or null.
    async of(site) {
      if (!SITE.test(String(site ?? ''))) return null;
      return (await db.prepare('SELECT site, reason, since FROM edit_holds WHERE site = ?').bind(String(site)).first()) || null;
    },
    // Pauses the site's changes, or keeps its pause with the newer reason; `since` stays the
    // first moment. Answers true when the site was not paused before.
    async set(site, reason) {
      const why = clean(reason);
      if (!why) throw new Error('A pause on a site\'s changes needs its reason, in words the client reads');
      const before = await this.of(check(site));
      await db.prepare('INSERT INTO edit_holds (site, reason, since) VALUES (?, ?, ?) ON CONFLICT (site) DO UPDATE SET reason = excluded.reason')
        .bind(site, why, new Date(now()).toISOString()).run();
      return !before;
    },
    // Lifts the pause. Answers true when there was one.
    async clear(site) {
      const done = await db.prepare('DELETE FROM edit_holds WHERE site = ?').bind(check(site)).run();
      return done.meta.changes === 1;
    },
  };
}

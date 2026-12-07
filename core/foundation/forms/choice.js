// The visitor's choice, as the lead form goes by it: one question, asked the same way by every
// script of the form, and one field by which a form tells the form function the answer.
//
// What the form keeps about a visitor is two things: the campaign tags of the link that
// brought them (campaign.js) and, where a site's settings ask for it, the cookie that
// recognises a returning visitor (returning.js, lead-handler.js). For both, a visitor's no
// holds on every site, whatever the site's settings say:
//
//   a no    the visitor declined in the site's consent gate; or the browser sends Global
//           Privacy Control; or the page has a gate whose script did not run, so that it
//           cannot say that the visitor did not decline. Global Privacy Control is a no for
//           what the form keeps also where the visitor accepted in the gate.
//   a yes   the visitor accepted in the gate, and none of the above holds.
//   nothing the visitor has made no choice, or the site has no gate: there is nobody to say
//           yes or no to, and only Global Privacy Control can be a no.
//
// What a site does with "nothing" is the site's way. A site as it comes, with a gate, waits
// for the yes. A site whose settings say that it serves only places with no consent rule, and
// a site with no gate, go on unless there is a no.

// The form's hidden field that carries the choice to the form function, and the word that a
// form comes with on a site that does not wait for a yes. The page's script writes "yes" or
// "no" over it once the visitor has chosen. The function holds its own copy of both (it is
// one file with no imports); a test keeps the copies the same.
export const CHOICE_FIELD = 'consent';
export const UNASKED = 'unasked';

// Runs in the browser: the build writes this function, as it stands, into each script of the
// form that asks. It is asked anew each time, since the choice can change while a page is open.
export function said() {
  if (navigator.globalPrivacyControl === true) return 'no';
  if (!document.getElementById('consent-config')) return '';
  try { const choice = window.consentChoice(); return choice === 'yes' || choice === 'no' ? choice : ''; } catch { return 'no'; }
}

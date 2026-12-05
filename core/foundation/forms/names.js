// The two names that the form's markup and the form's function must agree on.
//
// They live here, and not as exports of lead-handler.js, because that file is also a
// site's whole Worker script, and the Workers runtime refuses a script whose entry file
// exports anything but functions and handlers (tried in Cloudflare's local runtime: a
// string export stops the script at start). The function holds its own copy of both, since
// it is one file with no imports; a test keeps the copies the same.

// The trap field's name. Neither it nor its label is a word a browser fills in by itself
// ("website", "company", "address", "url"): a filled trap drops the lead without a word,
// so a browser's autofill must never be what fills it.
export const TRAP_FIELD = 'hold_blank';
// The cookie that recognises a returning visitor. The "__Host-" prefix ties it to this
// one host over https.
export const VISITOR_COOKIE = '__Host-lv';

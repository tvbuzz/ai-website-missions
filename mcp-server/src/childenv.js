// The environment a process that this server starts gets: what a program
// needs to run on this machine, and nothing the server was given to keep.
// The server's own environment holds the Cloudflare key, the route's secret
// and the mail service's key; a work process reads clients' texts and builds
// their sites, and the check runs the site's own code in a browser, so
// neither gets any of them. A name not on this list is left out.
const PASSED = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TERM',
  'TMPDIR', 'TMP', 'TEMP',
  // Where Node finds a module installed for the whole machine (the check's
  // Playwright may be one), and the certificates it trusts: places, not keys.
  'NODE_PATH', 'NODE_EXTRA_CA_CERTS',
  // Where the browser for the check is installed, and the fonts it draws with.
  'PLAYWRIGHT_BROWSERS_PATH', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR',
  // Windows needs these to start a program at all.
  'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData',
];

export function childEnv(from = process.env, extra = {}) {
  const env = {};
  for (const name of Object.keys(from)) if (PASSED.includes(name) || /^LC_[A-Z]+$/.test(name)) env[name] = from[name];
  return { ...env, ...extra };
}

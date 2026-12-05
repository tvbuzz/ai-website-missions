// The entry file in the layout of Cloudflare Workers with static assets. The script
// itself lives in lead-handler.js, which is one file with no imports, so that it can
// also go up on its own where a host takes a single module.
import site from './lead-handler.js';

export default site;

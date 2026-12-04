// The shared core's public face.
export { buildSite, core } from './build.js';
export { defaultRegistry } from './foundation/jsonld/nodes/index.js';
export { createRegistry, ids, ref } from './foundation/jsonld/registry.js';
export { validateGraph, extractJsonLd } from './foundation/jsonld/validate.js';
export { resolveTheme, themeCss, effectiveSettings, directionsDistinct } from './theme/resolve.js';
export { handleLead, validateLead } from './foundation/forms/lead-handler.js';
export { decide, inEurope } from './foundation/consent/gate.js';
export { BuildError } from './foundation/util.js';

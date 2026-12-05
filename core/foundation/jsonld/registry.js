// The schema graph. Each page gets one graph; each node in it comes from one
// typed builder with a stable id; nodes point at each other by id.
//
// "Add it once": a new schema type is one new builder registered here. At the
// next build it is on every page it applies to, on every site.
import { BuildError } from '../util.js';

export const ids = (site) => ({
  org: `${site.origin}/#org`,
  site: `${site.origin}/#site`,
  team: `${site.origin}/#team`,
  blog: `${site.articles.url}#blog`,
  person: (id) => `${site.origin}/#person-${id}`,
  of: (page, part) => `${page.url}#${part}`,
});
export const ref = (id) => ({ '@id': id });

// Drop empty values, so a builder can list every property and let missing data fall away.
export function clean(v) {
  if (Array.isArray(v)) { const a = v.map(clean).filter((x) => x !== undefined); return a.length ? a : undefined; }
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) { const c = clean(x); if (c !== undefined) o[k] = c; }
    return Object.keys(o).length ? o : undefined;
  }
  return v === null || v === '' || v === undefined ? undefined : v;
}

export function createRegistry(initial = []) {
  const list = [];
  const api = {
    register(builder) {
      if (!builder?.name || typeof builder.build !== 'function') throw new Error('A node builder needs a name and a build function');
      if (list.some((b) => b.name === builder.name)) throw new Error(`A node builder named "${builder.name}" is already registered`);
      list.push(builder);
      return api;
    },
    clone: () => createRegistry(list),
    names: () => list.map((b) => b.name),
    graph(page, site) {
      const ctx = { page, site, id: ids(site), ref };
      const nodes = new Map();
      for (const b of list) {
        if (b.when && !b.when(page, site)) continue;
        for (const node of [].concat(b.build(ctx) ?? [])) {
          const n = clean(node);
          if (!n) continue;
          if (!n['@id'] || !n['@type']) throw new BuildError(`Node builder "${b.name}" returned a node without @id or @type on ${page.path}`);
          if (nodes.has(n['@id'])) throw new BuildError(`Two schema nodes share the id ${n['@id']} on ${page.path} (builder "${b.name}")`);
          nodes.set(n['@id'], n);
        }
      }
      return { '@context': 'https://schema.org', '@graph': [...nodes.values()] };
    },
  };
  initial.forEach((b) => api.register(b));
  return api;
}

// The runner's way to the go-live module (../../publisher): one site's build
// goes up as a new version, and that version is made live.
//
//   publish(site, { out, pub }, { message }) -> { version, unchanged? }
//   makeLive(site, version)
//
// Each site has its own settings for the go-live module and its own record
// folder; settingsFor(site, build) gives the settings (they are read against
// the build's folder, where its form handler is), stateDirFor(site) the folder.
// connect is the module's connectPublisher, wired to Cloudflare or, in the
// tests, to its local stand-in.
//
// In site control's container this is GoLivePublisher (its golive.js), which
// keeps each site's record in the file storage and holds a lease per site;
// its preview(site, version, buildDir) and makeLive(site, version) are these
// two calls. The join of the two branches wires one to the other.
import { checkSettings } from '../../publisher/src/index.js';

export function publisherGoLive({ settingsFor, stateDirFor, connect }) {
  const publishers = new Map();
  const open = async (site, build) => {
    const settings = await checkSettings(await settingsFor(site, build), { baseDir: build ? build.out : undefined, env: {} });
    return connect({ settings, stateDir: stateDirFor(site) });
  };
  return {
    async publish(site, build, { message = '' } = {}) {
      const publisher = await open(site, build);
      publishers.set(site, publisher);
      const up = await publisher.publish(build.pub, { message });
      return { version: up.version, ...(up.unchanged ? { unchanged: true } : {}), previewUrl: up.previewUrl ?? null };
    },
    async makeLive(site, version) {
      const publisher = publishers.get(site);
      if (!publisher) throw new Error(`No build of "${site}" went up in this run`);
      return publisher.makeLive(version);
    },
  };
}

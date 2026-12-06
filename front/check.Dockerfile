# A sketch of the check service's container image. NOT BUILT, NOT RUN: how
# Cloudflare's containers take an image rests on memory, and nothing was
# created there. Built from the repository's top folder.
#
# The generator's check opens every page in Chromium (about 490 MB while it
# runs), so the image is Playwright's own, with its browser; its version must
# be the one the check was tried with (1.63.0 here).
FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /app
COPY package.json package-lock.json ./
COPY core ./core
COPY bin ./bin
COPY mcp-server ./mcp-server
# What the check service imports beyond its own folder, by path: the check's
# own pages server and scores (bin/check.js), and the article inbox (the
# work process's jobs). test/containers.test.js holds this list to what the
# entry point reaches.
COPY check ./check
COPY inbox ./inbox
# The image has the browser, not the package that drives it: the top folder
# lists Playwright only as an optional peer, so npm ci leaves it out. It is
# added here, at the image's own version, without touching the lockfile; the
# check (bin/check.js) and the picture script ask for it with require().
RUN npm ci --omit=dev && npm install --no-save --omit=dev playwright@1.63.0 && cd mcp-server && npm ci --omit=dev
USER pwuser
EXPOSE 8788
# CHECK_SECRET comes from the environment; the folder is emptied at start.
CMD ["node", "mcp-server/bin/check-service.js", "--dir", "/tmp/check-service", "--port", "8788"]

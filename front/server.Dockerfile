# A sketch of the server's container image. NOT BUILT, NOT RUN: how
# Cloudflare's containers take an image rests on memory, and nothing was
# created there. Built from the repository's top folder.
#
# The server needs Node 22 and the generator (core/) beside it; it runs no
# browser (the check service does). It keeps nothing on its disk that it
# cannot rebuild from the database and the file storage.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY core ./core
COPY bin ./bin
COPY publisher ./publisher
COPY mcp-server ./mcp-server
# What the server imports beyond its own folder, by path: the article inbox,
# the check's own pages server and scores (bin/check.js), and the lead
# store's statements (publisher, at go-live). test/containers.test.js holds
# this list to what the entry point reaches.
COPY inbox ./inbox
COPY check ./check
COPY lead-store ./lead-store
RUN npm ci --omit=dev && cd mcp-server && npm ci --omit=dev
USER node
EXPOSE 8787
# --hosted reads its settings from the environment (mcp-server/src/hosted.js).
CMD ["node", "mcp-server/bin/supervise.js", "--", "node", "mcp-server/bin/serve.js", "--hosted", "--data", "/tmp/site-control", "--port", "8787"]

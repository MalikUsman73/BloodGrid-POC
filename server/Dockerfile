# Build from the repository root, because the API shares code with the web app (src/):
#   docker build -f server/Dockerfile -t bloodgrid-api .
#   docker run -p 8787:8787 --env-file server/.env bloodgrid-api
FROM node:22-alpine AS build
WORKDIR /app
# The shared code in src/ imports the web app's packages, so install those too.
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY server ./server
WORKDIR /app/server
RUN npm ci && npm run build

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
# The build is one self-contained file, so the image needs no node_modules.
COPY --from=build /app/server/dist/index.js ./index.js
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- "http://127.0.0.1:${PORT:-8787}/health" || exit 1
CMD ["node", "index.js"]

# syntax=docker/dockerfile:1
# One image for api, webhooks and worker (ADR 0002). Build context: repository root.

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci --ignore-scripts
COPY services/backend services/backend
RUN npm run build --workspace @acme-pay/backend

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci --workspace @acme-pay/backend --omit=dev --ignore-scripts

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
ENV NODE_ENV=production
# Pull in OS security fixes published after the base image was built. The
# running service only needs `node`, so the package managers that ship with the
# base image are removed, and their vulnerabilities with them.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY --from=deps /repo /repo
COPY --from=build /repo/services/backend/dist /repo/services/backend/dist
COPY services/backend/migrations /repo/services/backend/migrations
WORKDIR /repo/services/backend
USER node
EXPOSE 8080
CMD ["node", "dist/api/main.js"]

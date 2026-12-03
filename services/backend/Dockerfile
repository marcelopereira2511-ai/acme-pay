# syntax=docker/dockerfile:1
# One image for api, webhooks and worker (ADR 0002). Build context: repository root.

FROM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci --ignore-scripts
COPY services/backend services/backend
RUN npm run build --workspace @acme-pay/backend

FROM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci --workspace @acme-pay/backend --omit=dev --ignore-scripts

FROM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c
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

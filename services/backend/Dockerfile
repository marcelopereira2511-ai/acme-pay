# syntax=docker/dockerfile:1
# One image for api, webhooks and worker (ADR 0002). Build context: repository root.

FROM node:24-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci
COPY services/backend services/backend
RUN npm run build --workspace @acme-pay/backend

FROM node:24-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci --workspace @acme-pay/backend --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
COPY --from=deps /repo /repo
COPY --from=build /repo/services/backend/dist /repo/services/backend/dist
WORKDIR /repo/services/backend
USER node
EXPOSE 8080
CMD ["node", "dist/api/main.js"]

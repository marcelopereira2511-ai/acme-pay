# syntax=docker/dockerfile:1
# Build context: repository root.

FROM node:24-alpine AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/backend/package.json services/backend/
COPY services/web/package.json services/web/
RUN npm ci
COPY services/web services/web
RUN npm run build --workspace @acme-pay/web

FROM node:24-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /repo/services/web/.next/standalone ./
COPY --from=build /repo/services/web/.next/static ./services/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "services/web/server.js"]

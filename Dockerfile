# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile

FROM deps AS build
RUN pnpm build

FROM build AS web-build
RUN pnpm --filter @verqua/web build

FROM node:22-alpine AS api
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production
ENV VERQUA_HOST=0.0.0.0
ENV VERQUA_PORT=8790
ENV VERQUA_SQLITE_PATH=/app/data/verqua.sqlite
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps ./apps
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]
USER node
EXPOSE 8790
CMD ["node", "apps/api/dist/node.js"]

FROM node:22-alpine AS demo-search
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production
ENV DEMO_SEARCH_PORT=7801
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
USER node
EXPOSE 7801
CMD ["node", "packages/demo-search/dist/cli.js"]

FROM nginx:1.27-alpine AS web
ENV API_UPSTREAM=http://api:8790
COPY docker/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80

FROM node:22-alpine AS gateway
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production
ENV GATEWAY_PORT=8787
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps ./apps
COPY examples ./examples
USER node
EXPOSE 8787
CMD ["node", "apps/gateway/dist/cli.js"]

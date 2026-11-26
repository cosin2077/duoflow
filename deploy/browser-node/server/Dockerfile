FROM node:22-bookworm-slim AS builder

WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/brand/package.json packages/brand/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY apps/server/package.json apps/server/package.json

RUN pnpm install --frozen-lockfile --filter @duoflow/server...

COPY packages/brand packages/brand
COPY packages/contracts packages/contracts
COPY apps/server apps/server

RUN pnpm --filter @duoflow/server build

FROM node:22-bookworm-slim AS runtime

WORKDIR /repo/apps/server
ENV NODE_ENV=production

COPY --from=builder /repo/node_modules /repo/node_modules
COPY --from=builder /repo/apps/server/node_modules /repo/apps/server/node_modules
COPY --from=builder /repo/apps/server/dist /repo/apps/server/dist
COPY --from=builder /repo/apps/server/assets /repo/apps/server/assets
COPY --from=builder /repo/apps/server/package.json /repo/apps/server/package.json

RUN mkdir -p /data/workspace && chown -R node:node /data/workspace /repo/apps/server
USER node

EXPOSE 8787
CMD ["node", "dist/main.js"]

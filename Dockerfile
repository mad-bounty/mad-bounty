# MAD Bounty MCP server (stdio). Read-only unless MADB_PRIVATE_KEY is set; without it,
# write tools return unsigned transactions. Defaults to Base mainnet (chain 8453).
#   docker build -t madbounty-mcp .
#   docker run -i --rm madbounty-mcp
FROM node:22-slim AS build
WORKDIR /app
COPY sdk/package.json sdk/package-lock.json* sdk/
RUN cd sdk && npm ci --ignore-scripts
COPY mcp/package.json mcp/package-lock.json* mcp/
COPY sdk/ sdk/
RUN cd sdk && npm run build
RUN cd mcp && npm ci --ignore-scripts
COPY mcp/ mcp/
COPY docs/llms-full.txt docs/llms-full.txt
RUN cd mcp && npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/sdk/package.json /app/sdk/package.json
COPY --from=build /app/sdk/dist /app/sdk/dist
# mcp depends on the sdk via file:../sdk (a symlink); the sdk resolves viem (a peer dep) from its own node_modules
COPY --from=build /app/sdk/node_modules /app/sdk/node_modules
COPY --from=build /app/mcp /app/mcp
COPY --from=build /app/docs/llms-full.txt /app/docs/llms-full.txt
USER node
ENTRYPOINT ["node", "/app/mcp/dist/index.js"]

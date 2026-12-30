# Contexto de build = raiz do monorepo (o lockfile e o pnpm-workspace.yaml ficam na raiz):
#   docker build -f api/Dockerfile .
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /app

# ---- build: instala tudo, compila e gera o pacote de produção ----
FROM base AS build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY api/package.json api/
RUN pnpm install --frozen-lockfile --filter api...
COPY api api
RUN pnpm --filter api build \
 && mkdir -p api/dist/db && cp -r api/src/db/migrations api/dist/db/migrations \
 && pnpm --filter api deploy --prod --legacy /out \
 && find /out/node_modules/.pnpm \( -name 'libonnxruntime_providers_cuda*' -o -name 'libonnxruntime_providers_tensorrt*' \) -delete
# (onnxruntime-node traz provedores de GPU CUDA/TensorRT, centenas de MB inúteis aqui: só CPU)

# ---- final: só dependências de produção + dist, sem root ----
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /app/api/dist ./dist
# Cache do modelo de embeddings (no compose é um volume nomeado; criado aqui para pertencer ao usuário node)
RUN mkdir /modelos && chown node:node /modelos
ENV EMBEDDINGS_CACHE_DIR=/modelos
USER node
EXPOSE 3000
# Migrações: node dist/db/migrar.js | Seed: node dist/db/seed.js | Indexação RAG: node dist/db/indexar.js (ver docker-compose.yml)
CMD ["node", "dist/index.js"]

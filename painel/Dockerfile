# Contexto de build = raiz do monorepo (o lockfile e o pnpm-workspace.yaml ficam nela):
#   docker build -f painel/Dockerfile .
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /app

# ---- build: instala, compila e gera a saída standalone ----
FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY painel/package.json painel/
RUN pnpm install --frozen-lockfile --filter painel...
COPY painel painel
# A API falsa de desenvolvimento nunca vai para a imagem
RUN rm -rf painel/dev
RUN pnpm --filter painel build

# ---- final: só o servidor standalone, sem root ----
FROM node:24-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3001 \
    HOSTNAME=0.0.0.0
WORKDIR /app
# O standalone mantém a estrutura do monorepo (outputFileTracingRoot = raiz): server.js fica em painel/
COPY --from=build --chown=node:node /app/painel/.next/standalone ./
COPY --from=build --chown=node:node /app/painel/.next/static ./painel/.next/static
COPY --from=build --chown=node:node /app/painel/public ./painel/public
USER node
EXPOSE 3001
# Rota leve /saude: não depende da API nem de sessão (usada pelo Compose via healthcheck da imagem)
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# API_URL (padrão http://localhost:3000) é lido em tempo de execução pelo proxy /api/*
CMD ["node", "painel/server.js"]

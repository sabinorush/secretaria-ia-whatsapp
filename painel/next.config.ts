import type { NextConfig } from 'next';
import path from 'node:path';

const producao = process.env.NODE_ENV === 'production';

/**
 * Cabeçalhos de segurança do Next. HSTS e afins ficam com o Caddy (TLS termina lá).
 * A CSP precisa de 'unsafe-inline' em script/style porque o App Router injeta scripts inline de hidratação
 * (sem nonce por requisição); em compensação restringe origens, frames, formulários e <base>.
 * Em desenvolvimento a CSP não é enviada (o HMR usa eval).
 */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const config: NextConfig = {
  // Saída enxuta para o Docker (server.js + dependências mínimas)
  output: 'standalone',
  // Raiz do monorepo, para o trace do standalone enxergar o node_modules do pnpm
  outputFileTracingRoot: path.join(import.meta.dirname, '..'),
  // Sem X-Powered-By
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          ...(producao ? [{ key: 'Content-Security-Policy', value: csp }] : []),
        ],
      },
    ];
  },
  // O proxy /api/* para a API é um route handler (src/app/api/[...caminho]/route.ts),
  // porque o `rewrites` pode reter o stream do SSE.
};

export default config;

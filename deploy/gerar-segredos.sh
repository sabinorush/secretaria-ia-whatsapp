#!/usr/bin/env bash
# Imprime segredos fortes no formato do .env, para colar em .env (nada é gravado em arquivo).
set -euo pipefail

gerar() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; echo
  fi
}

echo "# Cole no .env (gerado em $(date -u +%Y-%m-%dT%H:%M:%SZ))"
echo "POSTGRES_PASSWORD=$(gerar 24)"
echo "INTERNAL_TOKEN=$(gerar 32)"
echo "SESSAO_SEGREDO=$(gerar 32)"
echo "ADMIN_SENHA=$(gerar 12)"

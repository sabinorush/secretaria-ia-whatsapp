#!/usr/bin/env bash
# Restaura um backup (.sql.gz) feito pelo serviço "backup".
#   deploy/restaurar-backup.sh backups/clinica-20261011-030000.sql.gz            restaura no banco de PRODUÇÃO
#   deploy/restaurar-backup.sh backups/clinica-...sql.gz clinica_teste           restaura num banco SEPARADO (teste)
# No banco de produção: para api/agent/painel, apaga e recria o banco, restaura e sobe de novo (pede confirmação).
# Variáveis: ARQ_ENV (padrão .env), COMPOSE_ARQS (padrão -f docker-compose.prod.yml), CONFIRMAR=sim (sem perguntar).
set -euo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[ $# -ge 1 ] || { echo "Uso: $0 <arquivo.sql.gz> [banco_destino]" >&2; exit 1; }
ARQUIVO="$1"; DESTINO="${2:-}"
[ -f "$ARQUIVO" ] || { echo "ERRO: arquivo não encontrado: $ARQUIVO" >&2; exit 1; }
gzip -t "$ARQUIVO" || { echo "ERRO: arquivo gzip corrompido." >&2; exit 1; }

ARQ_ENV="${ARQ_ENV:-.env}"
valor() { grep -E "^$1=" "$ARQ_ENV" | tail -n1 | cut -d= -f2- || true; }
PGUSER_="$(valor POSTGRES_USER)"; PGUSER_="${PGUSER_:-clinica}"
PGDB_="$(valor POSTGRES_DB)"; PGDB_="${PGDB_:-clinica}"

ARQS=(${COMPOSE_ARQS:--f docker-compose.prod.yml})
DC=(docker compose "${ARQS[@]}" --env-file "$ARQ_ENV")
psql_() { "${DC[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -q -U "$PGUSER_" "$@"; }

if [ -n "$DESTINO" ]; then
  [ "$DESTINO" != "$PGDB_" ] || { echo "ERRO: para restaurar no banco de produção, omita o segundo argumento." >&2; exit 1; }
  echo "==> Restaurando em banco separado: $DESTINO"
  psql_ -d postgres -c "DROP DATABASE IF EXISTS \"$DESTINO\"" -c "CREATE DATABASE \"$DESTINO\""
  zcat "$ARQUIVO" | psql_ -d "$DESTINO" -o /dev/null
  echo "Pronto. Confira com: ${DC[*]} exec postgres psql -U $PGUSER_ -d $DESTINO -c '\\dt'"
  echo "Remova quando acabar: ${DC[*]} exec postgres psql -U $PGUSER_ -d postgres -c 'DROP DATABASE \"$DESTINO\"'"
  exit 0
fi

echo "ATENÇÃO: isto APAGA o banco '$PGDB_' de produção e o substitui por $ARQUIVO."
if [ "${CONFIRMAR:-}" != "sim" ]; then
  read -r -p "Digite 'restaurar' para continuar: " r
  [ "$r" = "restaurar" ] || { echo "Cancelado."; exit 1; }
fi

echo "==> Parando api, agent e painel"
"${DC[@]}" stop caddy painel agent api backup
echo "==> Recriando o banco"
psql_ -d postgres -c "DROP DATABASE IF EXISTS \"$PGDB_\" WITH (FORCE)" -c "CREATE DATABASE \"$PGDB_\""
echo "==> Restaurando"
zcat "$ARQUIVO" | psql_ -d "$PGDB_" -o /dev/null
echo "==> Subindo os serviços de novo"
"${DC[@]}" up -d --no-build
echo "Restauração concluída."

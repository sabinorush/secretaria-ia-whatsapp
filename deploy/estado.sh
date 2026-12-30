#!/usr/bin/env bash
# Resumo rápido do estado da produção: serviços, disco, memória e últimos erros dos logs.
set -euo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

ARQS=(-f docker-compose.prod.yml)
if grep -qE '^GOOGLE_CREDENCIAIS_ARQUIVO_HOST=.+' .env 2>/dev/null; then ARQS+=(-f docker-compose.prod.google.yml); fi
DC=(docker compose "${ARQS[@]}")

echo "== Serviços =="; "${DC[@]}" ps -a
echo; echo "== Disco =="; df -h / | tail -n +1
docker system df 2>/dev/null || true
echo; echo "== Memória =="; free -h
echo; echo "== Uso por container =="; docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' $("${DC[@]}" ps -q) 2>/dev/null || true
echo; echo "== Backups =="; ls -lh "${BACKUP_DIR:-./backups}" 2>/dev/null | tail -n 5 || true
echo; echo "== Últimos erros (200 linhas por serviço) =="
for s in api agent painel caddy postgres redis backup; do
  saida="$("${DC[@]}" logs --tail 200 "$s" 2>&1 | grep -iE 'error|erro|fatal|exception|traceback' | tail -n 5 || true)"
  [ -z "$saida" ] || { echo "-- $s --"; echo "$saida"; }
done

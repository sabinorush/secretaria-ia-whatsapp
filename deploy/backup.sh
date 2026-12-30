#!/bin/bash
# Roda dentro do container "backup": pg_dump diário compactado em /backups, com retenção.
set -euo pipefail

RETENCAO="${BACKUP_RETENCAO_DIAS:-7}"
INTERVALO_S=86400

fazer_backup() {
  local destino="/backups/clinica-$(date -u +%Y%m%d-%H%M%S).sql.gz"
  # --clean --if-exists: o dump recria os objetos ao restaurar; --no-owner evita depender do papel de origem
  if pg_dump --clean --if-exists --no-owner "$PGDATABASE" | gzip -9 > "$destino.tmp"; then
    mv "$destino.tmp" "$destino"
    echo "[backup] ok: $destino ($(du -h "$destino" | cut -f1))"
  else
    rm -f "$destino.tmp"
    echo "[backup] FALHOU" >&2
  fi
  # Retenção: apaga dumps mais velhos que $RETENCAO dias
  find /backups -maxdepth 1 -name 'clinica-*.sql.gz' -mtime "+$RETENCAO" -print -delete | sed 's/^/[backup] removido: /'
}

mkdir -p /backups
until pg_isready -q; do sleep 2; done

# Se o último backup tem menos de 20 h (reinício do container), espera o restante do ciclo em vez de duplicar.
ultimo="$(find /backups -maxdepth 1 -name 'clinica-*.sql.gz' -mmin -1200 | head -n1 || true)"
if [ -z "$ultimo" ]; then
  fazer_backup
fi

while true; do
  sleep "$INTERVALO_S"
  fazer_backup
done

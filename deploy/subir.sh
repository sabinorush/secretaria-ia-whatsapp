#!/usr/bin/env bash
# Sobe (ou atualiza) a pilha de produção. Rode na VPS, em /opt/clinica-case/app (reexecutável).
#   deploy/subir.sh              constrói as imagens na VPS e sobe
#   SEM_BUILD=1 deploy/subir.sh  usa imagens já carregadas (enviar.ps1 -ConstruirLocal)
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"

ARQ_ENV="${ARQ_ENV:-.env}"
OBRIGATORIAS=(POSTGRES_PASSWORD INTERNAL_TOKEN SESSAO_SEGREDO ADMIN_EMAIL ADMIN_SENHA DOMINIO)

erro() { echo "ERRO: $*" >&2; exit 1; }

[ -f "$ARQ_ENV" ] || erro "arquivo $ARQ_ENV não existe. Crie com: cp .env.producao.example .env e preencha (segredos: deploy/gerar-segredos.sh)."

# Lê um valor do .env sem imprimi-lo
valor() { grep -E "^$1=" "$ARQ_ENV" | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//" || true; }

faltando=()
for v in "${OBRIGATORIAS[@]}"; do
  [ -n "$(valor "$v")" ] || faltando+=("$v")
done
[ ${#faltando[@]} -eq 0 ] || erro "variáveis obrigatórias vazias ou ausentes no $ARQ_ENV: ${faltando[*]}"

[ "$(valor SESSAO_SEGREDO | wc -c)" -ge 33 ] || erro "SESSAO_SEGREDO precisa ter 32+ caracteres."
if [ "$(valor ADMIN_SENHA)" = "demo1234" ] || [ "$(valor ADMIN_SENHA)" = "troque-esta-senha" ]; then
  erro "ADMIN_SENHA ainda é um valor de exemplo. Gere uma senha forte (deploy/gerar-segredos.sh)."
fi
if [ -z "$(valor CLAUDE_CODE_OAUTH_TOKEN)" ] && [ -z "$(valor ANTHROPIC_API_KEY)" ]; then
  echo "AVISO: nem CLAUDE_CODE_OAUTH_TOKEN nem ANTHROPIC_API_KEY definidos: o agente não vai conseguir responder."
fi
if [ -n "$(valor CLAUDE_CODE_OAUTH_TOKEN)" ] && [ -n "$(valor ANTHROPIC_API_KEY)" ]; then
  echo "AVISO: os dois (token de assinatura e ANTHROPIC_API_KEY) estão definidos; a API key tem precedência e cobra créditos."
fi

ARQS=(-f docker-compose.prod.yml)
if [ -n "$(valor GOOGLE_CREDENCIAIS_ARQUIVO_HOST)" ]; then
  [ -f "$(valor GOOGLE_CREDENCIAIS_ARQUIVO_HOST)" ] || erro "GOOGLE_CREDENCIAIS_ARQUIVO_HOST aponta para um arquivo que não existe."
  ARQS+=(-f docker-compose.prod.google.yml)
  echo "Google Agenda: ativado (override docker-compose.prod.google.yml)."
fi

# E-mail do ACME (opcional): o Caddyfile importa este arquivo se ele existir
mkdir -p deploy/conf.d
rm -f deploy/conf.d/acme-email.caddy
if [ -n "$(valor ACME_EMAIL)" ]; then
  printf '\temail %s\n' "$(valor ACME_EMAIL)" > deploy/conf.d/acme-email.caddy
fi

# Pasta de backups no host
BACKUP_DIR_VAL="$(valor BACKUP_DIR)"; mkdir -p "${BACKUP_DIR_VAL:-./backups}"

DC=(docker compose "${ARQS[@]}" --env-file "$ARQ_ENV")

"${DC[@]}" config -q || erro "docker compose config falhou (veja a mensagem acima)."

if [ "${SEM_BUILD:-0}" = "1" ]; then
  echo "==> Usando imagens já carregadas (SEM_BUILD=1)"
else
  echo "==> Construindo imagens (a 1a vez leva vários minutos e pede ~2 GB de RAM livre)"
  "${DC[@]}" build
fi

echo "==> Subindo a pilha"
if ! "${DC[@]}" up -d --remove-orphans; then
  echo "Falha ao subir. Estado e logs:" >&2
  "${DC[@]}" ps -a >&2 || true
  for s in migrate seed indexar api; do
    "${DC[@]}" logs --tail 30 "$s" >&2 2>&1 || true
  done
  exit 1
fi

echo "==> Esperando api e painel ficarem saudáveis (até 5 min)"
limite=$((SECONDS + 300))
while true; do
  ok=1
  for s in api painel caddy; do
    cid="$("${DC[@]}" ps -q "$s")"
    estado="$([ -n "$cid" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" || echo ausente)"
    [ "$estado" = "healthy" ] || ok=0
  done
  [ $ok -eq 1 ] && break
  if [ $SECONDS -ge $limite ]; then
    echo "Tempo esgotado. Estado e logs dos serviços:" >&2
    "${DC[@]}" ps -a >&2 || true
    for s in migrate seed indexar api painel caddy agent; do
      echo "----- logs de $s -----" >&2
      "${DC[@]}" logs --tail 40 "$s" >&2 2>&1 || true
    done
    exit 1
  fi
  sleep 5
done

echo
"${DC[@]}" ps
echo
echo "Pronto. Painel: https://$(valor DOMINIO)"
echo "Webhook da Meta: https://$(valor DOMINIO)/webhook"

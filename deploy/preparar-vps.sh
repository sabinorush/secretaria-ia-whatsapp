#!/usr/bin/env bash
# Prepara uma VPS Ubuntu/Debian nova para o projeto. Idempotente. Rode como root:
#   bash preparar-vps.sh
# Só mexe no que é deste projeto: Docker (se faltar), /opt/clinica-case, UFW (22/80/443) e swap (se pouca RAM).
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "ERRO: rode como root (ou com sudo)." >&2; exit 1; }
[ -r /etc/os-release ] && . /etc/os-release
case "${ID:-}" in ubuntu|debian) ;; *) echo "ERRO: só Ubuntu/Debian (detectado: ${ID:-desconhecido})." >&2; exit 1 ;; esac

# 1. Portas 80/443 já em uso por outra coisa? Para sem derrubar nada.
#    (Containers deste projeto, se já existirem, são aceitos: reexecutar o script é seguro.)
porta_ocupada() {
  ss -H -ltnp "sport = :$1" 2>/dev/null
}
for p in 80 443; do
  uso="$(porta_ocupada "$p" || true)"
  if [ -n "$uso" ]; then
    if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -E "^clinica-prod-caddy.*:$p->" >/dev/null; then
      continue
    fi
    echo "ERRO: a porta $p já está em uso:" >&2
    echo "$uso" >&2
    echo "Outro serviço (Dokploy/Traefik, nginx, Apache, outro projeto Docker...) ocupa a porta. Nada foi alterado." >&2
    echo "Libere a porta ou use outra máquina; este deploy precisa de 80 e 443 para o Caddy emitir o certificado." >&2
    exit 1
  fi
done
echo "Portas 80 e 443 livres."

export DEBIAN_FRONTEND=noninteractive

# 2. Docker Engine + plugin compose (repositório oficial), se faltar
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "Docker e plugin compose já instalados: $(docker --version)"
else
  echo "==> Instalando Docker Engine pelo repositório oficial"
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  if [ ! -s /etc/apt/keyrings/docker.asc ]; then
    curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
  fi
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
fi

# 3. Pasta do projeto
install -d -m 0755 /opt/clinica-case /opt/clinica-case/app
echo "Pasta /opt/clinica-case pronta."

# 4. Firewall: libera o 22 ANTES de habilitar
if ! command -v ufw >/dev/null 2>&1; then
  apt-get install -y ufw
fi
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
if ufw status | grep -q "Status: active"; then
  echo "UFW já ativo."
else
  ufw --force enable
fi
ufw status verbose | head -n 12
echo "Aviso: portas publicadas pelo Docker contornam o UFW; por isso o compose só publica 80/443 (Caddy)."

# 5. Swap de 2 GB se a máquina tem pouca RAM (< 6 GB) e nenhum swap
ram_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
if [ "$ram_mb" -lt 6000 ] && [ "$(swapon --show --noheadings | wc -l)" -eq 0 ]; then
  echo "==> Criando swap de 2 GB (RAM: ${ram_mb} MB)"
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
else
  echo "Swap: nada a fazer (RAM ${ram_mb} MB, swap já existente ou RAM suficiente)."
fi

echo
echo "VPS pronta. Próximo passo: na sua máquina, rode deploy/enviar.ps1 -Servidor <ip>."

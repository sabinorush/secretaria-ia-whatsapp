FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1

# O wheel do claude-agent-sdk já embute o binário do Claude Code (CLI) para Linux:
# não é preciso instalar Node.js nem @anthropic-ai/claude-code.

WORKDIR /app
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip install .

RUN useradd --create-home --uid 1000 agente
USER agente

# Diretório de trabalho do agente (cwd vazio + CLAUDE_CONFIG_DIR dedicado), gravável pelo usuário.
ENV AGENTE_WORKDIR=/home/agente/agente-bot

CMD ["python", "-m", "agente.worker"]

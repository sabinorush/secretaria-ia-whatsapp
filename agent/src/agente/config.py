"""Configuração do worker por variáveis de ambiente."""

import tempfile
from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Configuracao(BaseSettings):
    # Em dev lê o .env da raiz do repositório (rodando de dentro de agent/) ou um local.
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    redis_url: str = "redis://localhost:6379"
    api_url: str = "http://localhost:3000"
    internal_token: str
    fila_nome: str = "conversas"
    concorrencia: int = Field(default=2, ge=1)
    # Timeout (s) das chamadas HTTP à API interna.
    api_timeout: float = Field(default=30.0, gt=0)
    log_nivel: str = "INFO"
    # Fuso horário da clínica (usado para "agora" no contexto do agente e para exibir horários).
    # Quando a API passar a devolver o fuso em `pendentes`, ele terá prioridade sobre este default.
    fuso_clinica: str = "America/Sao_Paulo"

    # --- Agente (Claude Agent SDK) ---
    agente_modelo: str = "claude-haiku-5-5"
    # Tempo máximo (s) de um turno completo do agente (inclui as tools).
    agente_timeout: float = Field(default=90.0, gt=0)
    agente_max_turnos: int = Field(default=12, ge=1)
    # Diretório base do agente: contém `cwd/` (vazio) e `config/` (CLAUDE_CONFIG_DIR dedicado),
    # para que nada do ambiente do usuário (plugins, CLAUDE.md, hooks) vaze para o bot.
    agente_workdir: Path = Path(tempfile.gettempdir()) / "agente-bot"
    # Credenciais: o token da assinatura (testes) OU a chave de API (produção).
    claude_code_oauth_token: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None

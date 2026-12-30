"""Modelos Pydantic do contrato /internal/* com a API.

Na etapa 2 serão gerados a partir do OpenAPI da API.
"""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict


class JobConversa(BaseModel):
    """Payload do job `processar-conversa` (nomes fixados pelo contrato)."""

    model_config = ConfigDict(extra="ignore")

    conversaId: str  # noqa: N815
    clinicaId: str  # noqa: N815


class ConversaInfo(BaseModel):
    id: str
    modo: str


class Paciente(BaseModel):
    id: str
    nome: str | None = None
    telefone: str


class Botao(BaseModel):
    id: str
    titulo: str


class MensagemPendente(BaseModel):
    id: str
    conteudo: str
    criado_em: datetime
    botoes: list[Botao] | None = None


class ClinicaInfo(BaseModel):
    id: str
    nome: str


class ItemHistorico(BaseModel):
    autor: Literal["paciente", "bot", "humano"]
    conteudo: str
    criado_em: datetime
    # botões enviados junto da mensagem (ex.: confirmação D-1); ausente/nulo na maioria
    botoes: list[Botao] | None = None


class Pendentes(BaseModel):
    conversa: ConversaInfo
    clinica: ClinicaInfo
    paciente: Paciente
    mensagens: list[MensagemPendente]
    # até 30 mensagens anteriores às pendentes, em ordem cronológica
    historico: list[ItemHistorico] = []


class ToolCall(BaseModel):
    """Registro de uma tool chamada no turno (alimenta o painel)."""

    nome: str
    entrada: dict[str, Any] | None = None
    saida: str | None = None
    duracao_ms: int | None = None


class PacienteResposta(BaseModel):
    """Resposta de POST /internal/pacientes."""

    id: str
    nome: str | None = None
    telefone: str
    criado: bool


class ResultadoConhecimento(BaseModel):
    id: str
    titulo: str
    conteudo: str
    similaridade: float


class RespostaConhecimento(BaseModel):
    """Resposta de POST /internal/conhecimento/buscar."""

    resultados: list[ResultadoConhecimento]


class Resposta(BaseModel):
    """Resultado de `processar`: texto a enviar e as tools usadas (etapa 2)."""

    conteudo: str
    tool_calls: list[ToolCall] | None = None
    # Turnos internos do agente (chamadas ao modelo); só para métricas/avaliação.
    turnos: int | None = None
    # True se o código tirou uma saudação repetida do início da resposta (só métrica/avaliação).
    saudacao_removida: bool = False
    # True se a conversa foi transferida para a recepção neste job.
    transferido: bool = False


class NovaMensagem(BaseModel):
    """Corpo do POST /internal/mensagens."""

    conversaId: str  # noqa: N815
    conteudo: str
    ateMensagemId: str  # noqa: N815
    toolCalls: list[ToolCall] | None = None  # noqa: N815


class MensagemCriada(BaseModel):
    id: str
    # True quando a recepção assumiu a conversa durante o job: a API não grava nem envia.
    descartada: bool = False

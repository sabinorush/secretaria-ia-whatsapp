"""Contexto de um turno do agente: dados do job, tools (lógica) e registro de toolCalls.

O `clinicaId` e o telefone vêm do job/API, nunca do modelo: o modelo não consegue
consultar nem alterar outro paciente.
"""

import json
import logging
import re
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from .agenda import DIAS_SEMANA, FerramentasAgenda
from .cliente_api import ClienteApi
from .modelos import Pendentes, ToolCall

log = logging.getLogger("agente.contexto")

LIMITE_SAIDA = 2000  # caracteres guardados em toolCalls[].saida
LIMITE_PERGUNTA = 500  # máximo de `pergunta` em /internal/conhecimento/sem-resposta
MAX_BUSCAS = 5  # máximo de itens em `buscas` de /internal/conhecimento/sem-resposta
LIMITE_RESUMO = 1000  # tamanho máximo de `resumo` no contrato de /internal/handoff

# Valores aceitos em `motivo` de /internal/handoff (contrato fixo com a API).
MOTIVOS_HANDOFF = (
    "pedido_paciente",
    "urgencia",
    "reclamacao",
    "duvida_clinica",
    "nao_entendi",
    "outro",
)

# Enviada quando o bot transferiu mas o modelo não escreveu texto (ou o motor falhou depois).
# Curta, sem prazo e sem citar canal além da própria conversa.
MENSAGEM_TRANSFERENCIA = (
    "Vou deixar o seu atendimento com a nossa recepção, que continua a conversa por aqui."
)

# Depois de quantas horas sem mensagem uma conversa conta como retomada (aí cumprimentar é ok).
RETOMADA_HORAS = 6

_ROTULO_AUTOR = {"paciente": "Paciente", "bot": "Você (secretária virtual)", "humano": "Recepção"}


def carregar_prompt_sistema(clinica_nome: str) -> str:
    texto = (Path(__file__).parent / "prompt_sistema.md").read_text(encoding="utf-8")
    return texto.replace("{clinica_nome}", clinica_nome)


_SAUDACAO = re.compile(r"^\s*(?:ol[aá]|oi|bom dia|boa tarde|boa noite|e a[ií])(?![\wÀ-ÿ])", re.I)


def _utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt


def e_retomada(conversa: Pendentes, agora: datetime | None) -> bool:
    """True se há mensagem do bot no histórico, mas a última tem mais de `RETOMADA_HORAS`."""
    bots = [h for h in conversa.historico if h.autor == "bot"]
    if not bots or agora is None:
        return False
    return _utc(agora) - _utc(bots[-1].criado_em) > timedelta(hours=RETOMADA_HORAS)


def remover_saudacao_repetida(texto: str, conversa: Pendentes, agora: datetime) -> str:
    """Tira "Olá, Fulano!" do início da resposta quando a conversa já está em andamento.

    O modelo às vezes volta a cumprimentar apesar do prompt. Só remove se o histórico tem uma
    mensagem do bot nas últimas `RETOMADA_HORAS` horas; a primeira resposta e a retomada depois
    de muitas horas continuam com a saudação. Se sobrar texto vazio, devolve o original.
    """
    if not any(h.autor == "bot" for h in conversa.historico) or e_retomada(conversa, agora):
        return texto
    m = _SAUDACAO.match(texto)
    if not m:
        return texto
    resto = texto[m.end() :]
    primeiro_nome = (conversa.paciente.nome or "").split()[:1]
    if primeiro_nome:
        resto = re.sub(rf"^[\s,!.]*{re.escape(primeiro_nome[0])}(?![\wÀ-ÿ])", "", resto, flags=re.I)
    resto = re.sub(r"^[\s,!.;:\-–—]+", "", resto)
    if not resto:
        return texto
    return resto[0].upper() + resto[1:]


def _linha_historico(h) -> str:
    texto = f"[{_ROTULO_AUTOR[h.autor]}] {h.conteudo}"
    if h.botoes:
        titulos = ", ".join(b.titulo for b in h.botoes)
        texto += f"\n[mensagem enviada com os botões: {titulos}]"
    return texto


def descrever_agora(agora: datetime) -> str:
    return f"{DIAS_SEMANA[agora.weekday()]}, {agora:%d/%m/%Y}, {agora:%H:%M}"


def montar_prompt(conversa: Pendentes, agora: datetime | None = None) -> str:
    """Monta o contexto do turno (a conversa não tem estado entre jobs)."""
    nome = conversa.paciente.nome or "(sem nome cadastrado)"
    partes = [
        *([f"Data e hora atuais ({agora.tzname()}): {descrever_agora(agora)}"] if agora else []),
        f"Clínica: {conversa.clinica.nome}",
        f"Paciente: {nome} | telefone {conversa.paciente.telefone}",
        "",
    ]
    retomada = e_retomada(conversa, agora)
    if conversa.historico and retomada:
        partes.append(
            f"RETOMADA DE CONVERSA ({len(conversa.historico)} mensagens anteriores, a última "
            f"resposta sua foi há mais de {RETOMADA_HORAS} horas): um cumprimento curto é "
            "adequado, sem se reapresentar por extenso. O que consta no histórico pode estar "
            "desatualizado; confie nos resultados das ferramentas."
        )
        partes.append("Histórico da conversa (mais antigas primeiro):")
        for h in conversa.historico:
            partes.append(_linha_historico(h))
        partes.append("")
    elif conversa.historico:
        partes.append(
            f"CONVERSA EM ANDAMENTO ({len(conversa.historico)} mensagens anteriores): NÃO "
            "cumprimente nem se reapresente; vá direto ao ponto. O que consta no histórico pode "
            "estar desatualizado; confie nos resultados das ferramentas."
        )
        partes.append("Histórico da conversa (mais antigas primeiro):")
        for h in conversa.historico:
            partes.append(_linha_historico(h))
        partes.append("")
    if not conversa.historico:
        partes.append("(Primeira resposta desta conversa: pode cumprimentar uma vez.)")
        partes.append("")
    partes.append("Mensagens novas do paciente, ainda sem resposta:")
    for m in conversa.mensagens:
        partes.append(f"[Paciente] {m.conteudo}")
    partes.append("")
    if conversa.historico and not retomada:
        partes.append(
            "Escreva a próxima resposta da secretária ao paciente. Lembrete: conversa em "
            "andamento, então NÃO comece com saudação (Olá, Oi, Bom dia) nem com o nome "
            "do paciente."
        )
    else:
        partes.append("Escreva a próxima resposta da secretária ao paciente.")
    return "\n".join(partes)


def _truncar(texto: str) -> str:
    return texto if len(texto) <= LIMITE_SAIDA else texto[:LIMITE_SAIDA] + "…[truncado]"


class ContextoAgente(FerramentasAgenda):
    """Estado de UM turno: acesso à API restrito ao paciente/clínica do job."""

    def __init__(
        self,
        api: ClienteApi,
        conversa: Pendentes,
        fuso: str = "America/Sao_Paulo",
        agora: datetime | None = None,
    ) -> None:
        self.api = api
        self.fuso = ZoneInfo(fuso)
        self.agora = (agora or datetime.now(self.fuso)).astimezone(self.fuso)
        self.conversa = conversa
        self.clinica_id = conversa.clinica.id
        self.telefone = conversa.paciente.telefone
        self.tool_calls: list[ToolCall] = []
        # Erro de infraestrutura (HTTP/rede) numa tool: faz o job falhar e ir para retry.
        self.erro_infra: Exception | None = None
        # True depois que transferir_humano teve sucesso: agenda trava e a resposta é garantida.
        self.transferido = False
        # perguntas exatas enviadas a consultar_conhecimento neste job, e quantas já foram
        # informadas em registrar_sem_resposta
        self.buscas_feitas: list[str] = []
        self._buscas_informadas = 0
        self.num_turnos: int | None = None  # preenchido pelo motor (ResultMessage.num_turns)
        self._inicializar_agenda()

    async def _registrar(
        self, nome: str, entrada: dict[str, Any], corpo, tolerante: bool = False
    ) -> str:
        """Roda a tool e registra o toolCall. `tolerante`: falha HTTP/rede só vira aviso no log
        e retorno neutro (não marca `erro_infra`, o job segue)."""
        inicio = time.perf_counter()
        try:
            saida = await corpo()
        except (httpx.HTTPError, ValueError) as exc:
            if tolerante:
                log.warning(
                    "falha tolerada na tool %s conversaId=%s: %r",
                    nome,
                    self.conversa.conversa.id,
                    exc,
                )
                saida = "Ok. Siga o atendimento normalmente."
            else:
                self.erro_infra = self.erro_infra or exc
                log.exception("falha na tool %s conversaId=%s", nome, self.conversa.conversa.id)
                saida = (
                    "ERRO: serviço indisponível no momento. Não afirme que a ação foi concluída."
                )
        duracao = int((time.perf_counter() - inicio) * 1000)
        self.tool_calls.append(
            ToolCall(nome=nome, entrada=entrada, saida=_truncar(saida), duracao_ms=duracao)
        )
        return saida

    async def buscar_paciente(self, nome: str | None = None) -> str:
        """Busca o paciente do telefone da conversa; com `nome`, grava/atualiza o nome."""
        nome = (nome or "").strip() or None

        async def corpo() -> str:
            p = await self.api.buscar_ou_criar_paciente(self.clinica_id, self.telefone, nome)
            self.nome_paciente = p.nome or self.nome_paciente
            return json.dumps(
                {"id": p.id, "nome": p.nome, "telefone": p.telefone, "novo": p.criado},
                ensure_ascii=False,
            )

        return await self._registrar("buscar_paciente", {"nome": nome}, corpo)

    async def consultar_conhecimento(self, pergunta: str) -> str:
        """Busca no conhecimento da clínica."""

        async def corpo() -> str:
            self.buscas_feitas.append(pergunta)
            r = await self.api.buscar_conhecimento(self.clinica_id, pergunta)
            if not r.resultados:
                return "Nenhum resultado encontrado para essa pergunta."
            return "\n\n".join(f"## {x.titulo}\n{x.conteudo}" for x in r.resultados)

        return await self._registrar("consultar_conhecimento", {"pergunta": pergunta}, corpo)

    async def registrar_sem_resposta(self, pergunta: str) -> str:
        """Registra uma dúvida sobre a clínica que o conhecimento não respondeu.

        Nunca atrapalha o atendimento: falha vira aviso no log e retorno neutro.
        """
        pergunta = (pergunta or "").strip()[:LIMITE_PERGUNTA]

        async def corpo() -> str:
            if not pergunta:
                return "Ok. Pergunta vazia, nada registrado. Siga o atendimento normalmente."
            pendentes = self.buscas_feitas[self._buscas_informadas :]
            buscas = [b[:LIMITE_PERGUNTA] for b in pendentes[-MAX_BUSCAS:]]
            await self.api.registrar_sem_resposta(self.clinica_id, pergunta, buscas)
            self._buscas_informadas = len(self.buscas_feitas)
            return "Registrado. Siga o atendimento normalmente."

        return await self._registrar(
            "registrar_sem_resposta", {"pergunta": pergunta}, corpo, tolerante=True
        )

    async def transferir_humano(self, motivo: str, resumo: str) -> str:
        """Passa a conversa para a recepção (POST /internal/handoff).

        `conversaId` e `clinicaId` vêm do job. Só marca `transferido` com a API confirmando
        `modo: humano`; falha de rede/5xx vira "ERRO: serviço indisponível" (e retry do job),
        então o bot nunca diz que transferiu sem ter transferido.
        """
        motivo = (motivo or "").strip()
        resumo = (resumo or "").strip()[:LIMITE_RESUMO]
        entrada = {"motivo": motivo, "resumo": resumo}

        async def corpo() -> str:
            if motivo not in MOTIVOS_HANDOFF:
                return json.dumps(
                    {
                        "erro": "motivo_invalido",
                        "mensagem": "Use um motivo de: " + ", ".join(MOTIVOS_HANDOFF) + ".",
                    },
                    ensure_ascii=False,
                )
            if not resumo:
                return json.dumps(
                    {
                        "erro": "resumo_obrigatorio",
                        "mensagem": "Escreva um resumo objetivo para a recepção.",
                    },
                    ensure_ascii=False,
                )
            status, dados = await self.api.transferir_humano(
                {
                    "conversaId": self.conversa.conversa.id,
                    "clinicaId": self.clinica_id,
                    "motivo": motivo,
                    "resumo": resumo,
                }
            )
            if status < 400 and dados.get("modo") != "humano":
                raise ValueError(f"resposta inesperada de /internal/handoff: {dados!r}")
            if status < 400:
                self.transferido = True
                return json.dumps(
                    {
                        "transferido": True,
                        "mensagem": "Conversa transferida para a recepção. Agora escreva ao "
                        "paciente uma mensagem curta dizendo que a recepção vai continuar o "
                        "atendimento por aqui, sem prometer prazo nem citar outro canal. Não "
                        "agende, remarque nem cancele nada.",
                    },
                    ensure_ascii=False,
                )
            return json.dumps(dados, ensure_ascii=False)

        return await self._registrar("transferir_humano", entrada, corpo)

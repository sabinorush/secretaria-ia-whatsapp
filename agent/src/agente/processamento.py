"""Lógica de processamento de uma conversa.

`processar` é o ponto único de geração da resposta. O motor (Claude) é injetável,
então os testes unitários rodam sem chamar o modelo.
"""

import asyncio
import logging
from datetime import datetime

from .cliente_api import ClienteApi
from .contexto import (
    MENSAGEM_TRANSFERENCIA,
    ContextoAgente,
    montar_prompt,
    remover_saudacao_repetida,
)
from .modelos import JobConversa, NovaMensagem, Pendentes, Resposta
from .motor_claude import ErroAgente, Motor

log = logging.getLogger("agente.processamento")


async def processar(
    conversa: Pendentes,
    api: ClienteApi,
    motor: Motor,
    timeout: float | None = None,
    fuso: str = "America/Sao_Paulo",
    agora: datetime | None = None,
) -> Resposta:
    """Gera a resposta do agente para as mensagens pendentes.

    Levanta exceção em falha do motor, timeout ou erro de infraestrutura numa tool,
    para o BullMQ refazer o job.
    """
    ctx = ContextoAgente(api, conversa, fuso, agora)
    try:
        texto = await asyncio.wait_for(motor(ctx, montar_prompt(conversa, ctx.agora)), timeout)
    except Exception:
        if not ctx.transferido:
            raise
        # Já transferiu: o retry do job veria a conversa em modo humano e não responderia
        # nada. Entrega a mensagem padrão em vez de deixar o paciente sem resposta.
        log.exception("motor falhou depois da transferência; usando a mensagem padrão")
        texto = ""
    if ctx.erro_infra is not None and not ctx.transferido:
        raise ErroAgente(f"falha de infraestrutura em tool: {ctx.erro_infra!r}") from ctx.erro_infra
    texto = texto.strip()
    if not texto and ctx.transferido:
        texto = MENSAGEM_TRANSFERENCIA
    if not texto:
        raise ErroAgente("o agente devolveu resposta vazia")
    sem_saudacao = remover_saudacao_repetida(texto, conversa, ctx.agora)
    return Resposta(
        conteudo=sem_saudacao.strip(),
        tool_calls=ctx.tool_calls or None,
        turnos=ctx.num_turnos,
        saudacao_removida=sem_saudacao != texto,
        transferido=ctx.transferido,
    )


async def tratar_job(
    api: ClienteApi,
    job: JobConversa,
    job_id: str,
    motor: Motor,
    timeout: float | None = None,
    fuso: str = "America/Sao_Paulo",
) -> str | None:
    """Executa o ciclo completo de um job. Retorna o id da mensagem criada ou None.

    Exceções (HTTP, rede, SDK) propagam para o BullMQ aplicar retry.
    """
    ctx_log = {"conversaId": job.conversaId, "clinicaId": job.clinicaId}
    pendentes = await api.buscar_pendentes(job.conversaId, job_id)

    if pendentes.conversa.modo != "bot":
        log.info("conversa em modo %s, sem resposta", pendentes.conversa.modo, extra=ctx_log)
        return None
    if not pendentes.mensagens:
        log.info("sem mensagens pendentes, nada a fazer", extra=ctx_log)
        return None

    resposta = await processar(pendentes, api, motor, timeout, fuso)
    criada = await api.enviar_mensagem(
        NovaMensagem(
            conversaId=job.conversaId,
            conteudo=resposta.conteudo,
            ateMensagemId=pendentes.mensagens[-1].id,
            toolCalls=resposta.tool_calls,
        )
    )
    if criada.descartada:
        log.info(
            "resposta descartada (conversa assumida pela recepção) conversaId=%s",
            job.conversaId,
            extra=ctx_log,
        )
        return None
    log.info(
        "resposta enviada (%d pendentes, %d tools) conversaId=%s mensagemId=%s",
        len(pendentes.mensagens),
        len(resposta.tool_calls or []),
        job.conversaId,
        criada.id,
        extra=ctx_log,
    )
    return criada.id


async def transferir_por_falha_definitiva(
    api: ClienteApi, job: JobConversa, erro: BaseException
) -> bool:
    """Rede de segurança: o job esgotou as tentativas, então passa a conversa para a recepção.

    Não envia mensagem ao paciente. Se o handoff falhar, só registra no log (sem laço).
    """
    resumo = (
        "O atendimento automático falhou ao responder (motivo técnico: "
        f"{type(erro).__name__}). O paciente está sem resposta; veja as últimas mensagens."
    )
    try:
        status, dados = await api.transferir_humano(
            {
                "conversaId": job.conversaId,
                "clinicaId": job.clinicaId,
                "motivo": "outro",
                "resumo": resumo,
            }
        )
    except Exception:
        log.exception("handoff de segurança falhou conversaId=%s", job.conversaId)
        return False
    if status >= 400:
        log.error(
            "handoff de segurança recusado (%s) conversaId=%s: %s", status, job.conversaId, dados
        )
        return False
    log.warning("falha definitiva do job: conversa transferida conversaId=%s", job.conversaId)
    return True

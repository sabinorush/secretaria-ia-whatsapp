"""Rede de segurança na falha definitiva do job, resposta descartada e saudação em retomada."""

import json
import logging
from types import SimpleNamespace

import httpx
import pytest

from agenda_falsa import AGORA
from agente.cliente_api import ClienteApi
from agente.contexto import montar_prompt
from agente.modelos import JobConversa
from agente.motor_claude import ErroAgente
from agente.processamento import tratar_job
from agente.worker import criar_processador, e_ultima_tentativa
from test_handoff import ApiHandoff, com_historico, conversa

JOB = JobConversa(conversaId="c1", clinicaId="k1")


def job_bullmq(tentativas_feitas: int, attempts: int = 3):
    return SimpleNamespace(
        name="processar-conversa",
        id="j1",
        data={"conversaId": "c1", "clinicaId": "k1"},
        attemptsMade=tentativas_feitas,
        opts={"attempts": attempts},
    )


async def motor_quebrado(ctx, prompt):
    raise ErroAgente("limite de uso")


@pytest.mark.parametrize("feitas,ultima", [(0, False), (1, False), (2, True), (5, True)])
def test_e_ultima_tentativa(feitas, ultima):
    assert e_ultima_tentativa(job_bullmq(feitas)) is ultima


def test_sem_opts_attempts_conta_como_ultima():
    assert e_ultima_tentativa(SimpleNamespace(attemptsMade=0, opts={})) is True


async def test_ultima_tentativa_transfere_sem_mensagem_ao_paciente():
    fake = ApiHandoff()
    proc = criar_processador(fake.api(), motor_quebrado)
    with pytest.raises(ErroAgente):
        await proc(job_bullmq(2), "tok")  # 3ª e última tentativa
    assert len(fake.handoffs) == 1
    h = fake.handoffs[0]
    assert (h["conversaId"], h["clinicaId"], h["motivo"]) == ("c1", "k1", "outro")
    assert "ErroAgente" in h["resumo"] and "sem resposta" in h["resumo"]
    assert fake.mensagens == []


@pytest.mark.parametrize("feitas", [0, 1])
async def test_tentativa_intermediaria_nao_transfere(feitas):
    fake = ApiHandoff()
    proc = criar_processador(fake.api(), motor_quebrado)
    with pytest.raises(ErroAgente):
        await proc(job_bullmq(feitas), "tok")
    assert fake.handoffs == [] and fake.mensagens == []


async def test_falha_do_handoff_nao_derruba_o_worker(caplog):
    fake = ApiHandoff(status=503, corpo={"erro": "x"})
    proc = criar_processador(fake.api(), motor_quebrado)
    with caplog.at_level(logging.ERROR), pytest.raises(ErroAgente):
        await proc(job_bullmq(2), "tok")  # propaga o erro ORIGINAL, não o do handoff
    assert len(fake.handoffs) == 1  # sem laço
    assert "handoff de segurança" in caplog.text


async def test_handoff_com_erro_de_rede_so_registra_no_log(caplog):
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json=conversa().model_dump(mode="json"))
        raise httpx.ConnectError("sem rede")

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    proc = criar_processador(api, motor_quebrado)
    with caplog.at_level(logging.ERROR), pytest.raises(ErroAgente):
        await proc(job_bullmq(2), "tok")
    assert "handoff de segurança falhou" in caplog.text


# --- resposta descartada ---


async def test_resposta_descartada_e_registrada_assim(caplog):
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json=conversa().model_dump(mode="json"))
        return httpx.Response(
            200, json={"id": "00000000-0000-0000-0000-000000000000", "descartada": True}
        )

    async def motor(ctx, prompt):
        return "Oi!"

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    with caplog.at_level(logging.INFO, logger="agente.processamento"):
        assert await tratar_job(api, JOB, "j1", motor) is None
    assert "resposta descartada (conversa assumida pela recepção)" in caplog.text
    assert "resposta enviada" not in caplog.text


async def test_resposta_normal_continua_registrada_como_enviada(caplog):
    fake = ApiHandoff()

    async def motor(ctx, prompt):
        return "Oi!"

    with caplog.at_level(logging.INFO, logger="agente.processamento"):
        assert await tratar_job(fake.api(), JOB, "j1", motor) == "r1"
    assert "resposta enviada" in caplog.text and "descartada" not in caplog.text


# --- saudação em retomada ---


def test_contexto_recente_traz_lembrete_de_nao_saudar():
    p = montar_prompt(com_historico(minutos_atras=10), AGORA)
    assert "CONVERSA EM ANDAMENTO" in p and "NÃO comece com saudação" in p
    assert "RETOMADA" not in p


def test_contexto_de_retomada_permite_cumprimento_curto():
    p = montar_prompt(com_historico(minutos_atras=60 * 8), AGORA)
    assert "RETOMADA DE CONVERSA" in p and "cumprimento curto" in p
    assert "CONVERSA EM ANDAMENTO" not in p and "NÃO comece com saudação" not in p
    assert "NÃO cumprimente" not in p
    assert json.dumps(p)  # sanity

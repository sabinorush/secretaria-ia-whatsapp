"""registrar_sem_resposta (10ª tool): nunca atrapalha o atendimento."""

import json
import logging

import httpx

from agenda_falsa import AGORA
from agente.cliente_api import ClienteApi
from agente.contexto import LIMITE_PERGUNTA, ContextoAgente
from agente.modelos import JobConversa
from agente.processamento import processar, tratar_job
from test_handoff import ApiHandoff, conversa

JOB = JobConversa(conversaId="c1", clinicaId="k1")


class ApiSemResposta(ApiHandoff):
    def __init__(self, status=201, falha_rede=False):
        super().__init__()
        self.status = status
        self.falha_rede = falha_rede
        self.registradas: list[dict] = []

    def handler(self, req: httpx.Request) -> httpx.Response:
        if req.url.path == "/internal/conhecimento/sem-resposta":
            if self.falha_rede:
                raise httpx.ConnectError("sem rede")
            self.registradas.append(json.loads(req.content))
            return httpx.Response(self.status, json={"registrada": True})
        return super().handler(req)


async def test_chama_endpoint_com_clinica_do_contexto():
    fake = ApiSemResposta()
    ctx = fake.contexto()
    saida = await ctx.registrar_sem_resposta("  Fazem aplicação de botox?  ")
    assert saida.startswith("Registrado")
    assert fake.registradas == [{"clinicaId": "k1", "pergunta": "Fazem aplicação de botox?"}]
    assert ctx.erro_infra is None


async def test_pergunta_vazia_nao_chama_a_api():
    fake = ApiSemResposta()
    ctx = fake.contexto()
    assert "vazia" in await ctx.registrar_sem_resposta("   ")
    assert fake.registradas == [] and ctx.erro_infra is None


async def test_pergunta_longa_e_truncada():
    fake = ApiSemResposta()
    await fake.contexto().registrar_sem_resposta("x" * 2000)
    assert len(fake.registradas[0]["pergunta"]) == LIMITE_PERGUNTA == 500


async def test_5xx_nao_derruba_nem_marca_erro_de_infra(caplog):
    fake = ApiSemResposta(status=503)
    ctx = fake.contexto()
    with caplog.at_level(logging.WARNING, logger="agente.contexto"):
        saida = await ctx.registrar_sem_resposta("Aceitam criptomoeda?")
    assert saida.startswith("Ok") and ctx.erro_infra is None
    assert "falha tolerada" in caplog.text
    assert ctx.tool_calls[0].nome == "registrar_sem_resposta"


async def test_falha_de_rede_nao_derruba_o_job():
    fake = ApiSemResposta(falha_rede=True)

    async def motor(ctx, prompt):
        await ctx.registrar_sem_resposta("Fazem botox?")
        return "Não tenho essa informação por aqui."

    assert await tratar_job(fake.api(), JOB, "j1", motor) == "r1"
    assert fake.mensagens[0]["conteudo"] == "Não tenho essa informação por aqui."


async def test_tool_calls_registram_a_chamada():
    fake = ApiSemResposta()

    async def motor(ctx, prompt):
        await ctx.registrar_sem_resposta("Fazem botox?")
        return "Não tenho essa informação."

    resp = await processar(conversa(), fake.api(), motor, agora=AGORA)
    assert [t.nome for t in resp.tool_calls] == ["registrar_sem_resposta"]
    assert resp.tool_calls[0].entrada == {"pergunta": "Fazem botox?"}


async def test_funciona_depois_de_transferir():
    fake = ApiSemResposta()
    ctx = ContextoAgente(fake.api(), conversa(), agora=AGORA)
    await ctx.transferir_humano("outro", "x")
    assert (await ctx.registrar_sem_resposta("Fazem botox?")).startswith("Registrado")


async def test_envia_as_buscas_exatas_feitas_desde_o_ultimo_registro():
    fake = ApiSemResposta()

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/internal/conhecimento/buscar":
            return httpx.Response(200, json={"resultados": []})
        return fake.handler(req)

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    ctx = ContextoAgente(api, conversa(), agora=AGORA)
    await ctx.consultar_conhecimento("Fazem botox? contato da recepção")
    await ctx.consultar_conhecimento("botox")
    await ctx.registrar_sem_resposta("Fazem botox?")
    await ctx.consultar_conhecimento("aceitam cripto")
    await ctx.registrar_sem_resposta("Aceitam criptomoeda?")
    assert fake.registradas[0]["buscas"] == ["Fazem botox? contato da recepção", "botox"]
    assert fake.registradas[1]["buscas"] == ["aceitam cripto"]


async def test_buscas_limitadas_a_cinco_e_omitidas_quando_nao_ha():
    fake = ApiSemResposta()

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/internal/conhecimento/buscar":
            return httpx.Response(200, json={"resultados": []})
        return fake.handler(req)

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    ctx = ContextoAgente(api, conversa(), agora=AGORA)
    await ctx.registrar_sem_resposta("sem buscas")
    for i in range(7):
        await ctx.consultar_conhecimento(f"busca {i}")
    await ctx.registrar_sem_resposta("com buscas")
    assert "buscas" not in fake.registradas[0]
    assert fake.registradas[1]["buscas"] == [f"busca {i}" for i in range(2, 7)]

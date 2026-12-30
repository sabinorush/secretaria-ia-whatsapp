import asyncio
import json

import httpx
import pytest

from agente.cliente_api import ClienteApi
from agente.modelos import JobConversa
from agente.motor_claude import ErroAgente
from agente.processamento import tratar_job

JOB = JobConversa(conversaId="c1", clinicaId="k1")


def pendentes(modo="bot", mensagens=None, nome="Ana"):
    if mensagens is None:
        mensagens = [
            {"id": "m1", "conteudo": "oi", "criado_em": "2026-01-01T10:00:00Z"},
            {"id": "m2", "conteudo": "tudo bem?", "criado_em": "2026-01-01T10:00:02Z"},
        ]
    return {
        "conversa": {"id": "c1", "modo": modo},
        "clinica": {"id": "k1", "nome": "Clínica Demo Sorriso"},
        "paciente": {"id": "p1", "nome": nome, "telefone": "5511999990000"},
        "mensagens": mensagens,
        "historico": [
            {"autor": "paciente", "conteudo": "bom dia", "criado_em": "2026-01-01T09:00:00Z"},
            {
                "autor": "bot",
                "conteudo": "Bom dia! Em que posso ajudar?",
                "criado_em": "2026-01-01T09:00:05Z",
            },
        ],
    }


def api_com(handler):
    return ClienteApi("http://api.teste", "tok", transport=httpx.MockTransport(handler))


def motor_fixo(texto="Olá!", prompts=None):
    async def motor(ctx, prompt):
        if prompts is not None:
            prompts.append(prompt)
        return texto

    return motor


def so_pendentes(**kw):
    return lambda req: httpx.Response(200, json=pendentes(**kw))


async def test_resposta_do_motor_e_ultimo_id():
    posts, prompts = [], []

    def handler(req: httpx.Request):
        assert req.headers["authorization"] == "Bearer tok"
        if req.method == "GET":
            assert req.url.path == "/internal/conversas/c1/pendentes"
            assert req.url.params["jobId"] == "j1"
            return httpx.Response(200, json=pendentes())
        posts.append(json.loads(req.content))
        return httpx.Response(201, json={"id": "r1"})

    assert await tratar_job(api_com(handler), JOB, "j1", motor_fixo("Oi, Ana!", prompts)) == "r1"
    assert posts == [{"conversaId": "c1", "conteudo": "Oi, Ana!", "ateMensagemId": "m2"}]
    prompt = prompts[0]
    # contexto: clínica, paciente, histórico em ordem e pendentes
    assert "Clínica Demo Sorriso" in prompt and "Ana" in prompt
    assert prompt.index("bom dia") < prompt.index("Bom dia! Em que") < prompt.index("tudo bem?")
    assert "[Paciente] oi" in prompt and "[Paciente] tudo bem?" in prompt


async def test_paciente_sem_nome_aparece_no_contexto():
    prompts = []

    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json=pendentes(nome=None))
        return httpx.Response(201, json={"id": "r1"})

    await tratar_job(api_com(handler), JOB, "j1", motor_fixo(prompts=prompts))
    assert "sem nome cadastrado" in prompts[0]


async def test_tools_usam_contexto_e_registram_tool_calls():
    chamadas, posts = [], []

    def handler(req: httpx.Request):
        if req.method == "GET":
            return httpx.Response(200, json=pendentes(nome=None))
        corpo = json.loads(req.content)
        if req.url.path == "/internal/pacientes":
            chamadas.append((req.url.path, corpo))
            return httpx.Response(
                200,
                json={
                    "id": "p1",
                    "nome": corpo.get("nome"),
                    "telefone": corpo["telefone"],
                    "criado": False,
                },
            )
        if req.url.path == "/internal/conhecimento/buscar":
            chamadas.append((req.url.path, corpo))
            return httpx.Response(
                200,
                json={
                    "resultados": [
                        {
                            "id": "d1",
                            "titulo": "Limpeza",
                            "conteudo": "Limpeza custa R$ 150",
                            "similaridade": 0.9,
                        }
                    ]
                },
            )
        posts.append(corpo)
        return httpx.Response(201, json={"id": "r1"})

    async def motor(ctx, prompt):
        saida = await ctx.consultar_conhecimento("quanto custa limpeza?")
        assert "R$ 150" in saida
        await ctx.buscar_paciente("Maria")
        return "A limpeza custa R$ 150, Maria."

    await tratar_job(api_com(handler), JOB, "j1", motor)
    # clinicaId e telefone vêm do contexto do job, não do modelo
    assert chamadas[0] == (
        "/internal/conhecimento/buscar",
        {"clinicaId": "k1", "pergunta": "quanto custa limpeza?"},
    )
    assert chamadas[1] == (
        "/internal/pacientes",
        {"clinicaId": "k1", "telefone": "5511999990000", "nome": "Maria"},
    )
    tc = posts[0]["toolCalls"]
    assert [t["nome"] for t in tc] == ["consultar_conhecimento", "buscar_paciente"]
    assert tc[0]["entrada"] == {"pergunta": "quanto custa limpeza?"}
    assert "R$ 150" in tc[0]["saida"] and isinstance(tc[0]["duracao_ms"], int)


async def test_saida_de_tool_e_truncada():
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json=pendentes())
        if req.url.path == "/internal/conhecimento/buscar":
            return httpx.Response(
                200,
                json={
                    "resultados": [
                        {"id": "d", "titulo": "T", "conteudo": "x" * 50000, "similaridade": 1}
                    ]
                },
            )
        return httpx.Response(201, json={"id": "r1"})

    async def motor(ctx, prompt):
        await ctx.consultar_conhecimento("?")
        assert len(ctx.tool_calls[0].saida) < 2100
        return "ok"

    await tratar_job(api_com(handler), JOB, "j1", motor)


async def test_erro_de_infra_em_tool_propaga_para_retry():
    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json=pendentes())
        if req.url.path == "/internal/conhecimento/buscar":
            return httpx.Response(503)
        pytest.fail("não deveria responder ao paciente")

    async def motor(ctx, prompt):
        await ctx.consultar_conhecimento("?")
        return "Vou confirmar com a recepção."

    with pytest.raises(ErroAgente):
        await tratar_job(api_com(handler), JOB, "j1", motor)


async def test_resposta_vazia_propaga():
    with pytest.raises(ErroAgente):
        await tratar_job(api_com(so_pendentes()), JOB, "j1", motor_fixo("  "))


async def test_falha_do_motor_propaga():
    async def motor(ctx, prompt):
        raise ErroAgente("limite de uso")

    with pytest.raises(ErroAgente):
        await tratar_job(api_com(so_pendentes()), JOB, "j1", motor)


async def test_timeout_do_agente_propaga():
    async def motor(ctx, prompt):
        await asyncio.sleep(5)
        return "x"

    with pytest.raises(TimeoutError):
        await tratar_job(api_com(so_pendentes()), JOB, "j1", motor, timeout=0.05)


async def test_modo_humano_nao_responde():
    def handler(req):
        assert req.method == "GET"
        return httpx.Response(200, json=pendentes(modo="humano"))

    assert await tratar_job(api_com(handler), JOB, "j1", motor_fixo()) is None


async def test_sem_pendentes_nao_responde():
    def handler(req):
        assert req.method == "GET"
        return httpx.Response(200, json=pendentes(mensagens=[]))

    assert await tratar_job(api_com(handler), JOB, "j1", motor_fixo()) is None


async def test_erro_http_propaga():
    api = api_com(lambda req: httpx.Response(503))
    with pytest.raises(httpx.HTTPStatusError):
        await tratar_job(api, JOB, "j1", motor_fixo())

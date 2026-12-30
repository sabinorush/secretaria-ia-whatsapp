"""confirmar_consulta (9ª tool) e botões no histórico."""

import json
from datetime import timedelta

import httpx
import pytest

from agenda_falsa import AGORA
from agente.cliente_api import ClienteApi
from agente.contexto import ContextoAgente, montar_prompt
from agente.modelos import Pendentes
from test_handoff import ApiHandoff, conversa


def com_consulta(fake: ApiHandoff):
    fake.agenda.semear_consulta("c9", "pr1", "pf1", AGORA + timedelta(days=1), pac="p1")
    return fake.contexto()


async def test_confirmar_chama_endpoint_com_ids_do_contexto():
    fake = ApiHandoff()
    ctx = com_consulta(fake)
    await ctx.listar_consultas_paciente()
    fake.agenda.chamadas.clear()
    r = json.loads(await ctx.confirmar_consulta("c9"))
    assert r["consulta"]["status"] == "confirmada" and "quando" in r["consulta"]
    assert fake.agenda.chamadas == [
        ("POST", "/internal/consultas/c9/confirmar", {"clinicaId": "k1", "pacienteId": "p1"})
    ]
    assert ctx.tool_calls[-1].nome == "confirmar_consulta"
    # idempotente
    assert json.loads(await ctx.confirmar_consulta("c9"))["consulta"]["status"] == "confirmada"


async def test_id_que_nao_veio_de_tool_e_recusado():
    fake = ApiHandoff()
    ctx = com_consulta(fake)
    fake.agenda.chamadas.clear()
    r = json.loads(await ctx.confirmar_consulta("c9"))
    assert r["erro"] == "consulta_nao_listada"
    assert fake.agenda.chamadas == [] and fake.agenda.consultas["c9"]["status"] == "agendada"
    await ctx.listar_consultas_paciente()
    assert json.loads(await ctx.confirmar_consulta("inventado"))["erro"] == "consulta_nao_listada"


async def test_id_de_consulta_agendada_no_mesmo_job_e_aceito():
    fake = ApiHandoff()
    ctx = fake.contexto()
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    c = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))["consulta"]
    assert json.loads(await ctx.confirmar_consulta(c["id"]))["consulta"]["status"] == "confirmada"


@pytest.mark.parametrize(
    "status,erro",
    [(404, "consulta_nao_encontrada"), (409, "consulta_cancelada"), (409, "consulta_passada")],
)
async def test_erros_de_negocio_chegam_ao_modelo(status, erro):
    def handler(req: httpx.Request):
        if req.url.path.endswith("/confirmar"):
            return httpx.Response(status, json={"erro": erro, "mensagem": "regra"})
        return httpx.Response(
            200,
            json={"consultas": [{"id": "c9", "inicio": "2026-03-05T09:00:00-03:00"}]},
        )

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    ctx = ContextoAgente(api, conversa(), agora=AGORA)
    await ctx.listar_consultas_paciente()
    r = json.loads(await ctx.confirmar_consulta("c9"))
    assert r["erro"] == erro
    assert ctx.erro_infra is None


async def test_5xx_vira_erro_de_infra():
    def handler(req):
        if req.url.path.endswith("/confirmar"):
            return httpx.Response(503)
        return httpx.Response(200, json={"consultas": [{"id": "c9"}]})

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    ctx = ContextoAgente(api, conversa(), agora=AGORA)
    await ctx.listar_consultas_paciente()
    assert (await ctx.confirmar_consulta("c9")).startswith("ERRO")
    assert ctx.erro_infra is not None


async def test_bloqueada_depois_de_transferir():
    fake = ApiHandoff()
    ctx = com_consulta(fake)
    await ctx.listar_consultas_paciente()
    await ctx.transferir_humano("outro", "x")
    fake.agenda.chamadas.clear()
    assert json.loads(await ctx.confirmar_consulta("c9"))["erro"] == "conversa_transferida"
    assert fake.agenda.chamadas == []
    assert fake.agenda.consultas["c9"]["status"] == "agendada"


def pendentes_com(historico: list[dict]) -> Pendentes:
    base = conversa().model_dump(mode="json")
    base["historico"] = historico
    return Pendentes.model_validate(base)


def test_historico_aceita_com_e_sem_botoes():
    p = pendentes_com(
        [
            {"autor": "bot", "conteudo": "oi", "criado_em": "2026-03-04T10:00:00Z"},
            {"autor": "bot", "conteudo": "oi", "criado_em": "2026-03-04T10:00:00Z", "botoes": None},
            {
                "autor": "bot",
                "conteudo": "Confirma sua consulta?",
                "criado_em": "2026-03-04T17:00:00Z",
                "botoes": [
                    {"id": "confirmar", "titulo": "Confirmar"},
                    {"id": "r", "titulo": "Remarcar"},
                ],
            },
        ]
    )
    assert p.historico[0].botoes is None and p.historico[1].botoes is None
    assert [b.titulo for b in p.historico[2].botoes] == ["Confirmar", "Remarcar"]


def test_contexto_mostra_os_botoes_so_quando_existem():
    p = pendentes_com(
        [
            {"autor": "bot", "conteudo": "Texto normal", "criado_em": "2026-03-04T17:00:00Z"},
            {
                "autor": "bot",
                "conteudo": "Confirma sua consulta?",
                "criado_em": "2026-03-04T17:10:00Z",
                "botoes": [{"id": "a", "titulo": "Confirmar"}, {"id": "b", "titulo": "Remarcar"}],
            },
        ]
    )
    prompt = montar_prompt(p, AGORA)
    assert prompt.count("botões") == 1
    assert "[mensagem enviada com os botões: Confirmar, Remarcar]" in prompt
    assert prompt.index("Confirma sua consulta?") < prompt.index("botões: Confirmar")

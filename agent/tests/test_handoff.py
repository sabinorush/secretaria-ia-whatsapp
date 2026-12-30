"""Testes unitários de transferir_humano, travas pós-transferência e saudação repetida."""

import json
from datetime import datetime, timedelta

import httpx
import pytest

from agenda_falsa import AGORA, AgendaFalsa
from agente.cliente_api import ClienteApi
from agente.contexto import (
    MENSAGEM_TRANSFERENCIA,
    ContextoAgente,
    montar_prompt,
    remover_saudacao_repetida,
)
from agente.modelos import JobConversa, Pendentes
from agente.motor_claude import ErroAgente
from agente.processamento import processar, tratar_job

JOB = JobConversa(conversaId="c1", clinicaId="k1")


def conversa(nome="Ana", historico=None) -> Pendentes:
    return Pendentes.model_validate(
        {
            "conversa": {"id": "c1", "modo": "bot"},
            "clinica": {"id": "k1", "nome": "Clínica Demo Sorriso"},
            "paciente": {"id": "p1", "nome": nome, "telefone": "5511988887777"},
            "mensagens": [{"id": "m1", "conteudo": "oi", "criado_em": "2026-03-04T17:29:00Z"}],
            "historico": historico or [],
        }
    )


class ApiHandoff:
    """API falsa: agenda + /internal/handoff com resposta configurável."""

    def __init__(self, status=200, corpo=None):
        self.agenda = AgendaFalsa()
        self.status = status
        self.corpo = corpo
        self.handoffs: list[dict] = []
        self.mensagens: list[dict] = []

    def handler(self, req: httpx.Request) -> httpx.Response:
        if req.url.path == "/internal/handoff":
            self.handoffs.append(json.loads(req.content))
            corpo = self.corpo or {"conversaId": "c1", "modo": "humano"}
            return httpx.Response(self.status, json=corpo)
        if AgendaFalsa.rotas(req.url.path):
            return self.agenda.responder(req)
        if req.method == "GET":
            return httpx.Response(200, json=conversa().model_dump(mode="json"))
        if req.url.path == "/internal/mensagens":
            self.mensagens.append(json.loads(req.content))
            return httpx.Response(201, json={"id": "r1"})
        return httpx.Response(404, json={"erro": "nao_encontrado"})

    def api(self) -> ClienteApi:
        return ClienteApi("http://fake", "t", transport=httpx.MockTransport(self.handler))

    def contexto(self, nome="Ana") -> ContextoAgente:
        return ContextoAgente(self.api(), conversa(nome), agora=AGORA)


async def test_transferir_chama_endpoint_com_ids_do_contexto():
    fake = ApiHandoff()
    ctx = fake.contexto()
    saida = json.loads(await ctx.transferir_humano("pedido_paciente", "  Ana quer atendente  "))
    assert saida["transferido"] is True and ctx.transferido
    assert fake.handoffs == [
        {
            "conversaId": "c1",
            "clinicaId": "k1",
            "motivo": "pedido_paciente",
            "resumo": "Ana quer atendente",
        }
    ]


@pytest.mark.parametrize("motivo", ["", "urgente", "PEDIDO_PACIENTE", "outro motivo"])
async def test_motivo_invalido_e_rejeitado_sem_chamar_a_api(motivo):
    fake = ApiHandoff()
    ctx = fake.contexto()
    saida = json.loads(await ctx.transferir_humano(motivo, "resumo"))
    assert saida["erro"] == "motivo_invalido"
    assert not ctx.transferido and fake.handoffs == [] and ctx.erro_infra is None


async def test_resumo_vazio_e_rejeitado_e_longo_e_truncado():
    fake = ApiHandoff()
    ctx = fake.contexto()
    assert json.loads(await ctx.transferir_humano("outro", "   "))["erro"] == "resumo_obrigatorio"
    assert fake.handoffs == []
    await ctx.transferir_humano("outro", "x" * 3000)
    assert len(fake.handoffs[0]["resumo"]) == 1000


async def test_depois_de_transferir_agenda_recusa_alteracoes():
    fake = ApiHandoff()
    ctx = fake.contexto()
    horario = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    fake.agenda.semear_consulta("c9", "pr1", "pf1", AGORA + timedelta(days=5), pac="p1")
    await ctx.transferir_humano("urgencia", "dor forte")
    fake.agenda.chamadas.clear()

    nome_prof = horario["profissional"]["nome"]
    r1 = json.loads(await ctx.agendar(horario["inicio"], nome_prof, "limpeza"))
    r2 = json.loads(await ctx.remarcar("c9", horario["inicio"], nome_prof))
    r3 = json.loads(await ctx.cancelar("c9", "viagem"))
    for r in (r1, r2, r3):
        assert r["erro"] == "conversa_transferida"
    assert fake.agenda.chamadas == []  # nenhuma chamada à API de agenda
    assert fake.agenda.consultas["c9"]["status"] == "agendada"
    assert ctx.erro_infra is None
    assert [t.nome for t in ctx.tool_calls][-3:] == ["agendar", "remarcar", "cancelar"]


async def test_antes_de_transferir_agenda_funciona():
    fake = ApiHandoff()
    ctx = fake.contexto()
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["consulta"]["status"] == "agendada"


@pytest.mark.parametrize("status", [500, 503])
async def test_falha_do_endpoint_nao_vira_transferencia(status):
    fake = ApiHandoff(status=status, corpo={"erro": "x"})
    ctx = fake.contexto()
    saida = await ctx.transferir_humano("pedido_paciente", "quer atendente")
    assert saida.startswith("ERRO") and "transferido" not in saida
    assert not ctx.transferido
    assert ctx.erro_infra is not None
    assert ctx.tool_calls[0].nome == "transferir_humano"


async def test_falha_de_rede_nao_vira_transferencia():
    def handler(req):
        raise httpx.ConnectError("sem rede")

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    ctx = ContextoAgente(api, conversa(), agora=AGORA)
    assert (await ctx.transferir_humano("outro", "x")).startswith("ERRO")
    assert not ctx.transferido and ctx.erro_infra is not None


async def test_falha_do_endpoint_faz_o_job_ir_para_retry_sem_responder():
    fake = ApiHandoff(status=503, corpo={"erro": "indisponivel"})

    async def motor(ctx, prompt):
        await ctx.transferir_humano("pedido_paciente", "quer atendente")
        return "Pronto, transferi você!"

    with pytest.raises(ErroAgente):
        await tratar_job(fake.api(), JOB, "j1", motor)
    assert fake.mensagens == []


async def test_404_conversa_nao_encontrada_volta_ao_modelo():
    fake = ApiHandoff(status=404, corpo={"erro": "conversa_nao_encontrada"})
    ctx = fake.contexto()
    saida = json.loads(await ctx.transferir_humano("outro", "x"))
    assert saida["erro"] == "conversa_nao_encontrada" and not ctx.transferido


async def test_200_sem_modo_humano_nao_conta_como_transferido():
    fake = ApiHandoff(corpo={"conversaId": "c1", "modo": "bot"})
    ctx = fake.contexto()
    assert (await ctx.transferir_humano("outro", "x")).startswith("ERRO")
    assert not ctx.transferido


async def test_mensagem_padrao_quando_modelo_nao_escreve_depois_de_transferir():
    fake = ApiHandoff()

    async def motor(ctx, prompt):
        await ctx.transferir_humano("urgencia", "dor forte desde ontem")
        return "   "

    assert await tratar_job(fake.api(), JOB, "j1", motor) == "r1"
    msg = fake.mensagens[0]
    assert msg["conteudo"] == MENSAGEM_TRANSFERENCIA
    assert "recep" in msg["conteudo"].lower()


async def test_sem_transferir_texto_vazio_continua_sendo_erro():
    async def motor(ctx, prompt):
        return ""

    with pytest.raises(ErroAgente):
        await processar(conversa(), ApiHandoff().api(), motor)


async def test_motor_falha_depois_de_transferir_ainda_responde():
    fake = ApiHandoff()

    async def motor(ctx, prompt):
        await ctx.transferir_humano("reclamacao", "reclamou do atendimento")
        raise ErroAgente("estourou os turnos")

    resp = await processar(conversa(), fake.api(), motor)
    assert resp.conteudo == MENSAGEM_TRANSFERENCIA and resp.transferido


async def test_motor_falha_sem_transferir_continua_propagando():
    async def motor(ctx, prompt):
        raise ErroAgente("limite")

    with pytest.raises(ErroAgente):
        await processar(conversa(), ApiHandoff().api(), motor)


async def test_tool_calls_registram_a_transferencia():
    fake = ApiHandoff()

    async def motor(ctx, prompt):
        await ctx.transferir_humano("duvida_clinica", "pergunta sobre remédio para dor")
        return "A recepção vai continuar o atendimento por aqui."

    await tratar_job(fake.api(), JOB, "j1", motor)
    msg = fake.mensagens[0]
    assert msg["conteudo"] == "A recepção vai continuar o atendimento por aqui."
    tc = msg["toolCalls"]
    assert [t["nome"] for t in tc] == ["transferir_humano"]
    assert tc[0]["entrada"] == {
        "motivo": "duvida_clinica",
        "resumo": "pergunta sobre remédio para dor",
    }
    assert "transferido" in tc[0]["saida"] and isinstance(tc[0]["duracao_ms"], int)


# --- saudação repetida ---


def com_historico(nome="Gustavo", minutos_atras=10, autor="bot") -> Pendentes:
    quando: datetime = AGORA - timedelta(minutes=minutos_atras)
    return conversa(
        nome,
        [
            {
                "autor": "paciente",
                "conteudo": "oi",
                "criado_em": (quando - timedelta(seconds=5)).isoformat(),
            },
            {
                "autor": autor,
                "conteudo": "Olá, Gustavo! Sou a secretária.",
                "criado_em": quando.isoformat(),
            },
        ],
    )


@pytest.mark.parametrize(
    "texto,esperado",
    [
        ("Olá, Gustavo! Claro, a limpeza custa R$ 187.", "Claro, a limpeza custa R$ 187."),
        ("Oi, Gustavo! Posso confirmar?", "Posso confirmar?"),
        ("Olá! Tudo certo, agendei.", "Tudo certo, agendei."),
        ("Bom dia, gustavo, segue o endereço.", "Segue o endereço."),
        ("Boa tarde! Quer outro horário?", "Quer outro horário?"),
        ("Oi", "Oi"),  # só a saudação: mantém o original
        ("Olá, Gustavo!", "Olá, Gustavo!"),
        ("Oitenta reais a limpeza.", "Oitenta reais a limpeza."),  # "Oi" dentro de palavra
        ("Claro, Gustavo, a limpeza custa R$ 187.", "Claro, Gustavo, a limpeza custa R$ 187."),
    ],
)
def test_remove_saudacao_quando_conversa_em_andamento(texto, esperado):
    assert remover_saudacao_repetida(texto, com_historico(), AGORA) == esperado


def test_primeira_resposta_mantem_saudacao():
    texto = "Olá, Gustavo! Sou a secretária virtual."
    assert remover_saudacao_repetida(texto, conversa("Gustavo"), AGORA) == texto


def test_historico_so_com_paciente_mantem_saudacao():
    c = com_historico(autor="paciente")
    texto = "Olá, Gustavo! Sou a secretária virtual."
    assert remover_saudacao_repetida(texto, c, AGORA) == texto


def test_retomada_depois_de_muitas_horas_mantem_saudacao():
    texto = "Olá, Gustavo! Que bom falar de novo."
    assert remover_saudacao_repetida(texto, com_historico(minutos_atras=60 * 8), AGORA) == texto
    recente = com_historico(minutos_atras=60 * 5)
    assert remover_saudacao_repetida(texto, recente, AGORA) == "Que bom falar de novo."


def test_criado_em_sem_fuso_e_tratado_como_utc():
    c = conversa(
        "Gustavo", [{"autor": "bot", "conteudo": "oi", "criado_em": "2026-03-04T17:00:00"}]
    )
    assert remover_saudacao_repetida("Olá! Certo.", c, AGORA) == "Certo."


async def test_processar_remove_saudacao_repetida_e_marca():
    async def motor(ctx, prompt):
        return "Olá, Gustavo! Sua consulta está marcada."

    r = await processar(com_historico(), ApiHandoff().api(), motor, agora=AGORA)
    assert r.conteudo == "Sua consulta está marcada." and r.saudacao_removida


async def test_processar_primeira_resposta_nao_remove():
    async def motor(ctx, prompt):
        return "Olá! Sou a secretária virtual da clínica."

    r = await processar(conversa(), ApiHandoff().api(), motor, agora=AGORA)
    assert r.conteudo.startswith("Olá!") and not r.saudacao_removida


def test_prompt_de_conversa_em_andamento_reforca_no_fim():
    p = montar_prompt(com_historico(), AGORA)
    assert p.splitlines()[-1].startswith("Escreva a próxima resposta")
    assert "NÃO comece com saudação" in p
    assert "NÃO comece com saudação" not in montar_prompt(conversa(), AGORA)

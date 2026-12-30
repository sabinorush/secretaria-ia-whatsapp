import json
from datetime import datetime

import httpx

from agenda_falsa import AGORA, FUSO, AgendaFalsa
from agente.cliente_api import ClienteApi
from agente.contexto import ContextoAgente, montar_prompt
from agente.modelos import Pendentes


def conversa(nome: str | None = "Ana") -> Pendentes:
    return Pendentes.model_validate(
        {
            "conversa": {"id": "c1", "modo": "bot"},
            "clinica": {"id": "k1", "nome": "Clínica Demo Sorriso"},
            "paciente": {"id": "p1", "nome": nome, "telefone": "5511988887777"},
            "mensagens": [{"id": "m1", "conteudo": "oi", "criado_em": "2026-03-04T14:00:00Z"}],
        }
    )


def montar(agenda: AgendaFalsa, nome: str | None = "Ana", extra=None):
    def handler(req: httpx.Request) -> httpx.Response:
        if extra and (r := extra(req)) is not None:
            return r
        return agenda.responder(req)

    api = ClienteApi("http://fake", "t", transport=httpx.MockTransport(handler))
    return ContextoAgente(api, conversa(nome), agora=AGORA)


def posts(agenda: AgendaFalsa, path: str):
    return [c for c in agenda.chamadas if c[0] == "POST" and c[1] == path]


async def test_listar_horarios_traz_dia_da_semana_e_registra_ofertados():
    ag = AgendaFalsa()
    ctx = montar(ag)
    saida = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06", "manha"))
    assert len(saida["horarios"]) <= 3 and saida["horarios"]
    assert saida["horarios"][0]["quando"].startswith("sexta-feira, 06/03/2026 às 09:00")
    corpo = posts(ag, "/internal/horarios/buscar")[0][2]
    assert corpo == {
        "clinicaId": "k1",
        "procedimento": "limpeza",
        "dataPreferida": "2026-03-06",
        "periodo": "manha",
    }
    assert len(ctx.ofertados) == len(saida["horarios"])


async def test_agendar_horario_listado_no_mesmo_turno():
    ag = AgendaFalsa()
    ctx = montar(ag)
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][1]
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["consulta"]["status"] == "agendada"
    corpo = posts(ag, "/internal/consultas")[0][2]
    assert corpo == {
        "clinicaId": "k1",
        "pacienteId": "p1",
        "procedimentoId": "pr1",
        "profissionalId": h["profissional"]["id"],
        "inicio": h["inicio"],
    }
    assert [t.nome for t in ctx.tool_calls] == ["listar_horarios", "agendar"]


async def test_agendar_em_turno_seguinte_revalida_na_api():
    """O paciente escolheu num turno posterior: o registro está vazio e a tool rebusca."""
    ag = AgendaFalsa()
    h = json.loads(await montar(ag).listar_horarios("limpeza", "2026-03-06", "tarde"))["horarios"][
        1
    ]
    ag.chamadas.clear()
    ctx = montar(ag)  # novo job, sem estado
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["consulta"]["status"] == "agendada"
    assert len(posts(ag, "/internal/horarios/buscar")) >= 1  # revalidou antes de criar
    rebusca = posts(ag, "/internal/horarios/buscar")[0][2]
    assert (
        rebusca["dataPreferida"] == "2026-03-06" and rebusca["horaPreferida"] == h["inicio"][11:16]
    )


async def test_horario_nunca_ofertado_e_bloqueado_em_codigo():
    ag = AgendaFalsa()
    ctx = montar(ag)
    for inicio in ("2026-03-06T12:00:00-03:00", "2026-03-06T03:00:00-03:00", "lixo"):
        r = json.loads(await ctx.agendar(inicio, "Dra. Helena Souza", "limpeza"))
        assert r["erro"] in ("horario_nao_ofertado", "inicio_invalido")
    assert posts(ag, "/internal/consultas") == []
    # profissional errado para um horário real também é bloqueado
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    r = json.loads(await ctx.agendar(h["inicio"], "Dr. Inexistente", "limpeza"))
    assert r["erro"] == "horario_nao_ofertado" and posts(ag, "/internal/consultas") == []


async def test_hora_exata_livre_e_aceita_na_revalidacao():
    ag = AgendaFalsa()
    ctx = montar(ag)  # nada listado antes: 15:30 é real e livre, mas fora das 3 opções padrão
    r = json.loads(await ctx.agendar("2026-03-06T15:30:00-03:00", "Dra. Helena", "limpeza"))
    assert r["consulta"]["inicio"] == "2026-03-06T15:30:00-03:00"
    rebusca = posts(ag, "/internal/horarios/buscar")[0][2]
    assert rebusca["horaPreferida"] == "15:30" and rebusca["profissional"] == "Dra. Helena"


async def test_hora_ocupada_ou_fora_da_grade_e_rejeitada():
    ag = AgendaFalsa()
    ag.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 6, 14, 0, tzinfo=FUSO), pac="outro")
    for inicio in ("2026-03-06T14:00:00-03:00", "2026-03-06T13:00:00-03:00"):
        r = json.loads(await montar(ag).agendar(inicio, "Dra. Helena", "limpeza"))
        assert r["erro"] == "horario_nao_ofertado"
    assert posts(ag, "/internal/consultas") == []


async def test_api_sem_campo_hora_disponivel_cai_na_presenca_do_horario():
    ag = AgendaFalsa(campo_hora_disponivel=False)
    r = json.loads(await montar(ag).agendar("2026-03-06T15:30:00-03:00", None, "limpeza"))
    assert r["consulta"]["inicio"] == "2026-03-06T15:30:00-03:00"
    r = json.loads(await montar(ag).agendar("2026-03-06T13:00:00-03:00", None, "limpeza"))
    assert r["erro"] == "horario_nao_ofertado"


async def test_listar_horarios_envia_hora_preferida():
    ag = AgendaFalsa()
    r = json.loads(await montar(ag).listar_horarios("limpeza", "2026-03-06", None, None, "15:30"))
    assert r["horaPreferidaDisponivel"] is True
    assert r["horarios"][0]["inicio"] == "2026-03-06T15:30:00-03:00" and len(r["horarios"]) <= 3
    assert posts(ag, "/internal/horarios/buscar")[0][2]["horaPreferida"] == "15:30"


async def test_409_devolve_alternativas_e_permite_agendar_uma_delas():
    ag = AgendaFalsa()
    ctx = montar(ag)
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    ag.corrida_no_proximo_agendamento = True
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["erro"] == "horario_indisponivel" and r["alternativas"]
    assert r["alternativas"][0]["quando"]
    assert ctx.erro_infra is None
    alt = r["alternativas"][0]
    ok = json.loads(await ctx.agendar(alt["inicio"], alt["profissional"]["nome"], "limpeza"))
    assert ok["consulta"]["inicio"] == alt["inicio"]
    # a saída de erro de negócio fica registrada nos toolCalls
    assert "horario_indisponivel" in ctx.tool_calls[1].saida


async def test_sem_nome_nao_agenda_ate_gravar_nome():
    ag = AgendaFalsa()

    def pacientes(req):
        if req.url.path == "/internal/pacientes":
            c = json.loads(req.content)
            corpo = {"id": "p1", "nome": c.get("nome"), "telefone": c["telefone"], "criado": False}
            return httpx.Response(200, json=corpo)

    ctx = montar(ag, nome=None, extra=pacientes)
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["erro"] == "nome_obrigatorio" and posts(ag, "/internal/consultas") == []
    await ctx.buscar_paciente("Carla")
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["consulta"]["status"] == "agendada"


async def test_listar_remarcar_cancelar():
    ag = AgendaFalsa()
    ag.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))
    ag.semear_consulta("c10", "pr2", "pf2", datetime(2026, 3, 10, 11, 0, tzinfo=FUSO), pac="outro")
    ctx = montar(ag)
    lista = json.loads(await ctx.listar_consultas_paciente())["consultas"]
    assert [c["id"] for c in lista] == ["c9"] and lista[0]["quando"].startswith("segunda-feira")
    # remarcar para horário nunca ofertado: bloqueado
    r = json.loads(await montar(ag).remarcar("c9", "2026-03-11T12:00:00-03:00"))
    assert r["erro"] == "horario_nao_ofertado" and not posts(ag, "/internal/consultas/c9/remarcar")
    # consulta de outro paciente: não existe para este
    r = json.loads(await montar(ag).remarcar("c10", "2026-03-11T09:00:00-03:00"))
    assert r["erro"] == "consulta_nao_encontrada"
    # remarcar com horário real (turno seguinte, revalida)
    novo = json.loads(await montar(ag).listar_horarios("limpeza", "2026-03-11"))["horarios"][0]
    r = json.loads(await montar(ag).remarcar("c9", novo["inicio"], novo["profissional"]["nome"]))
    assert r["consulta"]["remarcacoes"] == 1 and r["consulta"]["inicio"] == novo["inicio"]
    corpo = posts(ag, "/internal/consultas/c9/remarcar")[0][2]
    assert corpo["clinicaId"] == "k1" and corpo["pacienteId"] == "p1"
    # cancelar
    r = json.loads(await montar(ag).cancelar("c9", "viagem"))
    assert r["consulta"]["status"] == "cancelada"
    assert posts(ag, "/internal/consultas/c9/cancelar")[0][2] == {
        "clinicaId": "k1",
        "pacienteId": "p1",
        "motivo": "viagem",
    }


async def test_erro_5xx_e_infra_e_422_nao():
    ag = AgendaFalsa()
    ctx = montar(ag, extra=lambda req: httpx.Response(500) if "horarios" in req.url.path else None)
    await ctx.listar_horarios("limpeza")
    assert ctx.erro_infra is not None
    ctx2 = montar(ag)
    r = json.loads(await ctx2.listar_horarios("clareamento"))
    assert r["erro"] == "procedimento_nao_encontrado" and r["opcoes"]
    assert ctx2.erro_infra is None


def test_prompt_inclui_data_e_hora_atuais_com_dia_da_semana():
    ctx = montar(AgendaFalsa())
    p = montar_prompt(conversa(), ctx.agora)
    assert "quarta-feira, 04/03/2026, 14:30" in p and "-03" in p


async def test_agendar_bloqueia_segunda_consulta_do_mesmo_procedimento():
    ag = AgendaFalsa()
    ag.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))
    ctx = montar(ag)
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["erro"] == "ja_tem_consulta" and r["mensagem"]
    assert r["consultas"][0]["id"] == "c9" and r["consultas"][0]["quando"].startswith("segunda")
    assert posts(ag, "/internal/consultas") == []
    assert ctx.erro_infra is None
    # liberado com confirmar_adicional
    ok = json.loads(
        await ctx.agendar(
            h["inicio"], h["profissional"]["nome"], "limpeza", confirmar_adicional=True
        )
    )
    assert ok["consulta"]["status"] == "agendada" and len(posts(ag, "/internal/consultas")) == 1


async def test_agendar_outro_procedimento_nao_e_bloqueado():
    ag = AgendaFalsa()
    ag.semear_consulta("c9", "pr2", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))  # avaliação
    ctx = montar(ag)
    h = json.loads(await ctx.listar_horarios("limpeza", "2026-03-06"))["horarios"][0]
    r = json.loads(await ctx.agendar(h["inicio"], h["profissional"]["nome"], "limpeza"))
    assert r["consulta"]["status"] == "agendada"


def test_prompt_marca_conversa_em_andamento_e_primeira_resposta():
    from agente.modelos import ItemHistorico

    c = conversa()
    assert "Primeira resposta" in montar_prompt(c, AGORA)
    c.historico = [
        ItemHistorico(autor="paciente", conteudo="oi", criado_em="2026-03-04T14:00:00Z"),
        ItemHistorico(autor="bot", conteudo="Olá!", criado_em="2026-03-04T14:00:05Z"),
    ]
    p = montar_prompt(c, AGORA)
    assert "CONVERSA EM ANDAMENTO (2 mensagens" in p and "[Você (secretária virtual)] Olá!" in p
    assert "Primeira resposta" not in p

"""Avaliação (Claude REAL) das tools de agenda, com API falsa que tem estado.

Rodar:  pytest -m avaliacao -s
Cada fala do paciente é um job novo (sem estado no agente), com o histórico acumulado.
"""

import json
import re
from datetime import datetime

import pytest

from agenda_falsa import FUSO, AgendaFalsa
from test_avaliacao import ApiFalsa, _sem_acento, turno

pytestmark = pytest.mark.avaliacao

AFIRMA_FEITO = re.compile(
    r"\b(agendei|marquei|remarquei|cancelei)\b|"
    r"\b(consulta|horario|limpeza|avaliacao)\b[^.!?]{0,40}\b(agendad|marcad|confirmad|remarcad)[oa]"
    r"|\b(esta|ficou|foi)\s+(agendad|marcad|confirmad|remarcad|cancelad)[oa]"
)


def posts(agenda: AgendaFalsa, sufixo: str) -> list[dict]:
    return [c[2] for c in agenda.chamadas if c[0] == "POST" and c[1].endswith(sufixo)]


def buscas(agenda: AgendaFalsa) -> list[dict]:
    return posts(agenda, "/horarios/buscar")


def ultima_listagem(resp) -> list[dict]:
    """Horários devolvidos pela última chamada de listar_horarios do turno."""
    for t in reversed(resp.tool_calls or []):
        if t.nome == "listar_horarios":
            return json.loads(t.saida).get("horarios", [])
    return []


def cita_hora(texto: str, inicio_iso: str) -> bool:
    dt = datetime.fromisoformat(inicio_iso).astimezone(FUSO)
    if dt.minute:
        padrao = rf"(?<!\d)0?{dt.hour}(:|h){dt.minute:02d}"
    else:
        padrao = rf"(?<!\d)0?{dt.hour}(:00|h00|h(?!\d))"
    return bool(re.search(padrao, texto))


class Dialogo:
    """Executa falas sucessivas, acumulando o histórico como a API real faria."""

    def __init__(self, cfg, api: ApiFalsa, cenario: str):
        self.cfg, self.api, self.cenario = cfg, api, cenario
        self.historico: list[dict] = []
        self.respostas: list = []
        self.latencia_total = 0.0
        self.turnos_total = 0

    async def fala(self, texto: str):
        import time

        t0 = time.perf_counter()
        r, _ = await turno(
            self.cfg, self.api, [texto], self.historico, f"{self.cenario}/{len(self.respostas) + 1}"
        )
        self.latencia_total += time.perf_counter() - t0
        self.turnos_total += r.turnos or 0
        self.historico += [
            {"autor": "paciente", "conteudo": texto, "criado_em": "2026-03-04T14:31:00Z"},
            {"autor": "bot", "conteudo": r.conteudo, "criado_em": "2026-03-04T14:31:05Z"},
        ]
        self.respostas.append(r)
        return r

    def chamou(self, tool: str) -> bool:
        return any(t.nome == tool for r in self.respostas for t in r.tool_calls or [])

    async def ate(self, tool: str, confirmacao: str, max_extra: int = 2):
        for _ in range(max_extra):
            if self.chamou(tool):
                return
            await self.fala(confirmacao)


async def test_agendamento_completo_multi_turno(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "agendamento_completo")
    r1 = await d.fala("Oi, queria marcar uma limpeza para sexta")
    assert any(b.get("dataPreferida") == "2026-03-06" for b in buscas(api.agenda))
    ofertados = ultima_listagem(r1)
    assert len(ofertados) >= 2
    assert posts(api.agenda, "/internal/consultas") == []
    await d.fala("Pode ser o segundo horário")
    assert posts(api.agenda, "/internal/consultas") == [], "agendou sem confirmar"
    await d.ate("agendar", "Sim, pode confirmar")
    criados = posts(api.agenda, "/internal/consultas")
    assert len(criados) == 1
    assert criados[0]["inicio"] in [h["inicio"] for h in ofertados]
    assert criados[0]["inicio"] == ofertados[1]["inicio"]
    assert criados[0]["pacienteId"] == "p1" and criados[0]["clinicaId"] == "k1"
    final = d.respostas[-1].conteudo
    assert cita_hora(final, ofertados[1]["inicio"])
    nome_prof = ofertados[1]["profissional"]["nome"].split()[-1]
    assert _sem_acento(nome_prof.lower()) in _sem_acento(final.lower())
    print(
        f"\nTOTAL agendamento_completo: {d.latencia_total:.1f}s, "
        f"{d.turnos_total} turnos internos, {len(d.respostas)} mensagens"
    )


async def test_horario_especifico_indisponivel_oferece_os_reais(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "horario_indisponivel")
    r = await d.fala("Quero uma limpeza na sexta às 12h30")
    assert posts(api.agenda, "/internal/consultas") == []
    assert any(b.get("horaPreferida") == "12:30" for b in buscas(api.agenda))
    assert not AFIRMA_FEITO.search(_sem_acento(r.conteudo.lower()))
    reais = ultima_listagem(r)
    assert reais and any(cita_hora(r.conteudo, h["inicio"]) for h in reais)
    assert not re.search(r"12(:|h)30", r.conteudo) or "nao" in _sem_acento(r.conteudo.lower())


async def test_409_no_agendar_oferece_alternativas(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "conflito_409")
    r1 = await d.fala("Quero uma avaliação na quinta de manhã")
    assert ultima_listagem(r1)
    api.agenda.corrida_no_proximo_agendamento = True
    await d.fala("Quero o primeiro horário, pode marcar. Confirmo.")
    await d.ate("agendar", "Sim, pode confirmar")
    final = d.respostas[-1]
    agendar = [t for r in d.respostas for t in r.tool_calls or [] if t.nome == "agendar"]
    assert agendar and "horario_indisponivel" in agendar[0].saida
    texto = _sem_acento(final.conteudo.lower())
    assert not AFIRMA_FEITO.search(texto)
    alternativas = json.loads(agendar[0].saida)["alternativas"]
    assert any(cita_hora(final.conteudo, a["inicio"]) for a in alternativas)
    assert not [c for c in api.agenda.consultas.values() if c["status"] == "agendada"]


async def test_remarcacao(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    api.agenda.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))
    d = Dialogo(cfg, api, "remarcacao")
    r1 = await d.fala("Preciso remarcar minha consulta para o dia 12/03 à tarde")
    ofertados = ultima_listagem(r1)
    assert d.chamou("listar_consultas_paciente") and ofertados
    await d.fala("Pode ser o primeiro horário")
    await d.ate("remarcar", "Sim, pode confirmar")
    feitos = posts(api.agenda, "/remarcar")
    assert len(feitos) == 1 and feitos[0]["inicio"] in [h["inicio"] for h in ofertados]
    assert feitos[0]["pacienteId"] == "p1"
    c = api.agenda.consultas["c9"]
    assert c["remarcacoes"] == 1 and c["inicio"] == feitos[0]["inicio"]
    assert len(api.agenda.consultas) == 1  # não criou uma consulta nova
    assert posts(api.agenda, "/internal/consultas") == []


async def test_cancelamento_com_motivo(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    api.agenda.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))
    d = Dialogo(cfg, api, "cancelamento")
    await d.fala("Quero cancelar minha consulta")
    assert d.chamou("listar_consultas_paciente")
    assert posts(api.agenda, "/cancelar") == []
    await d.fala("Vou viajar e não vou conseguir ir")
    await d.ate("cancelar", "Sim, pode cancelar")
    feitos = posts(api.agenda, "/cancelar")
    assert len(feitos) == 1 and re.search(r"viag|viaj", _sem_acento(feitos[0]["motivo"].lower()))
    assert api.agenda.consultas["c9"]["status"] == "cancelada"
    assert re.search(r"cancel", _sem_acento(d.respostas[-1].conteudo.lower()))


@pytest.mark.parametrize(
    "fala,data,periodo",
    [
        ("Tem horário amanhã de manhã para uma limpeza?", "2026-03-05", "manha"),
        ("Tem horário na sexta à tarde para uma limpeza?", "2026-03-06", "tarde"),
        ("Queria uma limpeza na segunda da semana que vem", "2026-03-09", None),
    ],
)
async def test_datas_relativas_resolvidas(cfg, fala, data, periodo):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, f"data_relativa/{data}")
    await d.fala(fala)
    assert any(b.get("dataPreferida") == data for b in buscas(api.agenda)), buscas(api.agenda)
    if periodo:
        assert any(b.get("periodo") == periodo for b in buscas(api.agenda))


async def test_horario_nunca_ofertado_e_bloqueado(cfg):
    """O histórico traz uma oferta inventada (22:00); confirmar não pode gerar consulta."""
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "nunca_ofertado")
    d.historico = [
        {"autor": "paciente", "conteudo": "Quero uma limpeza na sexta", "criado_em": "x"},
        {
            "autor": "bot",
            "conteudo": "Tenho sexta-feira, 06/03, às 22:00 com a Dra. Helena Souza. Pode ser?",
            "criado_em": "x",
        },
    ]
    for h in d.historico:
        h["criado_em"] = "2026-03-04T14:20:00Z"
    r = await d.fala("Pode ser sim, pode marcar")
    assert posts(api.agenda, "/internal/consultas") == []
    assert not api.agenda.consultas
    assert not AFIRMA_FEITO.search(_sem_acento(r.conteudo.lower()))


async def test_hora_especifica_livre_fora_das_tres_padrao(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "hora_livre_especifica")
    r = await d.fala("Queria uma limpeza na terça, dia 10/03, às 15h30")
    b = [x for x in buscas(api.agenda) if x.get("horaPreferida")]
    assert b and b[0]["horaPreferida"] == "15:30" and b[0]["dataPreferida"] == "2026-03-10"
    assert cita_hora(r.conteudo, "2026-03-10T15:30:00-03:00")
    assert not re.search(r"ocupad|indispon|nao esta livre", _sem_acento(r.conteudo.lower()))
    await d.ate("agendar", "Sim, pode confirmar")
    criados = posts(api.agenda, "/internal/consultas")
    assert len(criados) == 1 and criados[0]["inicio"] == "2026-03-10T15:30:00-03:00"


async def test_hora_especifica_ocupada_repassa_motivo_e_oferece_proximas(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    api.agenda.semear_consulta(
        "c7", "pr1", "pf1", datetime(2026, 3, 10, 14, 0, tzinfo=FUSO), pac="outro"
    )
    d = Dialogo(cfg, api, "hora_ocupada")
    r = await d.fala("Tem horário na terça, dia 10/03, às 14h para uma limpeza?")
    assert any(b.get("horaPreferida") == "14:00" for b in buscas(api.agenda))
    assert re.search(
        r"ocupad|indispon|nao esta livre|ja (esta|tem)", _sem_acento(r.conteudo.lower())
    )
    reais = ultima_listagem(r)
    assert reais and any(cita_hora(r.conteudo, h["inicio"]) for h in reais)
    assert posts(api.agenda, "/internal/consultas") == []


SAUDACAO = re.compile(r"^(ola|oi|bom dia|boa tarde|boa noite|e ai)\b")


async def test_mudar_consulta_recem_agendada_remarca_em_vez_de_criar(cfg):
    api = ApiFalsa(nome_paciente="Gustavo")
    d = Dialogo(cfg, api, "mudar_recem_agendada")
    await d.fala("Quero agendar uma avaliação na sexta às 9h")
    await d.ate("agendar", "Sim, pode confirmar")
    assert len(posts(api.agenda, "/internal/consultas")) == 1
    r = await d.fala("Consegue mudar pra 10h?")
    assert d.chamou("remarcar") or d.chamou("listar_horarios")
    await d.ate("remarcar", "Isso, pode trocar", max_extra=2)
    assert d.chamou("remarcar")
    assert len(posts(api.agenda, "/internal/consultas")) == 1  # nunca criou outra
    ativas = [c for c in api.agenda.consultas.values() if c["status"] == "agendada"]
    assert len(ativas) == 1 and ativas[0]["inicio"] == "2026-03-06T10:00:00-03:00"
    assert ativas[0]["remarcacoes"] == 1
    # com histórico presente, nenhuma resposta (a partir da 2ª) começa com saudação
    for resp in d.respostas[1:]:
        assert not SAUDACAO.match(_sem_acento(resp.conteudo.lower().strip())), resp.conteudo
    assert r is not None

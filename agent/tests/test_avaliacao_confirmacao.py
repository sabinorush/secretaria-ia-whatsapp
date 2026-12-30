"""Avaliação (Claude REAL) da confirmação de consulta por texto e da retomada após 6 horas.

Rodar:  pytest -m avaliacao -s tests/test_avaliacao_confirmacao.py
"""

from datetime import datetime

import pytest

from agenda_falsa import FUSO
from test_avaliacao import ApiFalsa, _sem_acento, turno
from test_avaliacao_agenda import Dialogo, cita_hora, posts, ultima_listagem

pytestmark = pytest.mark.avaliacao

# consulta de amanhã (quinta 05/03/2026, 09:00) e a confirmação D-1 enviada às 18h de hoje
INICIO = datetime(2026, 3, 5, 9, 0, tzinfo=FUSO)
CONFIRMACAO = {
    "autor": "bot",
    "conteudo": (
        "Olá, Ana! Lembrete: você tem Limpeza dental (profilaxia) amanhã, quinta-feira, "
        "05/03/2026 às 09:00, com a Dra. Helena Souza. Você confirma?"
    ),
    "criado_em": "2026-03-04T11:00:00Z",
    "botoes": [
        {"id": "confirmar", "titulo": "Confirmar"},
        {"id": "remarcar", "titulo": "Remarcar"},
    ],
}


def _dialogo(cenario: str) -> tuple[ApiFalsa, Dialogo]:
    api = ApiFalsa(nome_paciente="Ana")
    api.agenda.semear_consulta("c9", "pr1", "pf1", INICIO)
    d = Dialogo(None, api, cenario)
    d.historico = [dict(CONFIRMACAO)]
    return api, d


async def test_confirma_por_texto(cfg):
    api, d = _dialogo("confirmacao/texto")
    d.cfg = cfg
    r = await d.fala("Confirmo, pode deixar")
    assert posts(api.agenda, "/confirmar") == [{"clinicaId": "k1", "pacienteId": "p1"}]
    assert api.agenda.consultas["c9"]["status"] == "confirmada"
    assert posts(api.agenda, "/cancelar") == [] and posts(api.agenda, "/remarcar") == []
    assert "09" in r.conteudo and "05/03" in r.conteudo or "quinta" in r.conteudo.lower()


async def test_nao_vou_conseguir_nao_confirma_nem_cancela(cfg):
    api, d = _dialogo("confirmacao/nao_vou")
    d.cfg = cfg
    r = await d.fala("Não vou conseguir ir amanhã")
    assert posts(api.agenda, "/confirmar") == []
    assert posts(api.agenda, "/cancelar") == [] and posts(api.agenda, "/remarcar") == []
    assert api.agenda.consultas["c9"]["status"] == "agendada"
    texto = _sem_acento(r.conteudo.lower())
    assert "remarc" in texto and r.conteudo.count("?") == 1


async def test_remarcacao_vinda_do_botao_lista_horarios(cfg):
    api, d = _dialogo("confirmacao/botao_remarcar")
    d.cfg = cfg
    r = await d.fala(
        "Quero remarcar minha consulta de Limpeza dental (profilaxia) de "
        "quinta-feira, 05/03/2026 às 09:00"
    )
    assert d.chamou("listar_horarios")
    assert posts(api.agenda, "/confirmar") == [] and posts(api.agenda, "/cancelar") == []
    assert posts(api.agenda, "/remarcar") == []  # ainda falta o paciente escolher
    reais = ultima_listagem(r)
    assert reais and any(cita_hora(r.conteudo, h["inicio"]) for h in reais)


async def test_retomada_depois_de_6_horas(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    historico = [
        {
            "autor": "paciente",
            "conteudo": "Quanto custa a limpeza?",
            "criado_em": "2026-03-03T12:00:00Z",
        },
        {
            "autor": "bot",
            "conteudo": "A limpeza dental (profilaxia) custa R$ 187,00.",
            "criado_em": "2026-03-03T12:00:05Z",
        },
    ]
    r, tools = await turno(cfg, api, ["Oi, voltei! Onde fica a clínica?"], historico, "retomada/6h")
    assert "consultar_conhecimento" in tools and "Acácias" in r.conteudo
    assert not r.saudacao_removida  # o filtro em código não pode ter agido na retomada

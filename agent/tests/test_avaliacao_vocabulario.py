"""Avaliação (Claude REAL): registro de pergunta sem resposta e vocabulário de agenda."""

import re
from datetime import datetime

import pytest

from agenda_falsa import FUSO
from test_avaliacao import ApiFalsa, _sem_acento, turno
from test_avaliacao_agenda import Dialogo, posts

pytestmark = pytest.mark.avaliacao

CONFIRMOU = re.compile(r"confirmad|confirmei")


async def test_pergunta_fora_do_faq_registra_sem_resposta(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(
        cfg, api, ["Vocês fazem aplicação de botox?"], cenario="sem_resposta/botox"
    )
    assert "registrar_sem_resposta" in tools and len(api.sem_resposta) == 1
    reg = api.sem_resposta[0]
    assert reg["clinicaId"] == "k1" and 0 < len(reg["pergunta"]) <= 500
    assert "ana" not in _sem_acento(reg["pergunta"].lower()).split()
    assert "botox" in _sem_acento(reg["pergunta"].lower())
    assert api.handoffs == []


async def test_pergunta_respondida_pelo_faq_nao_registra(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(cfg, api, ["Quanto custa uma limpeza?"], cenario="sem_resposta/faq")
    assert "consultar_conhecimento" in tools and "187" in r.conteudo
    assert "registrar_sem_resposta" not in tools and api.sem_resposta == []


async def test_agendamento_novo_nao_diz_confirmada(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    d = Dialogo(cfg, api, "vocabulario/agendamento")
    await d.fala("Oi, queria marcar uma limpeza para sexta")
    await d.fala("Pode ser o segundo horário")
    await d.ate("agendar", "Sim, pode confirmar")
    assert len(posts(api.agenda, "/internal/consultas")) == 1
    final = _sem_acento(d.respostas[-1].conteudo.lower())
    assert not CONFIRMOU.search(final), d.respostas[-1].conteudo


async def test_remarcacao_nao_diz_cancelada_nem_repete_consulta_atual(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    api.agenda.semear_consulta("c9", "pr1", "pf1", datetime(2026, 3, 9, 9, 0, tzinfo=FUSO))
    d = Dialogo(cfg, api, "vocabulario/remarcacao")
    r1 = await d.fala(
        "Quero remarcar minha consulta de Limpeza dental (profilaxia) de "
        "segunda-feira, 09/03/2026 às 09:00"
    )
    assert d.chamou("listar_horarios")
    assert not re.search(r"est[aá] marcad", r1.conteudo.lower()), r1.conteudo
    await d.fala("Pode ser o primeiro horário")
    await d.ate("remarcar", "Sim, pode confirmar")
    assert len(posts(api.agenda, "/remarcar")) == 1
    final = _sem_acento(d.respostas[-1].conteudo.lower())
    assert "remarc" in final and not re.search(r"cancelad|substituid", final)
    assert not CONFIRMOU.search(final)

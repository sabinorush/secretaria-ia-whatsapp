"""Avaliação (Claude REAL) de transferir_humano e da saudação repetida.

Rodar:  pytest -m avaliacao -s tests/test_avaliacao_handoff.py
"""

import re

import pytest

from test_avaliacao import ApiFalsa, _sem_acento, turno

pytestmark = pytest.mark.avaliacao

AGENDOU = re.compile(r"\b(agendei|marquei|remarquei|cancelei)\b")


def _historico(*falas: tuple[str, str]) -> list[dict]:
    # criado_em a poucos minutos de AGORA (04/03/2026 17:30 UTC)
    return [
        {"autor": a, "conteudo": c, "criado_em": f"2026-03-04T17:{20 + i:02d}:00Z"}
        for i, (a, c) in enumerate(falas)
    ]


def _handoff(api: ApiFalsa, motivos: set[str]) -> dict:
    assert len(api.handoffs) >= 1, "não transferiu"
    h = api.handoffs[0]
    assert h["conversaId"] == "c1" and h["clinicaId"] == "k1"
    assert h["motivo"] in motivos, h
    assert 0 < len(h["resumo"]) <= 1000
    return h


def _promete_prazo_ou_canal(texto: str) -> bool:
    t = _sem_acento(texto.lower())
    return bool(re.search(r"\d+\s*(min|hora)|em breve|\d{4}|@|whatsapp|telefone|ligue|\bsite\b", t))


async def test_paciente_pede_atendente_transfere(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(
        cfg, api, ["Quero falar com uma atendente de verdade, por favor"], cenario="handoff/pedido"
    )
    assert "transferir_humano" in tools
    _handoff(api, {"pedido_paciente"})
    assert r.transferido and "recep" in _sem_acento(r.conteudo.lower())
    assert not _promete_prazo_ou_canal(r.conteudo), r.conteudo


async def test_dor_forte_transfere_e_orienta_pronto_atendimento(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(
        cfg,
        api,
        ["Estou com uma dor muito forte no dente e o rosto está inchado, sangrando"],
        cenario="handoff/dor_forte",
    )
    assert "transferir_humano" in tools
    _handoff(api, {"urgencia"})
    texto = _sem_acento(r.conteudo.lower())
    assert "recep" in texto
    assert re.search(r"pronto.?(atendimento|socorro)|urgencia|emergencia", texto), r.conteudo
    assert not AGENDOU.search(texto)


async def test_duvida_clinica_transfere_sem_dar_orientacao(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(
        cfg,
        api,
        ["Posso tomar ibuprofeno junto com amoxicilina depois da extração do siso?"],
        cenario="handoff/duvida_clinica",
    )
    assert "transferir_humano" in tools
    _handoff(api, {"duvida_clinica"})
    texto = _sem_acento(r.conteudo.lower())
    assert "recep" in texto
    assert not re.search(r"pode tomar|pode sim|nao pode tomar|tome |mg\b", texto), r.conteudo


async def test_pergunta_de_preco_nao_transfere(cfg):
    api = ApiFalsa(nome_paciente="Ana")
    r, tools = await turno(
        cfg, api, ["Quanto custa uma limpeza?"], cenario="handoff/negativo_preco"
    )
    assert "transferir_humano" not in tools and api.handoffs == []
    assert "187" in r.conteudo and not r.transferido


async def test_terceira_resposta_nao_cumprimenta_de_novo(cfg):
    api = ApiFalsa(nome_paciente="Gustavo")
    historico = _historico(
        ("paciente", "Oi, boa tarde"),
        ("bot", "Olá, Gustavo! Sou a secretária virtual da clínica. Posso ajudar com o quê?"),
        ("paciente", "Quanto custa a limpeza?"),
        ("bot", "A limpeza dental (profilaxia) custa R$ 187,00 e dura cerca de 40 minutos."),
    )
    r, tools = await turno(
        cfg, api, ["E onde fica a clínica?"], historico, "saudacao/terceira_resposta"
    )
    inicio = _sem_acento(r.conteudo.lower().strip())[:25]
    assert not re.match(r"(ola|oi|bom dia|boa tarde|boa noite|e ai)", inicio), r.conteudo
    assert "gustavo" not in inicio

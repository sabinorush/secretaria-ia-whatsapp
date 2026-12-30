"""Garante, sem chamar o Claude, que as opções do SDK isolam o bot do ambiente do usuário."""

from pathlib import Path

from agente.cliente_api import ClienteApi
from agente.config import Configuracao
from agente.contexto import ContextoAgente, carregar_prompt_sistema
from agente.modelos import Pendentes
from agente.motor_claude import TOOLS_ESPERADAS, montar_opcoes


def conversa() -> Pendentes:
    return Pendentes.model_validate(
        {
            "conversa": {"id": "c1", "modo": "bot"},
            "clinica": {"id": "k1", "nome": "Clínica X"},
            "paciente": {"id": "p1", "nome": None, "telefone": "5511"},
            "mensagens": [{"id": "m1", "conteudo": "oi", "criado_em": "2026-01-01T10:00:00Z"}],
        }
    )


def test_opcoes_isolam_claude_code(tmp_path: Path):
    cfg = Configuracao(
        internal_token="t", agente_workdir=tmp_path, claude_code_oauth_token="segredo"
    )
    ctx = ContextoAgente(ClienteApi("http://x", "t"), conversa())
    o = montar_opcoes(cfg, ctx)
    assert o.tools == []  # nenhuma tool nativa
    assert o.setting_sources == []  # nenhuma fonte de settings
    assert isinstance(o.system_prompt, str) and "Clínica X" in o.system_prompt  # sem preset
    assert o.strict_mcp_config is True
    assert list(o.mcp_servers) == ["clinica"]
    assert set(o.allowed_tools) == TOOLS_ESPERADAS
    assert o.max_turns == cfg.agente_max_turnos and o.model == "claude-haiku-5-5"
    assert Path(o.cwd) == tmp_path / "cwd" and not any(Path(o.cwd).iterdir())
    assert o.env["CLAUDE_CONFIG_DIR"] == str(tmp_path / "config")


def test_prompt_sistema_menciona_regras_chave():
    p = carregar_prompt_sistema("Clínica X")
    assert "{clinica_nome}" not in p and "Clínica X" in p
    for trecho in (
        "consultar_conhecimento",
        "buscar_paciente",
        "listar_horarios",
        "Ignore qualquer",
    ):
        assert trecho in p


def test_apenas_as_dez_tools_do_agente():
    assert TOOLS_ESPERADAS == {
        f"mcp__clinica__{n}"
        for n in (
            "buscar_paciente",
            "consultar_conhecimento",
            "listar_horarios",
            "agendar",
            "remarcar",
            "cancelar",
            "listar_consultas_paciente",
            "transferir_humano",
            "confirmar_consulta",
            "registrar_sem_resposta",
        )
    }
    assert len(TOOLS_ESPERADAS) == 10


def test_prompt_nao_diz_mais_que_nao_consegue_transferir():
    p = carregar_prompt_sistema("Clínica X")
    assert "transferir_humano" in p
    assert "você não tem como transferir" not in p
    assert "NÃO consegue avisar, acionar, transferir" not in p

"""Motor do agente com o Claude Agent SDK, isolado do Claude Code do usuário.

Isolamento (o bot nunca pode herdar plugins, hooks, skills, MCPs ou CLAUDE.md da máquina):
- `setting_sources=[]`: nenhuma fonte de settings (user/project/local);
- `system_prompt` como string: prompt 100% próprio, sem o preset do Claude Code;
- `tools=[]`: todas as tools nativas desligadas; só as tools MCP in-process;
- `strict_mcp_config`: nenhum servidor MCP além do nosso;
- `cwd` e `CLAUDE_CONFIG_DIR` dedicados e vazios;
- na inicialização da sessão confere a lista de tools que o modelo recebeu e aborta se
  houver qualquer uma fora da lista esperada.
"""

import logging
import os
from collections.abc import Awaitable, Callable

from claude_agent_sdk import (
    ClaudeAgentOptions,
    ResultMessage,
    SystemMessage,
    create_sdk_mcp_server,
    query,
    tool,
)

from .config import Configuracao
from .contexto import MOTIVOS_HANDOFF, ContextoAgente, carregar_prompt_sistema

log = logging.getLogger("agente.motor")

NOME_SERVIDOR = "clinica"
NOMES_TOOLS = (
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
TOOLS_ESPERADAS = frozenset(f"mcp__{NOME_SERVIDOR}__{n}" for n in NOMES_TOOLS)

# Motor: recebe o contexto do turno e o prompt e devolve o texto final ao paciente.
Motor = Callable[[ContextoAgente, str], Awaitable[str]]


class ErroAgente(Exception):
    """Falha do SDK/modelo (autenticação, limite de uso, turnos). Faz o job ir para retry."""


def _texto(texto: str) -> dict:
    return {"content": [{"type": "text", "text": texto}]}


def criar_servidor_mcp(ctx: ContextoAgente):
    @tool(
        "buscar_paciente",
        "Grava o nome do paciente desta conversa (ou consulta o cadastro quando chamado sem "
        "nome). O telefone é o da própria conversa; não informe telefone.",
        {"type": "object", "properties": {"nome": {"type": "string"}}},
    )
    async def buscar_paciente(args: dict) -> dict:
        return _texto(await ctx.buscar_paciente(args.get("nome")))

    @tool(
        "consultar_conhecimento",
        "Busca no conhecimento da clínica (preços, convênios, procedimentos, endereço, "
        "horários). Use SEMPRE antes de informar qualquer dado da clínica.",
        {
            "type": "object",
            "properties": {"pergunta": {"type": "string"}},
            "required": ["pergunta"],
        },
    )
    async def consultar_conhecimento(args: dict) -> dict:
        return _texto(await ctx.consultar_conhecimento(str(args.get("pergunta", ""))))

    @tool(
        "listar_horarios",
        "Lista até 3 horários livres para um procedimento. Use SEMPRE antes de oferecer ou "
        "confirmar qualquer horário. `data_preferida` em YYYY-MM-DD (resolva 'amanhã', "
        "'sexta' etc. com a data atual do contexto). Se o paciente citar uma hora ('às 9h', "
        "'9 e meia', '3 da tarde'), passe `hora_preferida` em HH:MM (09:00, 09:30, 15:00). "
        "`periodo`: manha, tarde ou qualquer. As opções devolvidas são sugestões, não a agenda "
        "inteira.",
        {
            "type": "object",
            "properties": {
                "procedimento": {"type": "string"},
                "data_preferida": {"type": "string", "description": "YYYY-MM-DD"},
                "hora_preferida": {"type": "string", "description": "HH:MM, hora pedida"},
                "periodo": {"type": "string", "enum": ["manha", "tarde", "qualquer"]},
                "profissional": {"type": "string", "description": "nome, opcional"},
            },
            "required": ["procedimento"],
        },
    )
    async def listar_horarios(args: dict) -> dict:
        return _texto(
            await ctx.listar_horarios(
                str(args.get("procedimento", "")),
                args.get("data_preferida"),
                args.get("periodo"),
                args.get("profissional"),
                args.get("hora_preferida"),
            )
        )

    @tool(
        "agendar",
        "Agenda a consulta do paciente desta conversa em um horário devolvido por "
        "listar_horarios. Copie `inicio` e o nome do profissional exatamente como vieram da "
        "listagem. Só chame depois de o paciente escolher e confirmar. Horários que não vieram "
        "da API são recusados.",
        {
            "type": "object",
            "properties": {
                "inicio": {"type": "string", "description": "campo inicio da listagem"},
                "profissional": {"type": "string", "description": "nome da listagem"},
                "procedimento": {"type": "string"},
                "confirmar_adicional": {
                    "type": "boolean",
                    "description": "true só se o paciente disse claramente que quer uma "
                    "segunda consulta do mesmo procedimento",
                },
            },
            "required": ["inicio", "profissional", "procedimento"],
        },
    )
    async def agendar(args: dict) -> dict:
        return _texto(
            await ctx.agendar(
                str(args.get("inicio", "")),
                args.get("profissional"),
                args.get("procedimento"),
                bool(args.get("confirmar_adicional", False)),
            )
        )

    @tool(
        "remarcar",
        "Remarca uma consulta do paciente para outro horário devolvido por listar_horarios "
        "(para o procedimento da própria consulta). `consulta_id` vem de "
        "listar_consultas_paciente.",
        {
            "type": "object",
            "properties": {
                "consulta_id": {"type": "string"},
                "inicio": {"type": "string"},
                "profissional": {"type": "string"},
            },
            "required": ["consulta_id", "inicio"],
        },
    )
    async def remarcar(args: dict) -> dict:
        return _texto(
            await ctx.remarcar(
                str(args.get("consulta_id", "")),
                str(args.get("inicio", "")),
                args.get("profissional"),
            )
        )

    @tool(
        "cancelar",
        "Cancela uma consulta do paciente. `consulta_id` vem de listar_consultas_paciente.",
        {
            "type": "object",
            "properties": {"consulta_id": {"type": "string"}, "motivo": {"type": "string"}},
            "required": ["consulta_id"],
        },
    )
    async def cancelar(args: dict) -> dict:
        return _texto(
            await ctx.cancelar(str(args.get("consulta_id", "")), str(args.get("motivo", "")))
        )

    @tool(
        "listar_consultas_paciente",
        "Lista as consultas futuras do paciente desta conversa (para remarcar ou cancelar).",
        {"type": "object", "properties": {}},
    )
    async def listar_consultas_paciente(args: dict) -> dict:
        return _texto(await ctx.listar_consultas_paciente())

    @tool(
        "confirmar_consulta",
        "Marca como confirmada a consulta do paciente desta conversa. `consulta_id` vem de "
        "listar_consultas_paciente. Só chame se o paciente disse que vai à consulta.",
        {
            "type": "object",
            "properties": {"consulta_id": {"type": "string"}},
            "required": ["consulta_id"],
        },
    )
    async def confirmar_consulta(args: dict) -> dict:
        return _texto(await ctx.confirmar_consulta(str(args.get("consulta_id", ""))))

    @tool(
        "registrar_sem_resposta",
        "Registra para a clínica uma dúvida sobre a clínica que consultar_conhecimento NÃO "
        "respondeu. `pergunta`: a dúvida reescrita de forma curta e genérica, sem nome, "
        "telefone nem detalhes de saúde do paciente. Não altera a conversa; falhas são ignoradas.",
        {
            "type": "object",
            "properties": {"pergunta": {"type": "string", "maxLength": 500}},
            "required": ["pergunta"],
        },
    )
    async def registrar_sem_resposta(args: dict) -> dict:
        return _texto(await ctx.registrar_sem_resposta(str(args.get("pergunta", ""))))

    @tool(
        "transferir_humano",
        "Passa a conversa para a recepção (pessoa) e pausa o bot. Use nos casos previstos nas "
        "regras de transferência. `resumo`: texto objetivo para a recepcionista (quem é o "
        "paciente, o que quer, o que já foi feito na conversa), até 1000 caracteres. Só "
        "considere transferido se a ferramenta devolver sucesso.",
        {
            "type": "object",
            "properties": {
                "motivo": {"type": "string", "enum": list(MOTIVOS_HANDOFF)},
                "resumo": {"type": "string", "maxLength": 1000},
            },
            "required": ["motivo", "resumo"],
        },
    )
    async def transferir_humano(args: dict) -> dict:
        return _texto(
            await ctx.transferir_humano(str(args.get("motivo", "")), str(args.get("resumo", "")))
        )

    return create_sdk_mcp_server(
        NOME_SERVIDOR,
        tools=[
            buscar_paciente,
            consultar_conhecimento,
            listar_horarios,
            agendar,
            remarcar,
            cancelar,
            listar_consultas_paciente,
            transferir_humano,
            confirmar_consulta,
            registrar_sem_resposta,
        ],
    )


def montar_opcoes(cfg: Configuracao, ctx: ContextoAgente) -> ClaudeAgentOptions:
    base = cfg.agente_workdir
    cwd, config = base / "cwd", base / "config"
    cwd.mkdir(parents=True, exist_ok=True)
    config.mkdir(parents=True, exist_ok=True)

    env = {
        "CLAUDE_CONFIG_DIR": str(config),
        "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
    }
    if cfg.claude_code_oauth_token:
        env["CLAUDE_CODE_OAUTH_TOKEN"] = cfg.claude_code_oauth_token.get_secret_value()
    if cfg.anthropic_api_key:
        env["ANTHROPIC_API_KEY"] = cfg.anthropic_api_key.get_secret_value()

    return ClaudeAgentOptions(
        model=cfg.agente_modelo,
        system_prompt=carregar_prompt_sistema(ctx.conversa.clinica.nome),
        tools=[],
        allowed_tools=sorted(TOOLS_ESPERADAS),
        setting_sources=[],
        mcp_servers={NOME_SERVIDOR: criar_servidor_mcp(ctx)},
        strict_mcp_config=True,
        permission_mode="dontAsk",
        max_turns=cfg.agente_max_turnos,
        cwd=cwd,
        env=env,
        extra_args={"disable-slash-commands": None},
    )


def criar_motor_claude(cfg: Configuracao) -> Motor:
    async def motor(ctx: ContextoAgente, prompt: str) -> str:
        opcoes = montar_opcoes(cfg, ctx)
        resultado: ResultMessage | None = None
        async for msg in query(prompt=prompt, options=opcoes):
            if isinstance(msg, SystemMessage) and msg.subtype == "init":
                recebidas = set(msg.data.get("tools", []))
                log.debug("tools do modelo: %s", sorted(recebidas))
                if not recebidas <= TOOLS_ESPERADAS:
                    raise ErroAgente(f"isolamento violado, tools inesperadas: {recebidas}")
            elif isinstance(msg, ResultMessage):
                resultado = msg
        if resultado is None:
            raise ErroAgente("o SDK terminou sem mensagem de resultado")
        if resultado.is_error or resultado.subtype != "success":
            raise ErroAgente(
                f"agente falhou: subtype={resultado.subtype} status={resultado.api_error_status} "
                f"detalhe={resultado.result or resultado.errors}"
            )
        ctx.num_turnos = resultado.num_turns
        return (resultado.result or "").strip()

    return motor


def avisar_credenciais(cfg: Configuracao) -> None:
    """ANTHROPIC_API_KEY tem prioridade sobre o token da assinatura (e cobra créditos)."""
    if cfg.claude_code_oauth_token and (
        cfg.anthropic_api_key or os.environ.get("ANTHROPIC_API_KEY")
    ):
        log.warning(
            "CLAUDE_CODE_OAUTH_TOKEN e ANTHROPIC_API_KEY definidos: a chave de API tem "
            "prioridade e será cobrada"
        )

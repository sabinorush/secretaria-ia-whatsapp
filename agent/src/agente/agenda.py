"""Tools de agenda (listar_horarios, agendar, remarcar, cancelar, confirmar_consulta,
listar_consultas_paciente).

Segurança contra horário alucinado, imposta em código:
`agendar` e `remarcar` só aceitam um horário (início + profissional + procedimento) que a API
tenha devolvido em `/internal/horarios/buscar` (ou em `alternativas` de um 409) NESTE turno.
Como o agente não guarda estado entre jobs, quando o paciente escolhe a opção num turno
seguinte o horário ainda não está no registro; então a tool reexecuta a busca de horários da API
para aquele dia e hora exatos (`horaPreferida`) antes de agendar (ver `_revalidar`). Só é aceito
o horário que a API confirmar nessa busca. `clinicaId`/`pacienteId` vêm sempre do job, nunca
do modelo, e o modelo não informa ids: procedimento e profissional enviados à API são os do
horário validado.
"""

import json
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from .cliente_api import ClienteApi
from .modelos import Pendentes

DIAS_SEMANA = [
    "segunda-feira",
    "terça-feira",
    "quarta-feira",
    "quinta-feira",
    "sexta-feira",
    "sábado",
    "domingo",
]
PERIODOS = {"manha", "tarde", "qualquer"}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s.lower().strip())
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def descrever(dt: datetime) -> str:
    """'sexta-feira, 17/10/2026 às 09:00' (no fuso de `dt`)."""
    return f"{DIAS_SEMANA[dt.weekday()]}, {dt:%d/%m/%Y} às {dt:%H:%M}"


@dataclass(frozen=True)
class Ofertado:
    inicio: datetime
    inicio_raw: str
    prof_id: str
    prof_nome: str
    proc_id: str | None
    proc_nome: str | None


def _json(dados: Any) -> str:
    return json.dumps(dados, ensure_ascii=False)


def _erro(codigo: str, mensagem: str) -> str:
    return _json({"erro": codigo, "mensagem": mensagem})


def _erro_transferida() -> str:
    return _erro(
        "conversa_transferida",
        "Esta conversa já foi transferida para a recepção. Você não pode mais agendar, "
        "remarcar nem cancelar. Não faça nenhuma alteração: apenas avise o paciente, em uma "
        "frase curta, que a recepção continuará o atendimento por aqui.",
    )


class FerramentasAgenda:
    """Mixin de `ContextoAgente` (que fornece api, clinica_id, fuso, conversa e _registrar)."""

    api: ClienteApi
    clinica_id: str
    conversa: Pendentes
    fuso: ZoneInfo
    # True depois que `transferir_humano` teve sucesso neste job (ver contexto.py)
    transferido: bool

    def _inicializar_agenda(self) -> None:
        self.ofertados: list[Ofertado] = []
        # ids de consulta que vieram de tools neste job (só esses podem ser confirmados)
        self.consultas_vistas: set[str] = set()
        self.nome_paciente: str | None = self.conversa.paciente.nome

    # --- datas ---
    def _parse(self, texto: str) -> datetime:
        dt = datetime.fromisoformat(texto.strip())
        return dt.replace(tzinfo=self.fuso) if dt.tzinfo is None else dt

    def _quando(self, texto: str) -> str | None:
        try:
            return descrever(self._parse(texto).astimezone(self.fuso))
        except (ValueError, TypeError):
            return None

    def _enriquecer(self, dados: dict) -> dict:
        """Acrescenta `quando` (dia da semana por extenso, data e hora no fuso da clínica)
        e registra os ids de consulta devolvidos pela API."""
        for c in [*(dados.get("consultas") or []), dados.get("consulta")]:
            if isinstance(c, dict) and isinstance(c.get("id"), str):
                self.consultas_vistas.add(c["id"])
        for chave in ("horarios", "alternativas", "consultas"):
            for item in dados.get(chave) or []:
                if isinstance(item, dict) and isinstance(item.get("inicio"), str):
                    item["quando"] = self._quando(item["inicio"])
        c = dados.get("consulta")
        if isinstance(c, dict) and isinstance(c.get("inicio"), str):
            c["quando"] = self._quando(c["inicio"])
        return dados

    def _guardar(self, itens: list, procedimento: dict | None) -> None:
        for h in itens or []:
            try:
                prof = h["profissional"]
                self.ofertados.append(
                    Ofertado(
                        inicio=self._parse(h["inicio"]),
                        inicio_raw=h["inicio"],
                        prof_id=str(prof["id"]),
                        prof_nome=str(prof.get("nome", "")),
                        proc_id=(procedimento or {}).get("id"),
                        proc_nome=(procedimento or {}).get("nome"),
                    )
                )
            except (KeyError, TypeError, ValueError):
                continue  # item fora do contrato: não vira horário oferecível

    # --- consultas à API ---
    async def _buscar(
        self,
        procedimento: str,
        data_preferida: str | None = None,
        periodo: str | None = None,
        profissional: str | None = None,
        hora_preferida: str | None = None,
    ) -> tuple[int, dict]:
        corpo: dict[str, Any] = {"clinicaId": self.clinica_id, "procedimento": procedimento}
        if data_preferida:
            corpo["dataPreferida"] = data_preferida
        if hora_preferida:
            corpo["horaPreferida"] = hora_preferida
        if periodo in PERIODOS:
            corpo["periodo"] = periodo
        if profissional:
            corpo["profissional"] = profissional
        status, dados = await self.api.buscar_horarios(corpo)
        if status < 400:
            self._guardar(dados.get("horarios", []), dados.get("procedimento"))
        return status, dados

    async def _revalidar(self, alvo: datetime, procedimento: str, profissional: str | None) -> None:
        """Reexecuta a busca da API pedindo exatamente aquele dia e hora (horaPreferida).

        Só registra o horário se a API confirmar que a hora exata está livre
        (`horaPreferidaDisponivel` true e primeiro item igual). Se a API ainda não devolve o
        campo, aceita pela presença do horário exato na lista.
        """
        local = alvo.astimezone(self.fuso)
        corpo: dict[str, Any] = {
            "clinicaId": self.clinica_id,
            "procedimento": procedimento,
            "dataPreferida": f"{local:%Y-%m-%d}",
            "horaPreferida": f"{local:%H:%M}",
        }
        if profissional:
            corpo["profissional"] = profissional
        status, dados = await self.api.buscar_horarios(corpo)
        if status >= 400:
            return
        item = self._horario_exato(dados, alvo)
        if item:
            self._guardar([item], dados.get("procedimento"))

    def _horario_exato(self, dados: dict, alvo: datetime) -> dict | None:
        horarios = [h for h in dados.get("horarios") or [] if isinstance(h, dict)]
        disponivel = dados.get("horaPreferidaDisponivel")
        if disponivel is False or not horarios:
            return None
        try:
            if disponivel is True:
                return horarios[0] if self._parse(horarios[0]["inicio"]) == alvo else None
            return next((h for h in horarios if self._parse(h["inicio"]) == alvo), None)
        except (KeyError, TypeError, ValueError):
            return None

    def _candidatos(
        self, alvo: datetime, profissional: str | None, proc_id: str | None, proc_txt: str | None
    ) -> list[Ofertado]:
        achados = [o for o in self.ofertados if o.inicio == alvo]
        if profissional:
            p = _norm(profissional)
            achados = [o for o in achados if p == _norm(o.prof_id) or p in _norm(o.prof_nome)]
        if proc_id and any(o.proc_id == proc_id for o in achados):
            achados = [o for o in achados if o.proc_id == proc_id]
        elif len({o.proc_id for o in achados}) > 1 and proc_txt:
            t = _norm(proc_txt)
            achados = [o for o in achados if o.proc_nome and t in _norm(o.proc_nome)]
        return achados

    async def _resolver(
        self,
        inicio: str,
        profissional: str | None,
        proc_txt: str | None,
        proc_id: str | None = None,
    ) -> tuple[Ofertado | None, str | None]:
        """Valida (início, profissional, procedimento) contra o que a API devolveu."""
        try:
            alvo = self._parse(inicio)
        except ValueError:
            return None, _erro(
                "inicio_invalido", "Use o campo `inicio` exatamente como veio em listar_horarios."
            )
        achados = self._candidatos(alvo, profissional, proc_id, proc_txt)
        if not achados and proc_txt:
            await self._revalidar(alvo, proc_txt, profissional)
            achados = self._candidatos(alvo, profissional, proc_id, proc_txt)
        if not achados:
            return None, _erro(
                "horario_nao_ofertado",
                "Esse horário não consta entre os horários livres devolvidos por "
                "listar_horarios. Não confirme nada: chame listar_horarios e ofereça "
                "apenas as opções reais.",
            )
        if len({(o.prof_id, o.proc_id) for o in achados}) > 1:
            return None, _erro(
                "horario_ambiguo",
                "Há mais de um profissional/procedimento nesse horário: informe `profissional`.",
            )
        return achados[0], None

    # --- tools ---
    async def listar_horarios(
        self,
        procedimento: str,
        data_preferida: str | None = None,
        periodo: str | None = None,
        profissional: str | None = None,
        hora_preferida: str | None = None,
    ) -> str:
        entrada = {
            "procedimento": procedimento,
            "data_preferida": data_preferida,
            "hora_preferida": hora_preferida,
            "periodo": periodo,
            "profissional": profissional,
        }

        async def corpo() -> str:
            _, dados = await self._buscar(
                procedimento, data_preferida, periodo, profissional, hora_preferida
            )
            return _json(self._enriquecer(dados))

        return await self._registrar("listar_horarios", entrada, corpo)  # type: ignore[attr-defined]

    async def agendar(
        self,
        inicio: str,
        profissional: str | None = None,
        procedimento: str | None = None,
        confirmar_adicional: bool = False,
    ) -> str:
        entrada = {
            "inicio": inicio,
            "profissional": profissional,
            "procedimento": procedimento,
            "confirmar_adicional": confirmar_adicional,
        }

        async def corpo() -> str:
            if self.transferido:
                return _erro_transferida()
            if not (self.nome_paciente or "").strip():
                return _erro(
                    "nome_obrigatorio",
                    "O paciente ainda não tem nome cadastrado: pergunte o nome e chame "
                    "buscar_paciente antes de agendar.",
                )
            slot, erro = await self._resolver(inicio, profissional, procedimento)
            if erro or slot is None:
                return erro or ""
            if not slot.proc_id:
                return _erro("horario_nao_ofertado", "Chame listar_horarios novamente.")
            if not confirmar_adicional:
                _, lista = await self.api.listar_consultas(
                    self.clinica_id, self.conversa.paciente.id
                )
                existentes = [
                    c
                    for c in lista.get("consultas") or []
                    if isinstance(c, dict)
                    and c.get("status") != "cancelada"
                    and (c.get("procedimento") or {}).get("id") == slot.proc_id
                ]
                if existentes:
                    return _json(
                        self._enriquecer(
                            {
                                "erro": "ja_tem_consulta",
                                "mensagem": (
                                    "O paciente já tem uma consulta futura desse mesmo "
                                    "procedimento. NÃO crie outra. Se ele quer MUDAR o horário, "
                                    "use remarcar com o consulta_id abaixo. Só se ele disser "
                                    "claramente que quer uma consulta ADICIONAL (duas), pergunte "
                                    "para confirmar e chame agendar com confirmar_adicional=true."
                                ),
                                "consultas": existentes,
                            }
                        )
                    )
            status, dados = await self.api.criar_consulta(
                {
                    "clinicaId": self.clinica_id,
                    "pacienteId": self.conversa.paciente.id,
                    "procedimentoId": slot.proc_id,
                    "profissionalId": slot.prof_id,
                    "inicio": slot.inicio_raw,
                }
            )
            if status >= 400:
                self._guardar(
                    dados.get("alternativas", []), {"id": slot.proc_id, "nome": slot.proc_nome}
                )
            return _json(self._enriquecer(dados))

        return await self._registrar("agendar", entrada, corpo)  # type: ignore[attr-defined]

    async def listar_consultas_paciente(self) -> str:
        async def corpo() -> str:
            _, dados = await self.api.listar_consultas(self.clinica_id, self.conversa.paciente.id)
            return _json(self._enriquecer(dados))

        return await self._registrar("listar_consultas_paciente", {}, corpo)  # type: ignore[attr-defined]

    async def confirmar_consulta(self, consulta_id: str) -> str:
        entrada = {"consulta_id": consulta_id}

        async def corpo() -> str:
            if self.transferido:
                return _erro_transferida()
            if consulta_id not in self.consultas_vistas:
                return _erro(
                    "consulta_nao_listada",
                    "Esse consulta_id não veio de listar_consultas_paciente neste atendimento. "
                    "Chame listar_consultas_paciente e use o id real.",
                )
            _, dados = await self.api.confirmar_consulta(
                consulta_id,
                {"clinicaId": self.clinica_id, "pacienteId": self.conversa.paciente.id},
            )
            return _json(self._enriquecer(dados))

        return await self._registrar("confirmar_consulta", entrada, corpo)  # type: ignore[attr-defined]

    async def remarcar(self, consulta_id: str, inicio: str, profissional: str | None = None) -> str:
        entrada = {"consulta_id": consulta_id, "inicio": inicio, "profissional": profissional}

        async def corpo() -> str:
            if self.transferido:
                return _erro_transferida()
            _, lista = await self.api.listar_consultas(self.clinica_id, self.conversa.paciente.id)
            consulta = next(
                (c for c in lista.get("consultas", []) if c.get("id") == consulta_id), None
            )
            if consulta is None:
                return _erro(
                    "consulta_nao_encontrada",
                    "Não achei essa consulta entre as futuras do paciente. Use "
                    "listar_consultas_paciente.",
                )
            proc = consulta.get("procedimento") or {}
            slot, erro = await self._resolver(
                inicio, profissional, proc.get("nome"), proc.get("id")
            )
            if erro or slot is None:
                return erro or ""
            status, dados = await self.api.remarcar_consulta(
                consulta_id,
                {
                    "clinicaId": self.clinica_id,
                    "pacienteId": self.conversa.paciente.id,
                    "inicio": slot.inicio_raw,
                    "profissionalId": slot.prof_id,
                },
            )
            if status >= 400:
                self._guardar(dados.get("alternativas", []), proc or None)
            return _json(self._enriquecer(dados))

        return await self._registrar("remarcar", entrada, corpo)  # type: ignore[attr-defined]

    async def cancelar(self, consulta_id: str, motivo: str = "") -> str:
        entrada = {"consulta_id": consulta_id, "motivo": motivo}

        async def corpo() -> str:
            if self.transferido:
                return _erro_transferida()
            _, dados = await self.api.cancelar_consulta(
                consulta_id,
                {
                    "clinicaId": self.clinica_id,
                    "pacienteId": self.conversa.paciente.id,
                    "motivo": motivo.strip() or "não informado",
                },
            )
            return _json(self._enriquecer(dados))

        return await self._registrar("cancelar", entrada, corpo)  # type: ignore[attr-defined]

"""API de agenda falsa, com estado, que segue o contrato /internal/* da Etapa 3.

Usada pelos testes unitários e pela avaliação com o Claude real. Registra as chamadas em
`self.chamadas` para verificações objetivas.
"""

import json
import unicodedata
from datetime import date, datetime, timedelta, timezone

import httpx

FUSO = timezone(timedelta(hours=-3))
# "agora" fixo: quarta-feira, 04/03/2026, 14:30 (amanhã = quinta 05/03; sexta = 06/03)
AGORA = datetime(2026, 3, 4, 14, 30, tzinfo=FUSO)

PROCEDIMENTOS = [
    {
        "id": "pr1",
        "nome": "Limpeza dental (profilaxia)",
        "duracao_min": 40,
        "orientacoes": "Escove os dentes antes de vir. Sem restrição de alimentação.",
        "chaves": ["limpeza", "profilaxia"],
    },
    {
        "id": "pr2",
        "nome": "Avaliação odontológica",
        "duracao_min": 30,
        "orientacoes": "Traga exames anteriores, se tiver.",
        "chaves": ["avaliacao", "consulta"],
    },
]
PROFISSIONAIS = {
    "pf1": {"id": "pf1", "nome": "Dra. Helena Souza"},
    "pf2": {"id": "pf2", "nome": "Dr. Marcos Lima"},
}
# horários de atendimento por profissional (seg a sex)
GRADE = {"pf1": ["09:00", "10:00", "14:00", "15:30"], "pf2": ["11:00", "16:00"]}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s.lower())
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def iso(dt: datetime) -> str:
    return dt.isoformat()


class AgendaFalsa:
    def __init__(self, agora: datetime = AGORA, campo_hora_disponivel: bool = True) -> None:
        self.agora = agora
        # False simula a API antiga, que não devolve `horaPreferidaDisponivel`
        self.campo_hora_disponivel = campo_hora_disponivel
        self.ocupados: set[tuple[str, datetime]] = set()  # (prof_id, inicio)
        self.consultas: dict[str, dict] = {}
        self.chamadas: list[tuple[str, str, dict]] = []
        self.corrida_no_proximo_agendamento = False  # simula o horário sendo tomado por outro

    # --- dados ---
    def _livres(self, prof_filtro: str | None, a_partir: date, periodo: str, proc: dict) -> list:
        res = []
        dia = a_partir
        for _ in range(21):
            if dia.weekday() < 5:
                for pid, horas in GRADE.items():
                    if prof_filtro and _norm(prof_filtro) not in _norm(PROFISSIONAIS[pid]["nome"]):
                        continue
                    for h in horas:
                        inicio = datetime.combine(dia, datetime.strptime(h, "%H:%M").time(), FUSO)
                        if inicio <= self.agora or (pid, inicio) in self.ocupados:
                            continue
                        if periodo == "manha" and inicio.hour >= 12:
                            continue
                        if periodo == "tarde" and inicio.hour < 12:
                            continue
                        fim = inicio + timedelta(minutes=proc["duracao_min"])
                        res.append(
                            {
                                "inicio": iso(inicio),
                                "fim": iso(fim),
                                "profissional": PROFISSIONAIS[pid],
                            }
                        )
            dia += timedelta(days=1)
        res.sort(key=lambda x: x["inicio"])
        return res

    def _proc(self, texto: str) -> dict | None:
        t = _norm(texto)
        for p in PROCEDIMENTOS:
            if any(c in t for c in p["chaves"]):
                return p
        return None

    def _consulta(self, cid, proc, prof_id, inicio, rem=0):
        return {
            "id": cid,
            "status": "agendada",
            "inicio": iso(inicio),
            "fim": iso(inicio + timedelta(minutes=proc["duracao_min"])),
            "procedimento": {
                "id": proc["id"],
                "nome": proc["nome"],
                "orientacoes": proc["orientacoes"],
            },
            "profissional": PROFISSIONAIS[prof_id],
            "remarcacoes": rem,
        }

    def semear_consulta(self, cid: str, proc_id: str, prof_id: str, inicio: datetime, pac="p1"):
        proc = next(p for p in PROCEDIMENTOS if p["id"] == proc_id)
        c = self._consulta(cid, proc, prof_id, inicio)
        c["_paciente"] = pac
        self.consultas[cid] = c
        self.ocupados.add((prof_id, inicio))

    # --- HTTP ---
    @staticmethod
    def rotas(path: str) -> bool:
        return path.startswith(("/internal/horarios", "/internal/consultas"))

    def responder(self, req: httpx.Request) -> httpx.Response:
        corpo = json.loads(req.content) if req.content else {}
        path = req.url.path
        self.chamadas.append((req.method, path, corpo or dict(req.url.params)))
        if path == "/internal/horarios/buscar":
            return self._buscar(corpo)
        if path == "/internal/consultas" and req.method == "POST":
            return self._agendar(corpo)
        if path == "/internal/consultas" and req.method == "GET":
            pac = req.url.params.get("pacienteId")
            lista = [
                {k: v for k, v in c.items() if not k.startswith("_")}
                for c in self.consultas.values()
                if c["status"] in ("agendada", "confirmada") and c["_paciente"] == pac
            ]
            return httpx.Response(200, json={"consultas": lista})
        partes = path.strip("/").split("/")  # internal/consultas/{id}/{acao}
        if len(partes) == 4 and partes[2] and partes[3] in ("remarcar", "cancelar", "confirmar"):
            return self._mexer(partes[2], partes[3], corpo)
        return httpx.Response(404, json={"erro": "nao_encontrado", "mensagem": "rota inexistente"})

    def _buscar(self, c: dict) -> httpx.Response:
        proc = self._proc(c.get("procedimento", ""))
        if not proc:
            return httpx.Response(
                422,
                json={
                    "erro": "procedimento_nao_encontrado",
                    "mensagem": "Não encontrei esse procedimento.",
                    "opcoes": [p["nome"] for p in PROCEDIMENTOS],
                },
            )
        a_partir = (
            date.fromisoformat(c["dataPreferida"]) if c.get("dataPreferida") else self.agora.date()
        )
        if c.get("horaPreferida"):
            return self._buscar_hora(c, proc, a_partir)
        livres = self._livres(c.get("profissional"), a_partir, c.get("periodo", "qualquer"), proc)[
            :3
        ]
        corpo = {
            "procedimento": {
                "id": proc["id"],
                "nome": proc["nome"],
                "duracao_min": proc["duracao_min"],
            },
            "horarios": livres,
        }
        if not livres:
            corpo["observacao"] = "Sem horários livres nesse período."
        return httpx.Response(200, json=corpo)

    def _buscar_hora(self, c: dict, proc: dict, a_partir: date) -> httpx.Response:
        hora = datetime.strptime(c["horaPreferida"], "%H:%M").time()
        alvo = iso(datetime.combine(a_partir, hora, FUSO))
        todos = self._livres(c.get("profissional"), a_partir, "qualquer", proc)
        exato = [h for h in todos if h["inicio"] == alvo]
        corpo: dict = {
            "procedimento": {
                "id": proc["id"],
                "nome": proc["nome"],
                "duracao_min": proc["duracao_min"],
            }
        }
        if exato:
            seguintes = [h for h in todos if h["inicio"] > alvo][:2]
            corpo["horarios"] = [exato[0], *seguintes]
            disponivel = True
        else:
            ocupado = any(i.isoformat() == alvo for _, i in self.ocupados)
            corpo["horarios"] = [h for h in todos if h["inicio"] >= alvo][:3]
            corpo["observacao"] = (
                "Esse horário já está ocupado." if ocupado else "Esse horário está fora da grade."
            )
            disponivel = False
        if self.campo_hora_disponivel:
            corpo["horaPreferidaDisponivel"] = disponivel
        return httpx.Response(200, json=corpo)

    def _alternativas(self, proc, a_partir: date) -> list:
        return self._livres(None, a_partir, "qualquer", proc)[:3]

    def _validar_slot(self, proc_id, prof_id, inicio_txt):
        proc = next((p for p in PROCEDIMENTOS if p["id"] == proc_id), None)
        inicio = datetime.fromisoformat(inicio_txt)
        return proc, inicio

    def _agendar(self, c: dict) -> httpx.Response:
        proc, inicio = self._validar_slot(c["procedimentoId"], c["profissionalId"], c["inicio"])
        pid = c["profissionalId"]
        livre = proc and pid in GRADE and (pid, inicio) not in self.ocupados
        livre = livre and any(
            h["inicio"] == iso(inicio) and h["profissional"]["id"] == pid
            for h in self._livres(None, inicio.date(), "qualquer", proc)
        )
        if self.corrida_no_proximo_agendamento:
            self.corrida_no_proximo_agendamento = False
            self.ocupados.add((pid, inicio))
            livre = False
        if not livre:
            return httpx.Response(
                409,
                json={
                    "erro": "horario_indisponivel",
                    "mensagem": "Esse horário acabou de ser ocupado.",
                    "alternativas": self._alternativas(proc, inicio.date()) if proc else [],
                },
            )
        cid = f"c{len(self.consultas) + 1}"
        self.ocupados.add((pid, inicio))
        consulta = self._consulta(cid, proc, pid, inicio)
        consulta["_paciente"] = c["pacienteId"]
        self.consultas[cid] = consulta
        return httpx.Response(
            201, json={"consulta": {k: v for k, v in consulta.items() if not k.startswith("_")}}
        )

    def _mexer(self, cid: str, acao: str, c: dict) -> httpx.Response:
        atual = self.consultas.get(cid)
        if (
            not atual
            or atual["_paciente"] != c.get("pacienteId")
            or atual["status"]
            not in (
                "agendada",
                "confirmada",
            )
        ):
            return httpx.Response(
                404,
                json={"erro": "consulta_nao_encontrada", "mensagem": "Consulta não encontrada."},
            )
        if acao == "confirmar":
            atual["status"] = "confirmada"
            publico = {k: v for k, v in atual.items() if not k.startswith("_")}
            return httpx.Response(200, json={"consulta": publico})
        pub = lambda x: {k: v for k, v in x.items() if not k.startswith("_")}  # noqa: E731
        if acao == "cancelar":
            if not c.get("motivo"):
                return httpx.Response(
                    422, json={"erro": "motivo_obrigatorio", "mensagem": "Informe o motivo."}
                )
            atual["status"] = "cancelada"
            atual["_motivo"] = c["motivo"]
            antigo = datetime.fromisoformat(atual["inicio"])
            self.ocupados.discard((atual["profissional"]["id"], antigo))
            return httpx.Response(200, json={"consulta": pub(atual)})
        proc = next(p for p in PROCEDIMENTOS if p["id"] == atual["procedimento"]["id"])
        novo = datetime.fromisoformat(c["inicio"])
        pid = c.get("profissionalId") or atual["profissional"]["id"]
        if not any(
            h["inicio"] == iso(novo) and h["profissional"]["id"] == pid
            for h in self._livres(None, novo.date(), "qualquer", proc)
        ):
            return httpx.Response(
                409,
                json={
                    "erro": "horario_indisponivel",
                    "mensagem": "Esse horário não está livre.",
                    "alternativas": self._alternativas(proc, novo.date()),
                },
            )
        self.ocupados.discard(
            (atual["profissional"]["id"], datetime.fromisoformat(atual["inicio"]))
        )
        self.ocupados.add((pid, novo))
        rem = atual["remarcacoes"] + 1
        nova = self._consulta(cid, proc, pid, novo, rem)
        nova["_paciente"] = atual["_paciente"]
        self.consultas[cid] = nova
        return httpx.Response(200, json={"consulta": pub(nova)})


__all__ = ["AGORA", "FUSO", "AgendaFalsa"]

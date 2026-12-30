"""Cliente HTTP da API interna (/internal/*)."""

import httpx

from .modelos import (
    MensagemCriada,
    NovaMensagem,
    PacienteResposta,
    Pendentes,
    RespostaConhecimento,
)

# Erros de regra de negócio devolvidos ao modelo como resultado da tool (não falham o job).
STATUS_NEGOCIO = frozenset({400, 404, 409, 422})


class ClienteApi:
    def __init__(
        self,
        base_url: str,
        token: str,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
            transport=transport,
        )

    async def buscar_pendentes(self, conversa_id: str, job_id: str) -> Pendentes:
        """GET /internal/conversas/:id/pendentes?jobId=<id do job, dono do lock>.

        Levanta HTTPStatusError em 4xx/5xx.
        """
        resp = await self._http.get(
            f"/internal/conversas/{conversa_id}/pendentes", params={"jobId": job_id}
        )
        resp.raise_for_status()
        return Pendentes.model_validate(resp.json())

    async def enviar_mensagem(self, mensagem: NovaMensagem) -> MensagemCriada:
        """POST /internal/mensagens. Levanta HTTPStatusError em 4xx/5xx."""
        resp = await self._http.post(
            "/internal/mensagens", json=mensagem.model_dump(mode="json", exclude_none=True)
        )
        resp.raise_for_status()
        return MensagemCriada.model_validate(resp.json())

    async def buscar_ou_criar_paciente(
        self, clinica_id: str, telefone: str, nome: str | None = None
    ) -> PacienteResposta:
        """POST /internal/pacientes. Com `nome`, grava/atualiza o nome."""
        corpo = {"clinicaId": clinica_id, "telefone": telefone}
        if nome:
            corpo["nome"] = nome
        resp = await self._http.post("/internal/pacientes", json=corpo)
        resp.raise_for_status()
        return PacienteResposta.model_validate(resp.json())

    async def buscar_conhecimento(
        self, clinica_id: str, pergunta: str, limite: int | None = None
    ) -> RespostaConhecimento:
        """POST /internal/conhecimento/buscar."""
        corpo: dict = {"clinicaId": clinica_id, "pergunta": pergunta}
        if limite is not None:
            corpo["limite"] = limite
        resp = await self._http.post("/internal/conhecimento/buscar", json=corpo)
        resp.raise_for_status()
        return RespostaConhecimento.model_validate(resp.json())

    async def registrar_sem_resposta(
        self, clinica_id: str, pergunta: str, buscas: list[str] | None = None
    ) -> None:
        """POST /internal/conhecimento/sem-resposta (201 `{registrada: true}`)."""
        corpo: dict = {"clinicaId": clinica_id, "pergunta": pergunta}
        if buscas:
            corpo["buscas"] = buscas
        resp = await self._http.post("/internal/conhecimento/sem-resposta", json=corpo)
        resp.raise_for_status()

    async def _negocio(self, resp: httpx.Response) -> tuple[int, dict]:
        """Devolve (status, corpo). 400/404/409/422 são erros de regra de negócio (corpo
        `{erro, mensagem, ...}`) e NÃO levantam exceção; 401/5xx/outros 4xx levantam."""
        if resp.status_code in STATUS_NEGOCIO:
            try:
                corpo = resp.json()
            except ValueError:
                resp.raise_for_status()
                raise
            if isinstance(corpo, dict) and "erro" in corpo:
                corpo.setdefault("mensagem", f"Erro: {corpo['erro']}")
                return resp.status_code, corpo
        resp.raise_for_status()
        return resp.status_code, resp.json()

    async def buscar_horarios(self, corpo: dict) -> tuple[int, dict]:
        """POST /internal/horarios/buscar."""
        return await self._negocio(await self._http.post("/internal/horarios/buscar", json=corpo))

    async def criar_consulta(self, corpo: dict) -> tuple[int, dict]:
        """POST /internal/consultas."""
        return await self._negocio(await self._http.post("/internal/consultas", json=corpo))

    async def listar_consultas(self, clinica_id: str, paciente_id: str) -> tuple[int, dict]:
        """GET /internal/consultas (futuras do paciente)."""
        resp = await self._http.get(
            "/internal/consultas", params={"clinicaId": clinica_id, "pacienteId": paciente_id}
        )
        return await self._negocio(resp)

    async def remarcar_consulta(self, consulta_id: str, corpo: dict) -> tuple[int, dict]:
        """POST /internal/consultas/:id/remarcar."""
        resp = await self._http.post(f"/internal/consultas/{consulta_id}/remarcar", json=corpo)
        return await self._negocio(resp)

    async def cancelar_consulta(self, consulta_id: str, corpo: dict) -> tuple[int, dict]:
        """POST /internal/consultas/:id/cancelar."""
        resp = await self._http.post(f"/internal/consultas/{consulta_id}/cancelar", json=corpo)
        return await self._negocio(resp)

    async def confirmar_consulta(self, consulta_id: str, corpo: dict) -> tuple[int, dict]:
        """POST /internal/consultas/:id/confirmar (idempotente)."""
        resp = await self._http.post(f"/internal/consultas/{consulta_id}/confirmar", json=corpo)
        return await self._negocio(resp)

    async def transferir_humano(self, corpo: dict) -> tuple[int, dict]:
        """POST /internal/handoff (idempotente). 200 `{conversaId, modo: 'humano'}`;
        404 `conversa_nao_encontrada` volta como erro de negócio; 5xx levanta."""
        return await self._negocio(await self._http.post("/internal/handoff", json=corpo))

    async def fechar(self) -> None:
        await self._http.aclose()

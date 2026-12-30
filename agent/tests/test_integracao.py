"""Integração: Redis real (localhost:6379) + API falsa em porta livre + BullMQ Python."""

import asyncio
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import redis.asyncio as aredis
from bullmq import Queue

from agente.config import Configuracao
from agente.worker import executar

REDIS_URL = "redis://localhost:6379"


def pendentes_json():
    return {
        "conversa": {"id": "conv-1", "modo": "bot"},
        "clinica": {"id": "cli-1", "nome": "Clínica Demo"},
        "historico": [],
        "paciente": {"id": "p1", "nome": "Ana", "telefone": "5511999990000"},
        "mensagens": [
            {"id": "m1", "conteudo": "oi", "criado_em": "2026-01-01T10:00:00Z"},
            {"id": "m2", "conteudo": "quero marcar", "criado_em": "2026-01-01T10:00:02Z"},
        ],
    }


@pytest.fixture
def api_falsa():
    recebidos = []  # (metodo, caminho, authorization, corpo)

    class H(BaseHTTPRequestHandler):
        def _responder(self, status, corpo):
            dados = json.dumps(corpo).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(dados)))
            self.end_headers()
            self.wfile.write(dados)

        def do_GET(self):
            recebidos.append(("GET", self.path, self.headers.get("Authorization"), None))
            self._responder(200, pendentes_json())

        def do_POST(self):
            n = int(self.headers.get("Content-Length", 0))
            corpo = json.loads(self.rfile.read(n))
            recebidos.append(("POST", self.path, self.headers.get("Authorization"), corpo))
            self._responder(201, {"id": "resp-1"})

        def log_message(self, *args):
            pass

    servidor = ThreadingHTTPServer(("127.0.0.1", 0), H)  # porta livre atribuída pelo SO
    threading.Thread(target=servidor.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{servidor.server_address[1]}", recebidos
    servidor.shutdown()
    servidor.server_close()


async def test_worker_consome_job_e_posta_eco(api_falsa):
    url, recebidos = api_falsa
    fila = f"teste-agente-{uuid.uuid4().hex[:8]}"
    cfg = Configuracao(
        redis_url=REDIS_URL, api_url=url, internal_token="seg", fila_nome=fila, concorrencia=1
    )

    async def motor_falso(ctx, prompt):
        assert "quero marcar" in prompt
        return "Resposta do motor falso"

    queue = Queue(fila, {"connection": REDIS_URL})
    parar = asyncio.Event()
    tarefa = asyncio.create_task(executar(cfg, parar, motor_falso))
    try:
        await queue.add("processar-conversa", {"conversaId": "conv-1", "clinicaId": "cli-1"})
        for _ in range(100):
            if any(r[0] == "POST" for r in recebidos):
                break
            await asyncio.sleep(0.1)
        posts = [r for r in recebidos if r[0] == "POST"]
        assert len(posts) == 1
        _, caminho, auth, corpo = posts[0]
        assert caminho == "/internal/mensagens"
        assert auth == "Bearer seg"
        assert corpo == {
            "conversaId": "conv-1",
            "conteudo": "Resposta do motor falso",
            "ateMensagemId": "m2",
        }
        metodo, caminho_get, auth_get, _ = recebidos[0]
        assert (metodo, auth_get) == ("GET", "Bearer seg")
        assert caminho_get.startswith("/internal/conversas/conv-1/pendentes?jobId=")
        assert len(caminho_get.split("jobId=")[1]) > 0
    finally:
        parar.set()
        await asyncio.wait_for(tarefa, 15)
        await queue.close()
        r = aredis.from_url(REDIS_URL)
        chaves = [k async for k in r.scan_iter(f"bull:{fila}:*")]
        if chaves:
            await r.delete(*chaves)
        await r.aclose()

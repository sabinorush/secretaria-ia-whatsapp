"""Worker BullMQ: consome `processar-conversa` e delega a `tratar_job`."""

import asyncio
import logging
import signal

from bullmq import Worker

from .cliente_api import ClienteApi
from .config import Configuracao
from .modelos import JobConversa
from .motor_claude import Motor, avisar_credenciais, criar_motor_claude
from .processamento import transferir_por_falha_definitiva, tratar_job

log = logging.getLogger("agente.worker")

NOME_JOB = "processar-conversa"


def e_ultima_tentativa(job) -> bool:
    """O BullMQ Python só conta `attemptsMade` depois do processador: dentro dele são as
    tentativas anteriores. Como em `Job.moveToFailed`, a atual é a última se
    `attemptsMade + 1 >= opts.attempts`."""
    tentativas = (getattr(job, "opts", None) or {}).get("attempts", 1) or 1
    return getattr(job, "attemptsMade", 0) + 1 >= tentativas


def criar_processador(
    api: ClienteApi,
    motor: Motor,
    timeout: float | None = None,
    fuso: str = "America/Sao_Paulo",
):
    async def processador(job, token):
        if job.name != NOME_JOB:
            log.warning("job ignorado (nome inesperado): %s id=%s", job.name, job.id)
            return None
        dados = JobConversa.model_validate(job.data)
        try:
            return await tratar_job(api, dados, str(job.id), motor, timeout, fuso)
        except Exception as erro:
            if e_ultima_tentativa(job):
                await transferir_por_falha_definitiva(api, dados, erro)
            log.exception(
                "falha ao processar job id=%s conversaId=%s tentativa=%s",
                job.id,
                dados.conversaId,
                getattr(job, "attemptsMade", "?"),
            )
            raise  # o BullMQ faz o retry conforme as opções do job

    return processador


def instalar_sinais(parar: asyncio.Event) -> None:
    """SIGINT/SIGTERM disparam `parar`. No Windows add_signal_handler não existe."""
    loop = asyncio.get_running_loop()
    sinais = [signal.SIGINT, signal.SIGTERM]
    if hasattr(signal, "SIGBREAK"):  # Ctrl+Break no Windows
        sinais.append(signal.SIGBREAK)
    for sig in sinais:
        try:
            loop.add_signal_handler(sig, parar.set)
        except NotImplementedError:
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(parar.set))


async def executar(
    cfg: Configuracao, parar: asyncio.Event | None = None, motor: Motor | None = None
) -> None:
    """Sobe o worker e roda até `parar` ser sinalizado; então encerra com graça."""
    parar = parar or asyncio.Event()
    api = ClienteApi(cfg.api_url, cfg.internal_token, cfg.api_timeout)
    motor = motor or criar_motor_claude(cfg)
    avisar_credenciais(cfg)
    worker = Worker(
        cfg.fila_nome,
        criar_processador(api, motor, cfg.agente_timeout, cfg.fuso_clinica),
        {"connection": cfg.redis_url, "concurrency": cfg.concorrencia},
    )
    worker.on("error", lambda erro: log.error("erro no worker: %s", erro))
    worker.on("failed", lambda job, erro: log.warning("job %s falhou: %s", job.id, erro))
    log.info(
        "worker iniciado fila=%s concorrencia=%d api=%s modelo=%s",
        cfg.fila_nome,
        cfg.concorrencia,
        cfg.api_url,
        cfg.agente_modelo,
    )
    try:
        await parar.wait()
    finally:
        log.info("encerrando worker (aguardando jobs ativos)")
        await worker.close()
        await api.fechar()
        log.info("worker encerrado")


async def _main() -> None:
    cfg = Configuracao()
    logging.basicConfig(
        level=cfg.log_nivel.upper(), format="%(asctime)s %(levelname)s %(name)s %(message)s"
    )
    parar = asyncio.Event()
    instalar_sinais(parar)
    await executar(cfg, parar)


def main() -> None:
    asyncio.run(_main())


if __name__ == "__main__":
    main()

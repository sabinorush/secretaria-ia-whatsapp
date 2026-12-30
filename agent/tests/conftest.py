import pytest

from agente.config import Configuracao


@pytest.fixture(scope="session")
def cfg():
    """Configuração para a avaliação com o Claude real (pula se não há credencial)."""
    c = Configuracao(internal_token="x")
    if not (c.claude_code_oauth_token or c.anthropic_api_key):
        pytest.skip("sem credencial do Claude")
    return c

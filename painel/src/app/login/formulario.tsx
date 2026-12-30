'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, ErroApi } from '@/lib/api';

export function FormularioLogin() {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function entrar(e: React.FormEvent) {
    e.preventDefault();
    if (enviando) return;
    setErro(null);
    setEnviando(true);
    try {
      await api('/painel/login', { corpo: { email: email.trim(), senha } });
      // Navegação completa para o servidor reler a sessão com o cookie novo.
      window.location.assign('/conversas');
    } catch (err) {
      if (err instanceof ErroApi) {
        if (err.codigo === 'credenciais_invalidas') setErro('E-mail ou senha incorretos.');
        else if (err.codigo === 'muitas_tentativas') setErro('Muitas tentativas de login. Aguarde alguns minutos e tente de novo.');
        else if (err.codigo === 'api_indisponivel') setErro('Não foi possível falar com o servidor. Verifique se a API está no ar.');
        else setErro('Não foi possível entrar. Tente novamente.');
      } else {
        setErro('Não foi possível entrar. Tente novamente.');
      }
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={entrar} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" noValidate>
      <div>
        <label htmlFor="email" className="mb-1 block text-sm font-medium">E-mail</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="senha" className="mb-1 block text-sm font-medium">Senha</label>
        <input
          id="senha"
          type="password"
          autoComplete="current-password"
          required
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>
      {erro && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {erro}
        </p>
      )}
      <button
        type="submit"
        disabled={enviando || !email || !senha}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-marca-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-marca-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {enviando && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {enviando ? 'Entrando…' : 'Entrar'}
      </button>
    </form>
  );
}

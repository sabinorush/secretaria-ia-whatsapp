'use client';

import { useEffect, useRef, useState } from 'react';
import type { EventoConversa, EventoMensagem } from './tipos';

export type EstadoLigacao = 'conectando' | 'ao_vivo' | 'reconectando';

type Manipuladores = {
  aoMensagem: (e: EventoMensagem) => void;
  aoConversa: (e: EventoConversa) => void;
  /** Chamado a cada (re)conexão, depois da primeira: refaça as cargas para não perder eventos. */
  aoReconectar: () => void;
};

/**
 * Assina o SSE do painel. EventSource já reconecta sozinho em quedas de rede, mas se a API
 * responder erro HTTP ele desiste (readyState CLOSED); nesse caso reabrimos com espera crescente.
 */
export function useEventos(manipuladores: Manipuladores): EstadoLigacao {
  const [estado, setEstado] = useState<EstadoLigacao>('conectando');
  const ref = useRef(manipuladores);
  useEffect(() => {
    ref.current = manipuladores;
  });

  useEffect(() => {
    let fonte: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tentativa = 0;
    let jaConectou = false;
    let encerrado = false;

    const analisar = <T,>(ev: MessageEvent): T | null => {
      try {
        return JSON.parse(ev.data as string) as T;
      } catch {
        return null;
      }
    };

    const abrir = () => {
      if (encerrado) return;
      fonte = new EventSource('/api/painel/eventos');
      fonte.onopen = () => {
        tentativa = 0;
        setEstado('ao_vivo');
        if (jaConectou) ref.current.aoReconectar();
        jaConectou = true;
      };
      fonte.addEventListener('mensagem', (ev) => {
        const d = analisar<EventoMensagem>(ev as MessageEvent);
        if (d?.mensagem) ref.current.aoMensagem(d);
      });
      fonte.addEventListener('conversa', (ev) => {
        const d = analisar<EventoConversa>(ev as MessageEvent);
        if (d?.conversa) ref.current.aoConversa(d);
      });
      fonte.onerror = () => {
        setEstado('reconectando');
        if (fonte && fonte.readyState === EventSource.CLOSED) {
          fonte.close();
          // Se a causa for sessão expirada (401), manda para o login em vez de insistir.
          fetch('/api/painel/eu', { cache: 'no-store' })
            .then((r) => {
              if (r.status === 401) window.location.assign('/login');
            })
            .catch(() => {});
          tentativa += 1;
          timer = setTimeout(abrir, Math.min(1000 * 2 ** tentativa, 15000));
        }
      };
    };
    abrir();

    return () => {
      encerrado = true;
      if (timer) clearTimeout(timer);
      fonte?.close();
    };
  }, []);

  return estado;
}

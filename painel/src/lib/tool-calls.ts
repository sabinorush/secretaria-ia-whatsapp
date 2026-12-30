/**
 * Normaliza o log de ferramentas do agente (`mensagens.tool_calls`) para exibição.
 * Formato do agente: [{ nome, entrada, saida, duracao_ms }]; aceita variações (camelCase, objetos).
 */
export type ToolCallView = {
  nome: string;
  entrada: string;
  saida: string;
  duracaoMs: number | null;
};

export type ToolCallsNormalizado =
  | { tipo: 'lista'; itens: ToolCallView[] }
  | { tipo: 'bruto'; json: string }
  | { tipo: 'vazio' };

export function resumir(texto: string, limite = 300): string {
  const t = texto.replace(/\s+/g, ' ').trim();
  return t.length > limite ? `${t.slice(0, limite - 1)}…` : t;
}

function paraTexto(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') {
    // A saída das tools costuma ser JSON em texto: compacta quando válido.
    const t = v.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        return JSON.stringify(JSON.parse(t));
      } catch {
        /* JSON truncado ou inválido: mostra como veio */
      }
    }
    return v;
  }
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function numero(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function bruto(v: unknown): ToolCallsNormalizado {
  try {
    return { tipo: 'bruto', json: typeof v === 'string' ? v : JSON.stringify(v, null, 2) };
  } catch {
    return { tipo: 'bruto', json: String(v) };
  }
}

export function normalizarToolCalls(entrada: unknown): ToolCallsNormalizado {
  if (entrada === null || entrada === undefined) return { tipo: 'vazio' };
  let valor = entrada;
  if (typeof valor === 'string') {
    try {
      valor = JSON.parse(valor);
    } catch {
      return bruto(entrada);
    }
  }
  if (!Array.isArray(valor)) return bruto(valor);
  if (valor.length === 0) return { tipo: 'vazio' };
  const itens: ToolCallView[] = [];
  for (const item of valor) {
    if (item === null || typeof item !== 'object') return bruto(valor);
    const o = item as Record<string, unknown>;
    const nome = o.nome ?? o.name ?? o.tool;
    if (typeof nome !== 'string') return bruto(valor);
    itens.push({
      nome,
      entrada: paraTexto(o.entrada ?? o.input ?? o.args),
      saida: paraTexto(o.saida ?? o.output ?? o.resultado),
      duracaoMs: numero(o.duracao_ms ?? o.duracaoMs),
    });
  }
  return { tipo: 'lista', itens };
}

/** Rótulos amigáveis das tools do agente. */
export const ROTULO_TOOL: Record<string, string> = {
  buscar_paciente: 'Buscar paciente',
  consultar_conhecimento: 'Consultar conhecimento',
  listar_horarios: 'Listar horários',
  agendar: 'Agendar',
  remarcar: 'Remarcar',
  cancelar: 'Cancelar',
  listar_consultas_paciente: 'Listar consultas do paciente',
  transferir_humano: 'Transferir para humano',
};

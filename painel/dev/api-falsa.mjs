// API falsa do painel (Node puro, sem dependências) para desenvolver e verificar o painel sem a API real.
// Implementa o contrato /painel/* com dados em memória, SSE e cookie de sessão, e um trecho do /simulador/*.
// Uso: node painel/dev/api-falsa.mjs   (porta 3290; variável PORTA para mudar)
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORTA = Number(process.env.PORTA ?? 3290);
const FUSO = 'America/Sao_Paulo';
const USUARIO = { id: 'u1', nome: 'Marina Souza', email: 'admin@demosorriso.com.br', papel: 'admin' };
const USUARIO_RECEPCAO = { id: 'u2', nome: 'Paulo Recepção', email: 'recepcao@demosorriso.com.br', papel: 'recepcionista' };
const TOKEN_ADMIN = 'sessao-demo';
const TOKEN_RECEPCAO = 'sessao-recepcao';
const CLINICA = { id: 'c1', nome: 'Clínica Demo Sorriso' };
const SENHA = 'demo1234';
let deslogado = false;
let deslogadoRecepcao = false;
let mensagensSim = 0; // sessão única e fixa (token 'sessao-demo'), suficiente para a API falsa
let falhasLogin = 0;

const agora = () => new Date();
const minutosAtras = (m) => new Date(Date.now() - m * 60000).toISOString();

// ---------- dados ----------
const pacientes = {
  p1: { id: 'p1', nome: 'Carla Mendes', telefone: '5511988887777' },
  p2: { id: 'p2', nome: null, telefone: '5511977776666' },
  p3: { id: 'p3', nome: 'Rogério Lima', telefone: '5511966665555' },
};
const conversas = new Map();
const mensagens = new Map(); // conversaId -> Mensagem[]
const porTelefone = new Map(); // telefone -> conversaId

function criarConversa(id, paciente, modo, provider = 'simulador') {
  const c = { id, modo, provider, paciente, janelaAberta: true, handoff: null };
  conversas.set(id, c);
  mensagens.set(id, []);
  porTelefone.set(paciente.telefone, id);
  return c;
}
function addMsg(conversaId, autor, conteudo, toolCalls = null, minAtras = 0, botoes = null) {
  const m = { id: randomUUID(), autor, conteudo, criadoEm: minAtras ? minutosAtras(minAtras) : agora().toISOString(), toolCalls, botoes };
  mensagens.get(conversaId).push(m);
  return m;
}
function resumo(c) {
  const lista = mensagens.get(c.id);
  const ult = lista[lista.length - 1] ?? null;
  return {
    id: c.id,
    modo: c.modo,
    provider: c.provider,
    paciente: c.paciente,
    ultimaMensagem: ult ? { conteudo: ult.conteudo, autor: ult.autor, criadoEm: ult.criadoEm } : null,
    ultimaMensagemEm: ult ? ult.criadoEm : null,
    aguardandoHumano: c.modo === 'humano' && ult?.autor === 'paciente',
    janelaAberta: c.janelaAberta,
    handoff: c.handoff,
  };
}

const c1 = criarConversa('conv1', pacientes.p1, 'bot');
addMsg(c1.id, 'paciente', 'Oi, queria marcar uma limpeza', null, 60);
addMsg(c1.id, 'bot', 'Olá, Carla! Tenho terça às 09:00 ou quarta às 14:30. Qual prefere?', [
  { nome: 'buscar_paciente', entrada: { nome: null }, saida: '{"id":"p1","nome":"Carla Mendes","novo":false}', duracao_ms: 85 },
  { nome: 'listar_horarios', entrada: { procedimento: 'Limpeza' }, saida: '{"horarios":[{"inicio":"2026-10-13T09:00:00-03:00"}]}', duracao_ms: 240 },
], 59);
const c2 = criarConversa('conv2', pacientes.p2, 'humano', 'cloud');
addMsg(c2.id, 'paciente', 'Estou com muita dor no dente desde ontem', null, 30);
addMsg(c2.id, 'bot', 'Sinto muito. Vou chamar a recepção agora.', [
  { nome: 'transferir_humano', entrada: { motivo: 'urgencia', resumo: 'Dor forte desde ontem' }, saida: 'ok', duracao_ms: 60 },
], 29);
addMsg(c2.id, 'paciente', 'Podem me encaixar hoje?', null, 5);
c2.handoff = { origem: 'bot', motivo: 'urgencia', resumo: 'Paciente com dor forte no dente desde ontem, pede encaixe.', em: minutosAtras(29) };
const c3 = criarConversa('conv3', pacientes.p3, 'bot', 'cloud');
c3.janelaAberta = false;
addMsg(c3.id, 'paciente', 'Obrigado!', null, 60 * 30);
addMsg(c3.id, 'bot', 'Por nada! Até logo.', [{ nome: 'consultar_conhecimento', entrada: { pergunta: 'x' }, saida: 'texto' }], 60 * 30 - 1);

// ---------- agenda ----------
function segundaDestaSemana() {
  const d = new Date();
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
const profissionais = [
  { id: 'pr1', nome: 'Dra. Helena Duarte' },
  { id: 'pr2', nome: 'Dr. Paulo Nogueira' },
];
function consultasDemo() {
  const seg = segundaDestaSemana();
  const em = (offsetDias, hhmm, minutos) => {
    const base = new Date(`${seg}T${hhmm}:00-03:00`);
    base.setUTCDate(base.getUTCDate() + offsetDias);
    return [base.toISOString(), new Date(base.getTime() + minutos * 60000).toISOString()];
  };
  const lista = [];
  const add = (dia, hhmm, min, status, prof, pac, proc, remarc = 0) => {
    const [inicio, fim] = em(dia, hhmm, min);
    lista.push({ id: randomUUID(), inicio, fim, status, profissionalId: prof, paciente: pac, procedimento: { id: proc, nome: proc }, remarcacoes: remarc, remarcadaDe: remarc ? inicio : null });
  };
  add(0, '09:00', 30, 'confirmada', 'pr1', pacientes.p1, 'Limpeza');
  add(0, '10:00', 60, 'agendada', 'pr1', pacientes.p3, 'Restauração');
  add(1, '14:30', 30, 'cancelada', 'pr1', pacientes.p2, 'Avaliação inicial');
  add(2, '08:00', 60, 'agendada', 'pr2', pacientes.p1, 'Clareamento', 1);
  add(3, '16:00', 30, 'faltou', 'pr2', pacientes.p3, 'Limpeza');
  add(4, '11:00', 90, 'agendada', 'pr1', pacientes.p2, 'Canal');
  return lista;
}
const consultas = consultasDemo();
const situacoesDemo = ['confirmada', 'aguardando', 'nao_enviada', 'remarcacao_pedida', 'sem_resposta', 'sem_resposta'];
consultas.forEach((c, i) => {
  const situacao = situacoesDemo[i] ?? 'nao_enviada';
  c.confirmacao = {
    situacao,
    enviadaEm: situacao === 'nao_enviada' ? null : minutosAtras(600),
    respondidaEm: situacao === 'confirmada' || situacao === 'remarcacao_pedida' ? minutosAtras(500) : null,
  };
});
function diaSP(deslocamentoDias = 0) {
  const d = new Date(Date.now() + deslocamentoDias * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(d);
}
// Consulta de amanhã (alvo do disparo manual de confirmações), com paciente do simulador
{
  const ini = new Date(`${diaSP(1)}T14:00:00-03:00`);
  consultas.push({
    id: randomUUID(), inicio: ini.toISOString(), fim: new Date(ini.getTime() + 30 * 60000).toISOString(), status: 'agendada',
    profissionalId: 'pr1', paciente: pacientes.p1, procedimento: { id: 'Limpeza', nome: 'Limpeza' }, remarcacoes: 0, remarcadaDe: null,
    confirmacao: { situacao: 'nao_enviada', enviadaEm: null, respondidaEm: null },
  });
}

function conversaDoPaciente(pac) {
  let id = porTelefone.get(pac.telefone);
  if (!id) id = criarConversa(randomUUID(), pac, 'bot').id;
  return id;
}
function enviarConfirmacoes(data) {
  let enviadas = 0;
  let ignoradas = 0;
  for (const c of consultas) {
    if (diaSP(0) && new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(c.inicio)) !== data) continue;
    if (c.status === 'cancelada' || c.confirmacao.situacao !== 'nao_enviada') { ignoradas += 1; continue; }
    const id = conversaDoPaciente(c.paciente);
    const hora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' }).format(new Date(c.inicio));
    novaMensagem(id, 'bot', `Olá! Lembrando da sua consulta de ${c.procedimento.nome} amanhã às ${hora}. Você confirma?`, null, [
      { id: `confirmar:${c.id}`, titulo: 'Confirmar' },
      { id: `remarcar:${c.id}`, titulo: 'Remarcar' },
    ]);
    c.confirmacao = { situacao: 'aguardando', enviadaEm: agora().toISOString(), respondidaEm: null };
    enviadas += 1;
  }
  return { data, enviadas, ignoradas, falhas: 0 };
}

function indicadores(dias) {
  const fim = diaSP(0);
  const inicio = diaSP(-(dias - 1));
  const porDia = [];
  for (let i = dias - 1; i >= 0; i--) porDia.push({ data: diaSP(-i), criados: (i * 7 + 3) % 5 === 0 ? 0 : (i * 3) % 4 + 1 });
  const total = porDia.reduce((s, d) => s + d.criados, 0);
  return {
    periodo: { inicio, fim, dias },
    agendamentos: { criados: total, cancelados: Math.round(total / 8), porDia },
    confirmacoes: { enviadas: 20, confirmadas: 13, pedidosRemarcacao: 3, semResposta: 2, aguardando: 2, taxaConfirmacao: 13 / 20 },
    conversas: {
      ativas: 40, transferidas: 9, taxaTransferencia: 9 / 40,
      porMotivo: [
        { motivo: 'pedido_paciente', total: 3 }, { motivo: 'urgencia', total: 2 }, { motivo: 'duvida_clinica', total: 2 },
        { motivo: 'reclamacao', total: 1 }, { motivo: 'assumida_painel', total: 1 },
      ],
    },
    perguntas: [
      { documentoId: 'd1', titulo: 'Convênios aceitos', total: 11, exemplos: ['Vocês aceitam Unimed?', 'Atendem Odontoprev?'] },
      { documentoId: null, titulo: 'Sem resposta no FAQ', total: 6, exemplos: ['Fazem clareamento a laser?', 'Tem dentista aos sábados?', 'Aceitam parcelar em 12x?'] },
      { documentoId: 'd2', titulo: 'Endereço e estacionamento', total: 4, exemplos: ['Onde fica a clínica?'] },
    ],
  };
}

// ---------- conhecimento ----------
const documentos = [
  { id: 'd1', titulo: 'Convênios aceitos', conteudo: 'Aceitamos Odontoprev e Bradesco Dental.', origem: 'faq', indexado: true, atualizadoEm: minutosAtras(600) },
  { id: 'd2', titulo: 'Endereço e estacionamento', conteudo: 'Rua das Flores, 123. Estacionamento conveniado ao lado.', origem: 'faq', indexado: true, atualizadoEm: minutosAtras(900) },
  { id: 'd3', titulo: 'Procedimento: Limpeza', conteudo: 'Duração 30 min. Valor R$ 180.', origem: 'procedimento', indexado: true, atualizadoEm: minutosAtras(1200) },
];

// ---------- SSE ----------
const clientes = new Set();
function emitir(evento, dados) {
  const texto = `event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`;
  for (const r of clientes) r.write(texto);
}
setInterval(() => { for (const r of clientes) r.write(': ping\n\n'); }, 25000).unref();

function novaMensagem(conversaId, autor, conteudo, toolCalls = null, botoes = null) {
  const m = addMsg(conversaId, autor, conteudo, toolCalls, 0, botoes);
  emitir('mensagem', { conversaId, mensagem: m });
  emitir('conversa', { conversa: resumo(conversas.get(conversaId)) });
  return m;
}

// Bot de mentira: responde ao simulador depois de ~1,5 s, ou transfere para humano.
function botResponde(conversaId, texto) {
  const c = conversas.get(conversaId);
  if (c.modo !== 'bot') return;
  setTimeout(() => {
    if (c.modo !== 'bot') return;
    if (/dor|humano|atendente/i.test(texto)) {
      c.modo = 'humano';
      c.handoff = { origem: 'bot', motivo: /dor/i.test(texto) ? 'urgencia' : 'pedido_paciente', resumo: `Paciente disse: "${texto}"`, em: agora().toISOString() };
      novaMensagem(conversaId, 'bot', 'Vou chamar a recepção para ajudar você.', [
        { nome: 'transferir_humano', entrada: { motivo: c.handoff.motivo, resumo: c.handoff.resumo }, saida: 'ok', duracao_ms: 70 },
      ]);
    } else {
      novaMensagem(conversaId, 'bot', `Recebi: "${texto}". Posso ajudar a agendar uma consulta?`, [
        { nome: 'consultar_conhecimento', entrada: { pergunta: texto }, saida: JSON.stringify({ resultados: [{ titulo: 'Convênios aceitos', similaridade: 0.71 }] }), duracao_ms: 130 },
      ]);
    }
  }, 1500);
}

// ---------- HTTP ----------
function json(res, status, corpo, extra = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...extra });
  res.end(corpo === undefined ? undefined : JSON.stringify(corpo));
}
async function ler(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  const bruto = Buffer.concat(partes).toString('utf8');
  if (!bruto) return {};
  try { return JSON.parse(bruto); } catch { return {}; }
}
function cookieSessao(req) {
  const m = /(?:^|;\s*)sessao=([^;]+)/.exec(req.headers.cookie ?? '');
  return m ? m[1] : null;
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const caminho = url.pathname;
  const metodo = req.method ?? 'GET';
  console.log(metodo, caminho + url.search);
  try {
    if (caminho === '/health') return json(res, 200, { ok: true });

    // Rotas que o proxy do painel NUNCA deve expor: se algum teste alcançar uma delas, o proxy falhou.
    if (caminho.startsWith('/internal/') || caminho === '/docs' || caminho === '/webhook') return json(res, 200, { alcancou: caminho });
    // Eco dos cabeçalhos recebidos (para verificar o que o proxy repassa)
    if (caminho === '/painel/eco-cabecalhos') return json(res, 200, { cabecalhos: req.headers });

    // Modo produção do simulador: exige sessão e limita mensagens (SIMULADOR_LOGIN=1, LIMITE_MSG=n)
    if (process.env.SIMULADOR_LOGIN === '1' && caminho.startsWith('/simulador/')) {
      const t = cookieSessao(req);
      if (!((t === TOKEN_ADMIN && !deslogado) || (t === TOKEN_RECEPCAO && !deslogadoRecepcao))) return json(res, 401, { erro: 'nao_autenticado' });
      if (metodo === 'POST' && ++mensagensSim > Number(process.env.LIMITE_MSG ?? 1000)) return json(res, 429, { erro: 'muitas_mensagens' });
    }

    // ----- simulador (sem login)
    if (caminho === '/simulador/mensagens' && metodo === 'POST') {
      const b = await ler(req);
      const tel = String(b.telefone ?? '').replace(/\D/g, '');
      if (tel.length < 8 || tel.length > 15 || (!!b.texto === !!b.botaoId)) return json(res, 400, { erro: 'dados_invalidos' });
      if (b.botaoId) {
        const [acaoBotao, consultaId] = String(b.botaoId).split(':');
        const consulta = consultas.find((c) => c.id === consultaId);
        const idc = porTelefone.get(tel);
        if (!consulta || !idc) return json(res, 400, { erro: 'botao_invalido' });
        const titulo = acaoBotao === 'confirmar' ? 'Confirmar' : 'Remarcar';
        const mp = addMsg(idc, 'paciente', titulo);
        emitir('mensagem', { conversaId: idc, mensagem: mp });
        emitir('conversa', { conversa: resumo(conversas.get(idc)) });
        if (acaoBotao === 'confirmar') {
          consulta.status = 'confirmada';
          consulta.confirmacao = { ...consulta.confirmacao, situacao: 'confirmada', respondidaEm: agora().toISOString() };
          setTimeout(() => novaMensagem(idc, 'bot', 'Consulta confirmada! Até amanhã.'), 600);
        } else {
          consulta.confirmacao = { ...consulta.confirmacao, situacao: 'remarcacao_pedida', respondidaEm: agora().toISOString() };
          botResponde(idc, 'quero remarcar');
        }
        return json(res, 200, { conversaId: idc, mensagemId: mp.id, enfileirada: acaoBotao === 'remarcar' });
      }
      let id = porTelefone.get(tel);
      let nova = false;
      if (!id) {
        id = randomUUID();
        criarConversa(id, { id: randomUUID(), nome: b.nome || null, telefone: tel }, 'bot');
        nova = true;
      } else if (b.nome) conversas.get(id).paciente.nome = b.nome;
      const m = addMsg(id, 'paciente', String(b.texto));
      emitir('mensagem', { conversaId: id, mensagem: m });
      emitir('conversa', { conversa: resumo(conversas.get(id)) });
      botResponde(id, String(b.texto));
      return json(res, 200, { conversaId: id, mensagemId: m.id, enfileirada: !nova && conversas.get(id).modo === 'bot' });
    }
    const mSim = /^\/simulador\/conversas\/(\d+)\/mensagens$/.exec(caminho);
    if (mSim && metodo === 'GET') {
      const id = porTelefone.get(mSim[1]);
      if (!id) return json(res, 200, { conversaId: null, modo: null, mensagens: [] });
      return json(res, 200, {
        conversaId: id,
        modo: conversas.get(id).modo,
        mensagens: mensagens.get(id).map((m) => ({ id: m.id, autor: m.autor, conteudo: m.conteudo, criado_em: m.criadoEm, processada: true, botoes: m.botoes ?? null })),
      });
    }

    // ----- login/logout
    if (caminho === '/painel/login' && metodo === 'POST') {
      if (falhasLogin >= 5) return json(res, 429, { erro: 'muitas_tentativas' });
      const b = await ler(req);
      if (b.email === USUARIO_RECEPCAO.email && b.senha === SENHA) {
        deslogadoRecepcao = false;
        return json(res, 200, { usuario: USUARIO_RECEPCAO }, { 'set-cookie': `sessao=${TOKEN_RECEPCAO}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` });
      }
      if (b.email === USUARIO.email && b.senha === SENHA) {
        falhasLogin = 0;
        // Token fixo: a sessão sobrevive a reinícios da API falsa (útil para testar a reconexão do SSE)
        const token = 'sessao-demo';
        deslogado = false;
        return json(res, 200, { usuario: USUARIO }, { 'set-cookie': `sessao=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` });
      }
      falhasLogin += 1;
      return json(res, 401, { erro: 'credenciais_invalidas' });
    }
    if (caminho === '/painel/logout' && metodo === 'POST') {
      if (cookieSessao(req) === TOKEN_RECEPCAO) deslogadoRecepcao = true;
      else deslogado = true;
      res.writeHead(204, { 'set-cookie': 'sessao=; HttpOnly; Path=/; Max-Age=0' });
      return res.end();
    }

    // ----- tudo abaixo exige sessão
    if (caminho.startsWith('/painel/')) {
      const tk = cookieSessao(req);
      if (!((tk === TOKEN_ADMIN && !deslogado) || (tk === TOKEN_RECEPCAO && !deslogadoRecepcao))) return json(res, 401, { erro: 'nao_autenticado' });
    }

    if (caminho === '/painel/eu') return json(res, 200, { usuario: cookieSessao(req) === TOKEN_RECEPCAO ? USUARIO_RECEPCAO : USUARIO, clinica: CLINICA });

    if (caminho === '/painel/confirmacoes/enviar' && metodo === 'POST') {
      if (cookieSessao(req) !== TOKEN_ADMIN) return json(res, 403, { erro: 'sem_permissao' });
      const b = await ler(req);
      const data = b.data ?? diaSP(1);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || Number.isNaN(Date.parse(data))) return json(res, 422, { erro: 'data_invalida', mensagem: 'Informe a data no formato AAAA-MM-DD.' });
      return json(res, 200, enviarConfirmacoes(data));
    }

    if (caminho === '/painel/indicadores' && metodo === 'GET') {
      const dias = Number(url.searchParams.get('dias') ?? 30);
      if (![7, 30, 90].includes(dias)) return json(res, 422, { erro: 'validacao', mensagem: 'dias deve ser 7, 30 ou 90' });
      if (url.searchParams.get('vazio') === '1') {
        const v = indicadores(dias);
        v.agendamentos = { criados: 0, cancelados: 0, porDia: v.agendamentos.porDia.map((d) => ({ ...d, criados: 0 })) };
        v.confirmacoes = { enviadas: 0, confirmadas: 0, pedidosRemarcacao: 0, semResposta: 0, aguardando: 0, taxaConfirmacao: null };
        v.conversas = { ativas: 0, transferidas: 0, taxaTransferencia: null, porMotivo: [] };
        v.perguntas = [];
        return json(res, 200, v);
      }
      return json(res, 200, indicadores(dias));
    }

    if (caminho === '/painel/eventos' && metodo === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': conectado\n\n');
      clientes.add(res);
      req.on('close', () => clientes.delete(res));
      return;
    }

    if (caminho === '/painel/conversas' && metodo === 'GET') {
      const modo = url.searchParams.get('modo');
      const busca = (url.searchParams.get('busca') ?? '').toLowerCase().trim();
      let lista = [...conversas.values()].map(resumo);
      if (modo) lista = lista.filter((c) => c.modo === modo);
      if (busca) lista = lista.filter((c) => (c.paciente.nome ?? '').toLowerCase().includes(busca) || c.paciente.telefone.includes(busca.replace(/\D/g, '') || '\0'));
      lista.sort((a, b) => Date.parse(b.ultimaMensagemEm ?? 0) - Date.parse(a.ultimaMensagemEm ?? 0));
      return json(res, 200, { conversas: lista });
    }
    const mConv = /^\/painel\/conversas\/([^/]+)(?:\/(assumir|devolver|mensagens))?$/.exec(caminho);
    if (mConv) {
      const c = conversas.get(mConv[1]);
      if (!c) return json(res, 404, { erro: 'conversa_nao_encontrada' });
      const acao = mConv[2];
      if (!acao && metodo === 'GET') return json(res, 200, { conversa: resumo(c), mensagens: mensagens.get(c.id) });
      if (acao === 'assumir' && metodo === 'POST') {
        c.modo = 'humano';
        c.handoff = { origem: 'painel', motivo: null, resumo: null, em: agora().toISOString() };
        emitir('conversa', { conversa: resumo(c) });
        return json(res, 200, { conversa: resumo(c) });
      }
      if (acao === 'devolver' && metodo === 'POST') {
        c.modo = 'bot';
        c.handoff = null;
        emitir('conversa', { conversa: resumo(c) });
        return json(res, 200, { conversa: resumo(c) });
      }
      if (acao === 'mensagens' && metodo === 'POST') {
        const b = await ler(req);
        if (c.modo !== 'humano') return json(res, 409, { erro: 'conversa_em_modo_bot', mensagem: 'Assuma a conversa antes de responder.' });
        if (!c.janelaAberta) return json(res, 409, { erro: 'fora_da_janela', mensagem: 'Janela de 24h fechada: só template aprovado.' });
        const t = String(b.conteudo ?? '').trim();
        if (t.length < 1 || t.length > 4000) return json(res, 422, { erro: 'validacao', mensagem: 'Conteúdo deve ter de 1 a 4000 caracteres.' });
        const m = novaMensagem(c.id, 'humano', t);
        return json(res, 201, { mensagem: m });
      }
    }

    if (caminho === '/painel/agenda' && metodo === 'GET') {
      const ini = url.searchParams.get('inicio');
      const fim = url.searchParams.get('fim');
      if (!ini || !fim) return json(res, 422, { erro: 'validacao', mensagem: 'inicio e fim são obrigatórios' });
      const t0 = Date.parse(`${ini}T00:00:00-03:00`);
      const t1 = Date.parse(`${fim}T23:59:59-03:00`);
      const seg = segundaDestaSemana();
      const feriado = new Date(`${seg}T12:00:00Z`);
      feriado.setUTCDate(feriado.getUTCDate() + 5);
      const feriados = [{ data: feriado.toISOString().slice(0, 10), descricao: 'Feriado de teste' }].filter((f) => f.data >= ini && f.data <= fim);
      return json(res, 200, {
        fuso: FUSO,
        profissionais,
        consultas: consultas.filter((c) => Date.parse(c.inicio) >= t0 && Date.parse(c.inicio) <= t1),
        feriados,
      });
    }

    if (caminho === '/painel/conhecimento' && metodo === 'GET') return json(res, 200, { documentos });
    if (caminho === '/painel/conhecimento' && metodo === 'POST') {
      const b = await ler(req);
      const titulo = String(b.titulo ?? '').trim();
      const conteudo = String(b.conteudo ?? '').trim();
      if (!titulo || !conteudo) return json(res, 422, { erro: 'validacao', mensagem: 'Título e conteúdo são obrigatórios.' });
      if (documentos.some((d) => d.titulo.toLowerCase() === titulo.toLowerCase())) return json(res, 409, { erro: 'titulo_duplicado', mensagem: 'Já existe um documento com esse título.' });
      await new Promise((r) => setTimeout(r, 1200)); // simula a reindexação
      const d = { id: randomUUID(), titulo, conteudo, origem: 'faq', indexado: true, atualizadoEm: agora().toISOString() };
      documentos.push(d);
      return json(res, 201, { documento: d });
    }
    const mDoc = /^\/painel\/conhecimento\/([^/]+)$/.exec(caminho);
    if (mDoc) {
      const d = documentos.find((x) => x.id === mDoc[1]);
      if (!d) return json(res, 404, { erro: 'documento_nao_encontrado' });
      if (d.origem === 'procedimento' && metodo !== 'GET') return json(res, 409, { erro: 'documento_gerado', mensagem: 'Documento gerado a partir do cadastro de procedimentos.' });
      if (metodo === 'PUT') {
        const b = await ler(req);
        const titulo = String(b.titulo ?? '').trim();
        const conteudo = String(b.conteudo ?? '').trim();
        if (!titulo || !conteudo) return json(res, 422, { erro: 'validacao', mensagem: 'Título e conteúdo são obrigatórios.' });
        if (documentos.some((x) => x.id !== d.id && x.titulo.toLowerCase() === titulo.toLowerCase())) return json(res, 409, { erro: 'titulo_duplicado', mensagem: 'Já existe um documento com esse título.' });
        await new Promise((r) => setTimeout(r, 1200));
        Object.assign(d, { titulo, conteudo, atualizadoEm: agora().toISOString(), indexado: true });
        return json(res, 200, { documento: d });
      }
      if (metodo === 'DELETE') {
        documentos.splice(documentos.indexOf(d), 1);
        res.writeHead(204);
        return res.end();
      }
    }

    return json(res, 404, { erro: 'nao_encontrado' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { erro: 'interno' });
  }
});

servidor.listen(PORTA, () => console.log(`API falsa em http://localhost:${PORTA} (login: ${USUARIO.email} / ${SENHA})`));

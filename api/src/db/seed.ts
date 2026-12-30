import bcrypt from 'bcryptjs';
import { and, eq } from 'drizzle-orm';
import { carregarConfig, type Env } from '../config.js';
import { criarConexao, type Db } from './conexao.js';
import {
  clinicas,
  documentosConhecimento,
  expedientesProfissional,
  feriados,
  procedimentos,
  profissionais,
  usuarios,
} from './schema.js';

// Credencial de desenvolvimento do painel (documentada no README)
export const ADMIN_EMAIL = 'admin@demosorriso.com.br';
export const ADMIN_SENHA_DEV = 'demo1234';

const NOME_CLINICA = 'Clínica Demo Sorriso';

const horarioFuncionamento = {
  seg: { abre: '08:00', fecha: '18:00' },
  ter: { abre: '08:00', fecha: '18:00' },
  qua: { abre: '08:00', fecha: '18:00' },
  qui: { abre: '08:00', fecha: '18:00' },
  sex: { abre: '08:00', fecha: '17:00' },
  sab: { abre: '08:00', fecha: '12:00' },
  dom: null,
  intervalo_almoco: { inicio: '12:00', fim: '13:00' },
};

const configAgente = {
  nome_assistente: 'Sorri',
  tom: 'acolhedor, objetivo e educado',
  max_horarios_oferecidos: 3,
  transferir_para_humano_quando: ['pedido do paciente', 'dor ou urgência', 'reclamação', 'dúvida clínica', '2 falhas de entendimento'],
};

const profissionaisSeed = [
  {
    nome: 'Dra. Helena Duarte',
    especialidades: ['Clínica geral', 'Dentística', 'Clareamento'],
    // seg a sex, 08-12 e 13-18 (sexta até 17)
    dias: [1, 2, 3, 4, 5],
  },
  {
    nome: 'Dr. Rafael Moreira',
    especialidades: ['Ortodontia', 'Implantodontia'],
    // ter, qui e sáb
    dias: [2, 4, 6],
  },
  {
    nome: 'Dra. Camila Nogueira',
    especialidades: ['Endodontia', 'Odontopediatria'],
    // seg, qua e sex
    dias: [1, 3, 5],
  },
];

function expedientesDoDia(dia: number): Array<[string, string]> {
  if (dia === 6) return [['08:00', '12:00']];
  if (dia === 5) return [['08:00', '12:00'], ['13:00', '17:00']];
  return [['08:00', '12:00'], ['13:00', '18:00']];
}

const procedimentosSeed = [
  {
    nome: 'Avaliação inicial',
    especialidade_exigida: 'Clínica geral',
    duracao_min: 30,
    preco_texto: 'R$ 120,00 (valor abatido do tratamento se for iniciado)',
    orientacoes: 'Traga documento com foto e exames anteriores, se tiver. Chegue 10 minutos antes.',
  },
  {
    nome: 'Limpeza (profilaxia)',
    especialidade_exigida: 'Clínica geral',
    duracao_min: 45,
    preco_texto: 'R$ 180,00',
    orientacoes: 'Escove os dentes normalmente antes da consulta. Pode haver leve sensibilidade depois.',
  },
  {
    nome: 'Clareamento a laser',
    especialidade_exigida: 'Clareamento',
    duracao_min: 60,
    preco_texto: 'R$ 900,00 (sessão única)',
    orientacoes: 'Evite alimentos e bebidas com corantes (café, vinho, refrigerante escuro) por 48 horas após a sessão.',
  },
  {
    nome: 'Restauração',
    especialidade_exigida: 'Dentística',
    duracao_min: 45,
    preco_texto: 'A partir de R$ 220,00 por dente',
    orientacoes: 'Evite mastigar do lado tratado até o fim do efeito da anestesia.',
  },
  {
    nome: 'Tratamento de canal',
    especialidade_exigida: 'Endodontia',
    duracao_min: 90,
    preco_texto: 'A partir de R$ 650,00 por dente',
    orientacoes: 'Alimente-se antes da consulta. Pode ser necessária mais de uma sessão.',
  },
  {
    nome: 'Consulta de ortodontia',
    especialidade_exigida: 'Ortodontia',
    duracao_min: 40,
    preco_texto: 'R$ 150,00 (avaliação); manutenção mensal de aparelho R$ 180,00',
    orientacoes: 'Leve o aparelho removível, se usar, e mantenha a higiene bucal em dia.',
  },
  {
    nome: 'Extração simples',
    especialidade_exigida: 'Clínica geral',
    duracao_min: 45,
    preco_texto: 'A partir de R$ 250,00',
    orientacoes: 'Evite cuspir, bochechar ou usar canudo por 24 horas. Alimentação fria e pastosa no primeiro dia.',
  },
  {
    nome: 'Avaliação para implante',
    especialidade_exigida: 'Implantodontia',
    duracao_min: 60,
    preco_texto: 'R$ 200,00 (inclui análise de exames de imagem)',
    orientacoes: 'Traga radiografia panorâmica ou tomografia recente, se já tiver.',
  },
];

const faqSeed = [
  { titulo: 'Endereço e como chegar', conteudo: 'A Clínica Demo Sorriso fica na Rua das Acácias, 450, sala 12, Centro, São Paulo/SP, CEP 01000-000, a 3 minutos a pé do metrô Estação Central. Há estacionamento conveniado ao lado, com desconto para pacientes.' },
  { titulo: 'Horário de funcionamento', conteudo: 'Atendemos de segunda a quinta, das 8h às 18h; sexta, das 8h às 17h; e sábado, das 8h às 12h. Fechamos para almoço das 12h às 13h em dias úteis. Não atendemos aos domingos e feriados nacionais.' },
  { titulo: 'Contato da recepção', conteudo: 'Para falar com a recepção da Clínica Demo Sorriso: telefone fixo (11) 4000-1234; WhatsApp (11) 99999-0000, que é este mesmo número; e-mail contato@demosorriso.com.br. A recepção atende de segunda a quinta, das 8h às 18h; sexta, das 8h às 17h; e sábado, das 8h às 12h (almoço das 12h às 13h em dias úteis). Marcar, remarcar e cancelar consultas pode ser feito direto por aqui, pelo WhatsApp, com a secretária virtual; a recepção continua à disposição por telefone ou e-mail para quem preferir, para dúvidas que o atendimento por aqui não resolva e para urgências.' },
  { titulo: 'Formas de pagamento', conteudo: 'Aceitamos dinheiro, Pix, cartões de débito e crédito (Visa, Mastercard, Elo e Amex). Parcelamos em até 10x sem juros no cartão para tratamentos acima de R$ 500,00. Pagamentos via Pix têm 5% de desconto.' },
  { titulo: 'Convênios aceitos', conteudo: 'Atendemos pelos convênios Odonto Vida, Sorriso Saúde e DentalPlus, para procedimentos cobertos pelo plano. Outros convênios (como Unimed, Amil, Bradesco Dental, SulAmérica) não são credenciados; nesses casos oferecemos recibo para pedido de reembolso. Verifique a cobertura do seu plano antes da consulta.' },
  { titulo: 'Política de cancelamento e remarcação', conteudo: 'Pedimos aviso com pelo menos 24 horas de antecedência para cancelar ou remarcar, para liberar o horário a outro paciente. Faltas sem aviso podem levar à cobrança de taxa de R$ 50,00 na próxima consulta. Remarcações podem ser feitas por aqui no WhatsApp.' },
  { titulo: 'Clareamento dental', conteudo: 'Fazemos clareamento a laser em sessão única (preço, duração e cuidados: veja o procedimento Clareamento a laser). Também oferecemos clareamento caseiro supervisionado com moldeiras. É necessária uma avaliação prévia para verificar se há cáries ou gengivite que precisem ser tratadas antes.' },
  { titulo: 'Atendimento infantil', conteudo: 'A Dra. Camila Nogueira é especialista em odontopediatria e atende crianças a partir de 1 ano de idade. A primeira consulta é leve e lúdica, para a criança conhecer o consultório. Menores devem vir acompanhados de um responsável.' },
  { titulo: 'Urgências odontológicas', conteudo: 'Em caso de dor forte, inchaço no rosto, dente quebrado ou sangramento, o atendimento é encaminhado à recepção para encaixe prioritário no mesmo dia, conforme disponibilidade. Fora do horário comercial, procure um pronto-socorro odontológico.' },
  { titulo: 'Aparelho ortodôntico', conteudo: 'O Dr. Rafael Moreira atende ortodontia com aparelho fixo metálico, estético e alinhadores transparentes. Valores da avaliação e da manutenção mensal: veja o procedimento Consulta de ortodontia. O orçamento completo é apresentado após a avaliação e documentação.' },
  { titulo: 'Implantes dentários', conteudo: 'A avaliação para implante inclui análise de exames de imagem (valor: veja o procedimento Avaliação para implante). O valor do implante depende do caso e é informado em orçamento após a avaliação com o Dr. Rafael Moreira. Há opção de parcelamento em até 10x sem juros.' },
  { titulo: 'O que levar na primeira consulta', conteudo: 'Traga um documento com foto, carteirinha do convênio (se houver) e exames de imagem anteriores. Se usa algum medicamento contínuo ou tem alergia, informe à equipe. Recomendamos chegar 10 minutos antes para o cadastro.' },
  { titulo: 'Cuidados após extração dentária', conteudo: 'Após uma extração, evite cuspir, bochechar ou usar canudo por 24 horas, prefira alimentos frios e pastosos e não faça esforço físico no primeiro dia. Em caso de sangramento persistente, febre ou dor intensa, avise a clínica imediatamente.' },
];

// Feriados nacionais. Móveis: Carnaval, Sexta-feira Santa e Corpus Christi (calculados a partir da Páscoa).
const feriadosSeed: Array<[string, string]> = [
  ['2026-01-01', 'Confraternização Universal'],
  ['2026-02-16', 'Carnaval (segunda-feira)'],
  ['2026-02-17', 'Carnaval (terça-feira)'],
  ['2026-04-03', 'Sexta-feira Santa'],
  ['2026-04-21', 'Tiradentes'],
  ['2026-05-01', 'Dia do Trabalho'],
  ['2026-06-04', 'Corpus Christi'],
  ['2026-09-07', 'Independência do Brasil'],
  ['2026-10-12', 'Nossa Senhora Aparecida'],
  ['2026-11-02', 'Finados'],
  ['2026-11-15', 'Proclamação da República'],
  ['2026-11-20', 'Dia da Consciência Negra'],
  ['2026-12-25', 'Natal'],
  ['2027-01-01', 'Confraternização Universal'],
  ['2027-02-08', 'Carnaval (segunda-feira)'],
  ['2027-02-09', 'Carnaval (terça-feira)'],
  ['2027-03-26', 'Sexta-feira Santa'],
  ['2027-04-21', 'Tiradentes'],
  ['2027-05-01', 'Dia do Trabalho'],
  ['2027-05-27', 'Corpus Christi'],
  ['2027-09-07', 'Independência do Brasil'],
  ['2027-10-12', 'Nossa Senhora Aparecida'],
  ['2027-11-02', 'Finados'],
  ['2027-11-15', 'Proclamação da República'],
  ['2027-11-20', 'Dia da Consciência Negra'],
  ['2027-12-25', 'Natal'],
];

export interface AdminSeed {
  email: string;
  senha: string;
  /** Sobrescreve a senha de um admin que já existe (o seed roda em todo deploy, então o padrão é preservar). */
  redefinirSenha: boolean;
}

/**
 * Admin do painel. Desenvolvimento: sempre a credencial de desenvolvimento do README (variáveis ADMIN_* ignoradas).
 * Produção: ADMIN_EMAIL e ADMIN_SENHA são obrigatórias; a senha precisa ter 12+ caracteres e não pode ser a de desenvolvimento.
 * Lança antes de tocar no banco.
 */
export function resolverAdmin(env: Pick<Env, 'NODE_ENV' | 'ADMIN_EMAIL' | 'ADMIN_SENHA' | 'ADMIN_REDEFINIR_SENHA'>): AdminSeed {
  if (env.NODE_ENV !== 'production') return { email: ADMIN_EMAIL, senha: ADMIN_SENHA_DEV, redefinirSenha: false };
  const email = env.ADMIN_EMAIL.trim().toLowerCase();
  if (!email || !email.includes('@')) throw new Error('ADMIN_EMAIL (e-mail válido) é obrigatório em produção para o seed criar o admin do painel');
  if (!env.ADMIN_SENHA) throw new Error('ADMIN_SENHA é obrigatória em produção para o seed criar o admin do painel');
  if (env.ADMIN_SENHA.length < 12) throw new Error('ADMIN_SENHA precisa ter pelo menos 12 caracteres em produção');
  if (env.ADMIN_SENHA === ADMIN_SENHA_DEV) throw new Error('ADMIN_SENHA não pode ser a senha de desenvolvimento');
  return { email, senha: env.ADMIN_SENHA, redefinirSenha: env.ADMIN_REDEFINIR_SENHA };
}

export interface OpcoesSeed {
  /** Admin a criar; o padrão é a credencial de desenvolvimento. */
  admin?: AdminSeed;
  /** Id do calendário (Google) do primeiro profissional do seed (clínico geral); os demais ficam sem espelho. */
  calendarioPrimeiroProfissional?: string;
}

export async function executarSeed(db: Db, opcoes: OpcoesSeed = {}): Promise<void> {
  // Clínica (sem chave única de negócio: busca por nome)
  let [clinica] = await db.select().from(clinicas).where(eq(clinicas.nome, NOME_CLINICA)).limit(1);
  if (!clinica) {
    [clinica] = await db
      .insert(clinicas)
      .values({
        nome: NOME_CLINICA,
        telefone_whatsapp: '5511999990000',
        endereco: 'Rua das Acácias, 450, sala 12, Centro, São Paulo/SP',
        horario_funcionamento: horarioFuncionamento,
        fuso: 'America/Sao_Paulo',
        config_agente: configAgente,
      })
      .returning();
  }
  if (!clinica) throw new Error('Falha ao criar a clínica do seed');
  const clinicaId = clinica.id;

  // Profissionais e expedientes
  for (const p of profissionaisSeed) {
    let [prof] = await db
      .select()
      .from(profissionais)
      .where(and(eq(profissionais.clinica_id, clinicaId), eq(profissionais.nome, p.nome)))
      .limit(1);
    if (!prof) {
      [prof] = await db
        .insert(profissionais)
        .values({ clinica_id: clinicaId, nome: p.nome, especialidades: p.especialidades })
        .returning();
    }
    if (!prof) throw new Error(`Falha ao criar profissional ${p.nome}`);
    if (p === profissionaisSeed[0] && opcoes.calendarioPrimeiroProfissional && prof.calendario_id !== opcoes.calendarioPrimeiroProfissional) {
      await db.update(profissionais).set({ calendario_id: opcoes.calendarioPrimeiroProfissional }).where(eq(profissionais.id, prof.id));
    }
    for (const dia of p.dias) {
      for (const [inicio, fim] of expedientesDoDia(dia)) {
        await db
          .insert(expedientesProfissional)
          .values({ clinica_id: clinicaId, profissional_id: prof.id, dia_semana: dia, hora_inicio: inicio, hora_fim: fim })
          .onConflictDoNothing();
      }
    }
  }

  // Procedimentos
  for (const proc of procedimentosSeed) {
    await db
      .insert(procedimentos)
      .values({ clinica_id: clinicaId, ...proc })
      // preço/duração/orientações pertencem à clínica depois do seed; só a especialidade exigida é mantida alinhada
      .onConflictDoUpdate({
        target: [procedimentos.clinica_id, procedimentos.nome],
        set: { especialidade_exigida: proc.especialidade_exigida },
      });
  }

  // Feriados
  for (const [data, descricao] of feriadosSeed) {
    await db.insert(feriados).values({ clinica_id: clinicaId, data, descricao }).onConflictDoNothing();
  }

  // FAQ: SÓ INSERE os documentos que ainda não existem (por título); nunca sobrescreve os existentes, para o seed
  // não desfazer edições feitas pelo painel. Preços, durações e orientações NÃO são repetidos aqui: vêm de
  // a tabela de procedimentos, que a indexação (db:indexar) espelha em documentos "Procedimento: <nome>". O embedding é gerado
  // pela indexação.
  for (const doc of faqSeed) {
    await db
      .insert(documentosConhecimento)
      .values({ clinica_id: clinicaId, ...doc })
      .onConflictDoNothing({ target: [documentosConhecimento.clinica_id, documentosConhecimento.titulo] });
  }

  // Usuário admin. Em reexecuções (todo deploy) a senha NÃO é sobrescrita, salvo redefinirSenha.
  const admin = opcoes.admin ?? { email: ADMIN_EMAIL, senha: ADMIN_SENHA_DEV, redefinirSenha: false };
  const senhaHash = await bcrypt.hash(admin.senha, 10);
  const novoAdmin = db.insert(usuarios).values({
    clinica_id: clinicaId,
    email: admin.email,
    senha_hash: senhaHash,
    nome: 'Administrador Demo',
    papel: 'admin',
  });
  if (admin.redefinirSenha) {
    await novoAdmin.onConflictDoUpdate({ target: usuarios.email, set: { senha_hash: senhaHash, papel: 'admin' } });
  } else {
    await novoAdmin.onConflictDoNothing();
  }
}

// Execução direta: `pnpm db:seed`
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const env = carregarConfig();
  const admin = resolverAdmin(env); // em produção recusa antes de tocar no banco
  const { pool, db } = criarConexao(env.DATABASE_URL);
  try {
    await executarSeed(db, { calendarioPrimeiroProfissional: env.GOOGLE_CALENDARIO_ID || undefined, admin });
    if (env.NODE_ENV === 'production') {
      const [dev] = await db.select({ id: usuarios.id }).from(usuarios).where(eq(usuarios.email, ADMIN_EMAIL));
      if (dev && admin.email !== ADMIN_EMAIL) {
        console.warn(`ATENÇÃO: existe o usuário de desenvolvimento ${ADMIN_EMAIL} (senha pública do README). Remova-o ou troque a senha.`);
      }
    }
    console.log('Seed concluído.');
  } finally {
    await pool.end();
  }
}

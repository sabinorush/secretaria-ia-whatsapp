import type { Env } from '../config.js';

export const DIMENSOES_EMBEDDING = 384;

/**
 * Gera embeddings normalizados. O E5 exige prefixos: "passage: " ao indexar e "query: " ao buscar;
 * a implementação os aplica, quem chama passa o texto puro.
 */
export interface Embedder {
  /** Identifica modelo+precisão (entra no hash de indexação: trocar o modelo reindexa tudo). */
  readonly id: string;
  embedPassagens(textos: string[]): Promise<number[][]>;
  embedConsulta(texto: string): Promise<number[]>;
}

type Extrator = (
  textos: string[],
  opcoes: { pooling: 'mean'; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

/** Embedder local (ONNX via @huggingface/transformers). O modelo só é carregado no primeiro uso. */
export function criarEmbedderLocal(
  env: Pick<Env, 'EMBEDDINGS_MODELO' | 'EMBEDDINGS_DTYPE' | 'EMBEDDINGS_CACHE_DIR'>,
): Embedder {
  let extrator: Promise<Extrator> | undefined;

  const carregar = (): Promise<Extrator> => {
    extrator ??= (async () => {
      const { pipeline, env: hf } = await import('@huggingface/transformers');
      hf.cacheDir = env.EMBEDDINGS_CACHE_DIR;
      const pipe = await pipeline('feature-extraction', env.EMBEDDINGS_MODELO, { dtype: env.EMBEDDINGS_DTYPE });
      return pipe as unknown as Extrator;
    })().catch((erro) => {
      extrator = undefined; // permite nova tentativa (ex.: falha de rede no download)
      throw erro;
    });
    return extrator;
  };

  const embed = async (textos: string[]) => {
    const ext = await carregar();
    const saida = await ext(textos, { pooling: 'mean', normalize: true });
    return saida.tolist();
  };

  return {
    id: `${env.EMBEDDINGS_MODELO}@${env.EMBEDDINGS_DTYPE}`,
    async embedPassagens(textos) {
      const resultado: number[][] = [];
      // lotes pequenos: textos longos em lote grande consomem memória em excesso
      for (let i = 0; i < textos.length; i += 8) {
        resultado.push(...(await embed(textos.slice(i, i + 8).map((t) => `passage: ${t}`))));
      }
      return resultado;
    },
    async embedConsulta(texto) {
      const [vetor] = await embed([`query: ${texto}`]);
      if (!vetor) throw new Error('Embedding vazio');
      return vetor;
    },
  };
}

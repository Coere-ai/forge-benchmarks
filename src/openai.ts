import OpenAI from "openai";

/**
 * The answer and judge calls, over the official `openai` SDK's chat
 * completions with your OPENAI_API_KEY, as the site's runs made them:
 * temperature 0, the SDK retrying 429s and 5xx up to 8 times as the
 * answer's retry-after says, 180 s timeout. The key is read from the
 * environment only and never written anywhere: an SDK error can quote part
 * of a key, so the runner logs only an error's name and status.
 */

/** USD per million tokens (OpenAI list prices, standard tier, checked December 2026). */
export const PRICES: Readonly<Record<string, { input: number; cachedInput: number; output: number }>> = {
  "gpt-4o-mini": { input: 0.15, cachedInput: 0.075, output: 0.6 },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5 },
  "text-embedding-3-small": { input: 0.02, cachedInput: 0.02, output: 0 },
};

export interface Ask {
  model: string;
  /** Mem0's answer prompt goes here, alone (search.py sends one system message). */
  system?: string;
  /** The judge prompt goes here (llm_judge.py sends one user message). */
  user?: string;
  maxTokens: number;
  json?: boolean;
  temperature: number;
}

export interface Answer {
  text: string;
  refused: boolean;
  micros: number;
  tokens: { input: number; cached: number; output: number };
}

export interface AskClient {
  ask(r: Ask): Promise<Answer>;
}

export function openAiClient(opts: { maxRetries: number; timeoutMs: number }): AskClient {
  let client: OpenAI | null = null;
  return {
    async ask(r) {
      if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
      client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: opts.timeoutMs, maxRetries: opts.maxRetries });
      const res = await client.chat.completions.create({
        model: r.model,
        messages: [...(r.system ? [{ role: "system" as const, content: r.system }] : []), ...(r.user ? [{ role: "user" as const, content: r.user }] : [])],
        temperature: r.temperature,
        max_completion_tokens: r.maxTokens,
        ...(r.json ? { response_format: { type: "json_object" as const } } : {}),
      });
      const choice = res.choices[0];
      const u = res.usage;
      const cached = u?.prompt_tokens_details?.cached_tokens ?? 0;
      const tokens = { input: Math.max(0, (u?.prompt_tokens ?? 0) - cached), cached, output: u?.completion_tokens ?? 0 };
      const p = PRICES[r.model];
      const micros = p ? Math.round(tokens.input * p.input + tokens.cached * p.cachedInput + tokens.output * p.output) : 0;
      return { text: choice?.message?.content ?? "", refused: choice?.finish_reason === "content_filter", micros, tokens };
    },
  };
}

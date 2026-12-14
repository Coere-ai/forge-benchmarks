import type { ContextBlock, Engine, Message, Session } from "../types.ts";

/**
 * Mem0's open-source SDK, npm `mem0ai` 3.3.1, its OSS `Memory` class, set
 * up as Mem0's own LoCoMo evaluation sets up its runs (mem0ai/mem0
 * `evaluation/` at aae5989, src/memzero/add.py and search.py):
 *
 * - one Mem0 user per speaker, that speaker's turns as role user and the
 *   other's as assistant, each line `"<speaker>: <text>"`;
 * - each session added two messages at a time (batch_size 2), with the
 *   session's date line as `timestamp` metadata, and the eval's custom
 *   instructions (MEM0_CUSTOM_INSTRUCTIONS, the OSS SDK's
 *   `customInstructions`);
 * - each question searched in both speakers' memories, top 10 each,
 *   listed `"<timestamp>: <memory>"` as search.py lists them.
 *
 * Mem0's LLM is OpenAI's gpt-4o-mini (or, for the second site run, Claude
 * Haiku 5.5 through mem0ai's own `anthropic` provider) and its embedder
 * text-embedding-3-small, with Mem0's own in-memory vector store and
 * sqlite history, one `Memory` per end user. Nothing outlives the process.
 *
 * mem0ai 3.3.1 cannot set a memory's date in OSS (`add(timestamp)` is
 * platform only), so its extraction resolves "yesterday" against the day
 * you run it; that is the SDK as shipped, and it is why its temporal score
 * is low. Telemetry is off (MEM0_TELEMETRY=false, set before it loads).
 */

export const MEM0_VERSION = "3.3.1";
export const MEM0_TOP_K = 10;
export const MEM0_BATCH = 2;
const MEM0_TRIES = 3;
/** text-embedding-3-small's list price, micro dollars a token ($0.02 a million). */
const EMBED_MICROS_PER_TOKEN = 0.02;
/** gpt-4o-mini, USD a million tokens. */
const GPT4O_MINI = { input: 0.15, cached: 0.075, output: 0.6 };
/** Claude Haiku 5.5, USD a million tokens (Anthropic list price, December 2026; no caching applies: mem0ai sends no cache_control). */
const HAIKU_5_5 = { input: 0.1, output: 0.5 };

/** add.py's custom_instructions at aae5989, byte for byte (Apache-2.0, Mem0). */
export const MEM0_CUSTOM_INSTRUCTIONS = `
Generate personal memories that follow these guidelines:

1. Each memory should be self-contained with complete context, including:
   - The person's name, do not use "user" while creating memories
   - Personal details (career aspirations, hobbies, life circumstances)
   - Emotional states and reactions
   - Ongoing journeys or future plans
   - Specific dates when events occurred

2. Include meaningful personal narratives focusing on:
   - Identity and self-acceptance journeys
   - Family planning and parenting
   - Creative outlets and hobbies
   - Mental health and self-care activities
   - Career aspirations and education goals
   - Important life events and milestones

3. Make each memory rich with specific details rather than general statements
   - Include timeframes (exact dates when possible)
   - Name specific activities (e.g., "charity race for mental health" rather than just "exercise")
   - Include emotional context and personal growth elements

4. Extract memories only from user messages, not incorporating assistant responses

5. Format each memory as a paragraph with a clear narrative structure that captures the person's experience, challenges, and aspirations
`;

export type Mem0Llm = "gpt-4o-mini" | "claude-haiku-5-5";

interface Mem0Memory {
  add(messages: Message[], config: { userId: string; metadata?: Record<string, unknown> }): Promise<unknown>;
  search(query: string, config: { filters: { user_id: string }; topK?: number }): Promise<{ results: { memory: string; metadata?: Record<string, unknown> | null }[] }>;
}

export function mem0Config(llm: Mem0Llm, openaiKey: string, anthropicKey: string): Record<string, unknown> {
  return {
    version: "v1.1",
    embedder: { provider: "openai", config: { apiKey: openaiKey, model: "text-embedding-3-small" } },
    vectorStore: { provider: "memory", config: { collectionName: "memories", dimension: 1536, dbPath: ":memory:" } },
    llm: { provider: llm.startsWith("claude-") ? "anthropic" : "openai", config: { apiKey: llm.startsWith("claude-") ? anthropicKey : openaiKey, model: llm } },
    historyStore: { provider: "sqlite", config: { historyDbPath: ":memory:" } },
    customInstructions: MEM0_CUSTOM_INSTRUCTIONS,
  };
}

/**
 * The Messages request for one Mem0 LLM call on Claude Haiku 5.5, as the
 * site's run sent it: Mem0's own body (system prompt, messages,
 * max_tokens 2,000) less the temperature mem0ai always adds (0.1), which
 * Haiku 5.5 refuses with a 400, and with thinking off, as gpt-4o-mini, Mem0's
 * default, does not reason.
 */
export function anthropicBody(body: Record<string, unknown>): Record<string, unknown> {
  const { temperature: _t, top_p: _p, top_k: _k, ...rest } = body;
  void _t;
  void _p;
  void _k;
  return { ...rest, thinking: { type: "disabled" } };
}

interface Usage {
  llmCalls: number;
  llmInputTokens: number;
  llmCachedTokens: number;
  llmOutputTokens: number;
  llmMicros: number;
  embedCalls: number;
  embedTokens: number;
  embedMicros: number;
  adds: number;
  addsFailed: number;
  searches: number;
  searchesFailed: number;
}

export function mem0OssEngine(opts: { llm: Mem0Llm }): Engine {
  const openaiKey = process.env.OPENAI_API_KEY ?? "";
  const anthropicKey = process.env.ANTHROPIC_API_KEY ?? "";
  if (!openaiKey) throw new Error("OPENAI_API_KEY is not set (Mem0's embedder, and its LLM on gpt-4o-mini)");
  const claude = opts.llm.startsWith("claude-");
  if (claude && !anthropicKey) throw new Error("ANTHROPIC_API_KEY is not set (Mem0's LLM on Claude Haiku 5.5)");
  process.env.MEM0_TELEMETRY = "false";
  const u: Usage = { llmCalls: 0, llmInputTokens: 0, llmCachedTokens: 0, llmOutputTokens: 0, llmMicros: 0, embedCalls: 0, embedTokens: 0, embedMicros: 0, adds: 0, addsFailed: 0, searches: 0, searchesFailed: 0 };
  const users = new Map<string, Promise<Mem0Memory>>();
  let mod: Promise<{ Memory: new (c: Record<string, unknown>) => Mem0Memory }> | null = null;

  /** Counts each OpenAI call Mem0 makes, wrapping the clients mem0ai 3.3.1 keeps; throws if a newer SDK moved them. */
  const meter = (memory: Mem0Memory) => {
    const m = memory as unknown as { llm?: { openai?: any; client?: unknown; clientArgs?: unknown }; embedder?: { openai?: any } };
    if (!m.embedder?.openai || !m.llm) throw new Error(`mem0ai's clients are not where mem0ai@${MEM0_VERSION} keeps them`);
    const emb = m.embedder.openai.embeddings;
    const embCreate = emb.create.bind(emb);
    emb.create = async (body: unknown, o?: unknown) => {
      const res = await embCreate(body, o);
      const t = res?.usage?.prompt_tokens ?? 0;
      u.embedCalls += 1;
      u.embedTokens += t;
      u.embedMicros += Math.round(t * EMBED_MICROS_PER_TOKEN);
      return res;
    };
    if (!claude) {
      const chat = m.llm.openai?.chat?.completions;
      if (!chat) throw new Error(`mem0ai's OpenAI LLM client is not where mem0ai@${MEM0_VERSION} keeps it`);
      const create = chat.create.bind(chat);
      chat.create = async (body: unknown, o?: unknown) => {
        const res = await create(body, o);
        const cached = res?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        const input = Math.max(0, (res?.usage?.prompt_tokens ?? 0) - cached);
        const output = res?.usage?.completion_tokens ?? 0;
        u.llmCalls += 1;
        u.llmInputTokens += input;
        u.llmCachedTokens += cached;
        u.llmOutputTokens += output;
        u.llmMicros += Math.round(input * GPT4O_MINI.input + cached * GPT4O_MINI.cached + output * GPT4O_MINI.output);
        return res;
      };
    } else {
      // mem0ai's AnthropicLLM keeps its SDK client in `client`, made on first use unless one is there: set ours first.
      if (!("clientArgs" in m.llm)) throw new Error(`mem0ai's Anthropic client is not where mem0ai@${MEM0_VERSION} keeps it`);
      m.llm.client = {
        messages: {
          create: async (body: Record<string, unknown>) => {
            const res = await anthropicMessages(anthropicKey, anthropicBody(body));
            u.llmCalls += 1;
            u.llmInputTokens += res.usage?.input_tokens ?? 0;
            u.llmOutputTokens += res.usage?.output_tokens ?? 0;
            u.llmMicros += Math.round((res.usage?.input_tokens ?? 0) * HAIKU_5_5.input + (res.usage?.output_tokens ?? 0) * HAIKU_5_5.output);
            return res;
          },
        },
      };
    }
  };

  const memoryOf = (userId: string): Promise<Mem0Memory> => {
    let m = users.get(userId);
    if (!m) {
      mod ??= import("mem0ai/oss") as unknown as Promise<{ Memory: new (c: Record<string, unknown>) => Mem0Memory }>;
      m = mod.then((x) => {
        const memory = new x.Memory(mem0Config(opts.llm, openaiKey, anthropicKey));
        meter(memory);
        return memory;
      });
      users.set(userId, m);
    }
    return m;
  };

  return {
    name: `Mem0 OSS v${MEM0_VERSION} (${opts.llm} build)`,
    durable: false,
    usage: () => ({ ...u }),

    async add(userId: string, session: Session) {
      const memory = await memoryOf(userId);
      let adds = 0;
      let failed = 0;
      for (let i = 0; i < session.mem0Messages.length; i += MEM0_BATCH) {
        const batch = session.mem0Messages.slice(i, i + MEM0_BATCH);
        if (batch.every((m) => !m.content.trim())) continue;
        adds += 1;
        let ok = false;
        for (let attempt = 0; attempt < MEM0_TRIES && !ok; attempt++) {
          try {
            await memory.add(batch, { userId, metadata: { timestamp: session.date } });
            ok = true;
          } catch {
            // add.py retries a failed add up to 3 times.
          }
        }
        u.adds += 1;
        if (!ok) {
          failed += 1;
          u.addsFailed += 1;
        }
      }
      return { adds, failed };
    },

    async context(userId: string, query: string): Promise<ContextBlock> {
      const memory = await memoryOf(userId);
      for (let attempt = 0; attempt < MEM0_TRIES; attempt++) {
        const started = performance.now();
        try {
          const res = await memory.search(query, { filters: { user_id: userId }, topK: MEM0_TOP_K });
          const ms = performance.now() - started;
          u.searches += 1;
          // search.py: f"{item['timestamp']}: {item['memory']}", the timestamp from the memory's metadata.
          const lines = (res.results ?? []).map((r) => `${String(r.metadata?.timestamp ?? "")}: ${r.memory}`);
          return { text: lines.join("\n"), lines, memories: lines.length, ms };
        } catch {
          // search.py retries too.
        }
      }
      u.searchesFailed += 1;
      return { text: "", lines: [], memories: 0, ms: 0 };
    },

    async forget(userId: string) {
      users.delete(userId);
    },
  };
}

/** One Messages API call over fetch, the key in its header only. */
async function anthropicMessages(key: string, body: Record<string, unknown>): Promise<{ usage?: { input_tokens?: number; output_tokens?: number }; content?: unknown[]; model?: string }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return (await res.json()) as never;
    if ((res.status === 429 || res.status >= 500) && attempt < 8) {
      const wait = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Number.isFinite(wait) && wait > 0 ? wait * 1000 : Math.min(60_000, 1000 * 2 ** attempt)));
      continue;
    }
    throw Object.assign(new Error(`Anthropic answered HTTP ${res.status}`), { status: res.status });
  }
}

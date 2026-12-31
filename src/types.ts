/** Shapes shared by the runner, the engines and the recompute scripts. */

export const SYSTEMS = ["coere-forge", "mem0-oss", "mem0-platform", "supermemory", "zep", "letta", "cognee", "hindsight", "hydradb", "memos", "everos", "mem9", "honcho", "langmem", "graphiti"] as const;
export type SystemId = (typeof SYSTEMS)[number];

/** LoCoMo's categories by the dataset's own numbers (task_eval/evaluation.py). Category 5 (adversarial) is left out, as in the Mem0 paper. */
export const LOCOMO_CATEGORIES = { 1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop", 5: "adversarial" } as const;
export type LocomoCategory = keyof typeof LOCOMO_CATEGORIES;

export interface Message {
  role: "user" | "assistant";
  content: string;
}

/** One LoCoMo session as one speaker's memory receives it. */
export interface Session {
  /** The session's date line as LoCoMo writes it ("1:56 pm on 8 May, 2023"). */
  date: string;
  /** The same date in milliseconds, read as UTC. */
  at: number;
  /** Coere Forge's add: each turn `"<speaker>: <text>"`, a shared photo's caption appended as `[shares <caption>]`. */
  messages: Message[];
  /** Mem0's add (add.py): each turn `"<speaker>: <text>"`, the text alone. */
  mem0Messages: Message[];
}

/** One conversation: two end users, one per speaker (or one memory for both, Engine.scope). */
export interface Unit {
  id: string;
  speakers: readonly [string, string];
  /** perspectives[i] is speakers[i]'s memory; its end user is `<unit>:a` or `<unit>:b`. */
  perspectives: readonly { id: "a" | "b"; sessions: Session[] }[];
}

export interface Question {
  /** `conv-26:q003`: the conversation and the question's 1-based index in its `qa` list. */
  id: string;
  unit: string;
  category: string;
  locomoCategory: LocomoCategory;
  question: string;
  /** The gold answer as Python's str() writes it. */
  answer: string;
}

export interface Dataset {
  sha256: string;
  units: Unit[];
  questions: Question[];
}

/** What an engine returns for one speaker's memory and one question. */
export interface ContextBlock {
  /** The text the answer prompt receives for this speaker, before it is listed. */
  text: string;
  /** Mem0's list, `"<timestamp>: <memory>"` per hit (search.py); for Coere Forge it is read from the /context block. */
  lines: string[];
  memories: number;
  /** The request's own round trip in milliseconds. */
  ms: number;
}

/** What a run is about to do: the searches it will make, and what is left to add and ask. */
export interface StartPlan {
  searches: number;
  questions?: number;
  conversations?: number;
  /** The sessions left to add, each once however many memories it goes into. */
  sessions?: Session[];
}

export interface Engine {
  readonly name: string;
  /** Checked before anything is sent; throws when the run cannot go. */
  start?(plan: StartPlan): Promise<void>;
  /**
   * "conversation" when the system keeps a two person chat in one memory, as
   * its maker's own LoCoMo code does: the runner then adds each session once
   * and searches once a question. "speaker" or unset, each speaker has their
   * own; set, a search that failed on every try has no latency, so it never
   * counts as a fast one.
   */
  readonly scope?: "conversation" | "speaker";
  /** Called once a memory has every session, before its questions: waits for work the system does after an add. */
  ready?(userId: string): Promise<void>;
  /** What a resumed run needs again (the maker's ids for what the run made), saved in state.json. */
  state?(): unknown;
  add(userId: string, session: Session, idempotency: string): Promise<{ adds: number; failed: number }>;
  context(userId: string, query: string): Promise<ContextBlock>;
  forget(userId: string): Promise<void>;
  /** Deletes anything the engine left on a hosted service. */
  cleanup?(): Promise<void>;
  /** The engine's own usage record, written into run.json. */
  usage(): Record<string, unknown>;
  /** False when the memories live in this process only (Mem0 OSS): a resumed run adds an unfinished conversation again. */
  readonly durable: boolean;
}

/** One answered and judged question: a line of items.jsonl. */
export interface Row {
  question_id: string;
  category: string;
  /** The answer model's reply. */
  answer: string;
  /** The judge said CORRECT. */
  verdict: boolean;
  judge_reply: string;
  /** LoCoMo's official token F1 and Mem0's BLEU-1 (recorded, not used by any headline number). */
  f1: number | null;
  bleu1: number | null;
  /** The slower of the two speakers' context requests, ms (both are sent at once); the one request where one memory holds both. */
  latency_ms: number | null;
  /** About 4 characters a token, of the context the answer prompt received. Null, like the four below, where the run did not keep it (run.json, notRecorded). */
  context_tokens: number | null;
  /** Memories returned, both speakers together. */
  memories: number | null;
  answer_micros: number | null;
  judge_micros: number | null;
  /** When the row was saved, Unix ms (the build-time figure reads these). */
  saved_at_ms: number | null;
}

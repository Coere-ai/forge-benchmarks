import type { BenchSession } from "./types.ts";

/**
 * How much there is to add and ask in a LoCoMo run, before it starts and
 * without the file: the ten conversations' counts, taken from the pinned
 * file (config/locomo.json) through readLocomo, in its order, on
 * 2026-12-22. Counts only: none of the benchmark's text is here (it is
 * CC BY-NC 4.0). A run
 * counts its own from the sessions it loaded (sessionLoad).
 */

/** What a run adds and asks. Each session counts once, however many memories it goes into. */
export interface RunLoad {
  conversations: number;
  sessions: number;
  /** Chat turns. */
  messages: number;
  /** UTF-8 bytes of the turns, each `"<speaker>: <text>"` with a shared photo's caption. */
  bytes: number;
  /** Zep credits: one a turn of up to 350 bytes, as Zep's own eval sends it (zep.ts), one more per further 350. */
  zepCredits: number;
  /** Windows of up to six turns, never across two sessions (Cognee's and Letta's adds). */
  windows: number;
  /** Mem0 adds: two turns each, in both speakers' memories. */
  mem0Adds: number;
  questions: number;
}

export const EMPTY_LOAD: RunLoad = { conversations: 0, sessions: 0, messages: 0, bytes: 0, zepCredits: 0, windows: 0, mem0Adds: 0, questions: 0 };

/** Turns a Cognee or Letta add holds: Cognee's own LoCoMo eval's window. */
export const WINDOW_TURNS = 6;
/** Bytes one Zep credit covers (getzep.com/pricing). */
export const ZEP_CREDIT_BYTES = 350;

const utf8 = (s: string) => new TextEncoder().encode(s).length;

/** A turn as Zep's own eval writes it: `"<speaker> (assistant): <text>"` (LoCoMo has no speaker called User). */
export const zepLine = (content: string): string => {
  const m = /^([^:\n]{1,60}): ([\s\S]*)$/.exec(content);
  return m ? `${m[1]} (assistant): ${m[2]}` : content;
};
export const zepCreditsOf = (content: string): number => Math.max(1, Math.ceil(utf8(zepLine(content)) / ZEP_CREDIT_BYTES));

/** One session's counts. */
export function sessionLoad(s: Pick<BenchSession, "messages">): RunLoad {
  const messages = s.messages.filter((m) => m.content.trim());
  return {
    ...EMPTY_LOAD,
    sessions: 1,
    messages: messages.length,
    bytes: messages.reduce((n, m) => n + utf8(m.content), 0),
    zepCredits: messages.reduce((n, m) => n + zepCreditsOf(m.content), 0),
    windows: Math.ceil(messages.length / WINDOW_TURNS),
    mem0Adds: 2 * Math.ceil(messages.length / 2),
  };
}

export function addLoads(a: RunLoad, b: RunLoad): RunLoad {
  const out = { ...a };
  for (const k of Object.keys(EMPTY_LOAD) as (keyof RunLoad)[]) out[k] = a[k] + b[k];
  return out;
}

const row = (sessions: number, messages: number, bytes: number, zepCredits: number, windows: number, mem0Adds: number, questions: number): RunLoad => ({ conversations: 1, sessions, messages, bytes, zepCredits, windows, mem0Adds, questions });

/** The ten conversations in the file's order (conv-26 first), questions of categories 1 to 4. */
export const LOCOMO_CONVERSATIONS: readonly RunLoad[] = [
  row(19, 419, 69388, 433, 75, 428, 152),
  row(19, 369, 50370, 377, 71, 376, 81),
  row(32, 663, 102679, 678, 122, 680, 152),
  row(29, 629, 83987, 639, 118, 646, 199),
  row(29, 680, 100929, 697, 126, 698, 178),
  row(28, 675, 95925, 687, 123, 686, 123),
  row(31, 689, 92443, 696, 133, 710, 150),
  row(30, 681, 88135, 697, 125, 694, 191),
  row(25, 509, 71278, 517, 95, 520, 156),
  row(30, 568, 93024, 589, 107, 584, 158),
];

/** The first `conversations` conversations with at most `questions` questions, in the file's order; null for all. */
export function locomoLoad(conversations: number | null, questions: number | null): RunLoad {
  const all = LOCOMO_CONVERSATIONS.slice(0, conversations ?? LOCOMO_CONVERSATIONS.length).reduce(addLoads, EMPTY_LOAD);
  return { ...all, questions: Math.min(all.questions, questions ?? Infinity) };
}

/** Adds of up to `size` turns a session, never across two sessions: at most this many, as only each session's own length says exactly. */
export const addsOf = (l: RunLoad, size: number): number => l.sessions + Math.floor(l.messages / size);

/** All of LoCoMo. */
export const LOCOMO_FULL: RunLoad = locomoLoad(null, null);

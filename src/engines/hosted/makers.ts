import type { HostedEngineId } from "./types.ts";

/** Each hosted maker: the variables it reads (the key first), where the key is made, and the API it calls. */
export interface Maker {
  name: string;
  /** Every variable a run needs, the key first. */
  keys: readonly string[];
  /** Variables a run takes but does not need. */
  optional?: readonly string[];
  keyPage: string;
  api: string;
}

export const ENGINES: Readonly<Record<HostedEngineId, Maker>> = {
  supermemory: { name: "Supermemory", keys: ["SUPERMEMORY_API_KEY"], keyPage: "https://console.supermemory.ai/keys", api: "api.supermemory.ai v5" },
  zep: { name: "Zep", keys: ["ZEP_API_KEY"], keyPage: "https://app.getzep.com", api: "api.getzep.com v4" },
  letta: { name: "Letta archival memory", keys: ["LETTA_API_KEY"], keyPage: "https://chat.letta.com/preferences/api-keys", api: "api.letta.com v1" },
  cognee: { name: "Cognee Cloud", keys: ["COGNEE_API_KEY", "COGNEE_BASE_URL"], keyPage: "https://platform.cognee.ai", api: "Cognee Cloud api v1" },
  hindsight: { name: "Hindsight Cloud", keys: ["HINDSIGHT_API_KEY"], keyPage: "https://ui.hindsight.ai", api: "api.hindsight.ai v1" },
  hydradb: { name: "HydraDB", keys: ["HYDRADB_API_KEY"], optional: ["HYDRADB_DATABASE"], keyPage: "https://dashboard.hydradb.com", api: "api.hydradb.com v2" },
  memos: { name: "MemOS Cloud", keys: ["MEMOS_API_KEY"], keyPage: "https://memos-dashboard.openmem.net/apikeys/", api: "memos.memtensor.cn openmem v1" },
  everos: { name: "EverOS Cloud", keys: ["EVEROS_API_KEY"], keyPage: "https://everos.evermind.ai/api-keys", api: "api.evermind.ai v2" },
  mem9: { name: "mem9", keys: ["MEM9_API_KEY"], keyPage: "https://mem9.ai", api: "api.mem9.ai v1alpha2" },
  honcho: { name: "Honcho", keys: ["HONCHO_API_KEY"], keyPage: "https://app.honcho.dev/api-keys", api: "api.honcho.dev v3" },
};

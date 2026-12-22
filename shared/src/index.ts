export interface ToolDef {
  name: string;
  description?: string;
  inputSchema: unknown;
  [k: string]: unknown;
}

export interface RpcErrorBody { code: number; message: string; data?: unknown }

// агент -> шлюз
export type AgentToGateway =
  | { t: "hello"; token: string; host: string; version: string }
  | { t: "tools"; tools: ToolDef[] }
  | { t: "result"; id: string; result?: unknown; error?: RpcErrorBody };

// шлюз -> агент
export type GatewayToAgent =
  | { t: "ready"; userName: string }
  | { t: "call"; id: string; method: string; params?: unknown };

export const CLOSE_EVICTED = 4000;   // вытеснен новой сессией этого же пользователя
export const CLOSE_BAD_TOKEN = 4001; // токен неверен или отозван
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Config {
  gatewayUrl: string;
  token: string;
  command: string[];
  maxPayloadMb: number;
}

export function loadConfig(): Config {
  const baseDir = (process as any).pkg ? dirname(process.execPath) : process.cwd();
  const file = process.env.RELAY_CONFIG ?? join(baseDir, "config.json");
  let raw: Partial<Config> = {};
  if (existsSync(file)) raw = JSON.parse(readFileSync(file, "utf8"));
  const cfg: Config = {
    gatewayUrl: process.env.RELAY_GATEWAY_URL ?? raw.gatewayUrl ?? "",
    token: process.env.RELAY_TOKEN ?? raw.token ?? "",
    command: raw.command ?? (process.platform === "win32"
      ? ["cmd", "/c", "npx", "-y", "mcp-server-for-revit"]
      : ["npx", "-y", "mcp-server-for-revit"]),
    maxPayloadMb: raw.maxPayloadMb ?? 256,
  };
  if (!cfg.gatewayUrl || !cfg.token) {
    console.error("Нужны gatewayUrl и token: config.json рядом с программой (см. config.example.json).");
    process.exit(2);
  }
  return cfg;
}

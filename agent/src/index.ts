import os from "node:os";
import WebSocket from "ws";
import { CLOSE_BAD_TOKEN, CLOSE_EVICTED, type AgentToGateway, type GatewayToAgent } from "@relay/shared";
import { loadConfig } from "./config";
import { LocalMcp, LocalRpcError } from "./local";

const VERSION = "0.1.0";
const cfg = loadConfig();
const local = new LocalMcp(cfg.command);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

function session(): Promise<{ code: number; wasReady: boolean }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(cfg.gatewayUrl.replace(/\/$/, "") + "/agent", { maxPayload: cfg.maxPayloadMb * 1024 * 1024 });
    let wasReady = false;
    const send = (m: AgentToGateway) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

    ws.on("open", () => send({ t: "hello", token: cfg.token, host: os.hostname(), version: VERSION }));

    ws.on("message", async (data) => {
      let m: GatewayToAgent;
      try { m = JSON.parse(data.toString()); } catch { return; }
      if (m.t === "ready") {
        wasReady = true;
        log("подключено к шлюзу как", m.userName);
        try {
          await local.ensure();
          send({ t: "tools", tools: await local.listTools() });
        } catch (e) {
          log("не удалось получить список инструментов:", (e as Error).message);
        }
      } else if (m.t === "call") {
        try {
          await local.ensure();
          const result = await local.request(m.method, m.params);
          send({ t: "result", id: m.id, result });
        } catch (e) {
          if (e instanceof LocalRpcError) send({ t: "result", id: m.id, error: e.body });
          else send({ t: "result", id: m.id, error: { code: -32603, message: (e as Error).message } });
        }
      }
    });

    ws.on("close", (code) => resolve({ code, wasReady }));
    ws.on("error", (e) => log("ошибка соединения:", e.message));
  });
}

async function main() {
  log("Revit Relay Agent", VERSION, "ПК:", os.hostname());
  let delay = 2000;
  for (;;) {
    const { code, wasReady } = await session();
    if (code === CLOSE_EVICTED) { log("сессия вытеснена: пользователь подключился с другого ПК. Выход."); local.stop(); process.exit(3); }
    if (code === CLOSE_BAD_TOKEN) { log("токен неверен или отозван. Выход."); local.stop(); process.exit(2); }
    delay = wasReady ? 2000 : Math.min(delay * 2, 30_000);
    log("соединение потеряно, повтор через", delay / 1000, "с");
    await sleep(delay);
  }
}

process.on("SIGINT", () => { local.stop(); process.exit(0); });
main();

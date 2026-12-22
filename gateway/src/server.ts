import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { PROTOCOL_VERSIONS, type AgentToGateway } from "@relay/shared";
import { Store, type User } from "./store";
import { CallTimeoutError, Hub, NoAgentError, RpcError } from "./hub";
import { ADMIN_HTML } from "./admin-html";
import { join } from "node:path";

const env = (k: string, d: string) => process.env[k] ?? d;
const PUBLIC_PORT = Number(env("PUBLIC_PORT", "3000"));
const INTERNAL_PORT = Number(env("INTERNAL_PORT", "3001"));
const BIND_HOST = env("BIND_HOST", "0.0.0.0");
const DATA_DIR = env("DATA_DIR", "./data");
const CALL_TIMEOUT_MS = Number(env("CALL_TIMEOUT_MS", String(30 * 60 * 1000)));
const MAX_PAYLOAD = Number(env("MAX_PAYLOAD_MB", "256")) * 1024 * 1024;
const SSE_KEEPALIVE_MS = Number(env("SSE_KEEPALIVE_MS", "15000"));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) { console.error("ADMIN_PASSWORD is required"); process.exit(1); }

const store = new Store(DATA_DIR);
const hub = new Hub(join(DATA_DIR, "tools-cache.json"));

const sha = (s: string) => createHash("sha256").update(s).digest();
const safeEq = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

function readBody(req: http.IncomingMessage, limit = 10 * 1024 * 1024): Promise<string> {
  return new Promise((ok, fail) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => {
      n += d.length;
      if (n > limit) { fail(new Error("payload too large")); req.destroy(); return; }
      chunks.push(d);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

function tokenFrom(req: http.IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const bearer = /^Bearer\s+(.+)$/i.exec(h);
  if (bearer) return bearer[1].trim();
  const basic = /^Basic\s+(.+)$/i.exec(h);
  if (basic) {
    const s = Buffer.from(basic[1], "base64").toString("utf8");
    const i = s.indexOf(":");
    return i >= 0 ? s.slice(i + 1) : s;
  }
  return null;
}

const rpcOk = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolText = (text: string) => ({ content: [{ type: "text", text }], isError: true });

// ---------------- публичный сервер: только /mcp ----------------
const pub = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/healthz") return sendJson(res, 200, { ok: true });
  if (url.pathname !== "/mcp") return sendJson(res, 404, { error: "not found" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" }, { Allow: "POST" });

  const token = tokenFrom(req);
  const user = token ? store.authenticate(token) : undefined;
  if (!user) {
    return sendJson(res, 401, { error: "unauthorized" }, { "WWW-Authenticate": 'Bearer realm="revit-relay"' });
  }

  let msg: any;
  try { msg = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, rpcErr(null, -32700, "Parse error")); }
  if (Array.isArray(msg) || typeof msg !== "object" || msg === null) {
    return sendJson(res, 400, rpcErr(null, -32600, "Batch not supported"));
  }
  const { id, method, params } = msg;
  if (id === undefined) { res.writeHead(202); return res.end(); } // notification

  switch (method) {
    case "initialize": {
      const asked: string = params?.protocolVersion;
      const version = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return sendJson(res, 200, rpcOk(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "revit-relay-gateway", version: "0.1.0" },
      }));
    }
    case "ping":
      return sendJson(res, 200, rpcOk(id, {}));
    case "tools/list":
      return sendJson(res, 200, rpcOk(id, { tools: hub.toolsFor(user.id) }));
    case "tools/call":
      return handleToolCall(req, res, user, id, params);
    default:
      return sendJson(res, 200, rpcErr(id, -32601, "Method not found"));
  }
});

async function handleToolCall(req: http.IncomingMessage, res: http.ServerResponse, user: User, id: unknown, params: any) {
  const sse = String(req.headers.accept ?? "").includes("text/event-stream");
  let keepalive: NodeJS.Timeout | undefined;
  if (sse && hub.isOnline(user.id)) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(": open\n\n");
    keepalive = setInterval(() => res.write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
  }
  const tool = String(params?.name ?? "");
  const t0 = Date.now();
  let out: unknown;
  let status = "ok";
  try {
    const result: any = await hub.call(user.id, "tools/call", params, CALL_TIMEOUT_MS);
    out = rpcOk(id, result);
    if (result?.isError) status = "tool_error";
  } catch (e) {
    if (e instanceof NoAgentError) {
      status = "offline";
      out = rpcOk(id, toolText("ПК пользователя недоступен: запустите утилиту Revit Relay и Revit."));
    } else if (e instanceof CallTimeoutError) {
      status = "timeout";
      out = rpcOk(id, toolText("Превышено время ожидания ответа от Revit."));
    } else if (e instanceof RpcError) {
      status = "error";
      out = rpcErr(id, e.body.code, e.body.message);
    } else {
      status = "error";
      out = rpcErr(id, -32603, "Internal error");
    }
  } finally {
    if (keepalive) clearInterval(keepalive);
  }
  store.touch(user);
  store.log({ user: user.name, event: "tools/call", tool, status, ms: Date.now() - t0 });
  if (res.headersSent) {
    res.write("event: message\ndata: " + JSON.stringify(out) + "\n\n");
    res.end();
  } else {
    sendJson(res, 200, out);
  }
}

// ---------------- внутренний сервер: /agent и /admin (только LAN) ----------------
function adminAuthorized(req: http.IncomingMessage): boolean {
  const h = req.headers.authorization ?? "";
  const m = /^Basic\s+(.+)$/i.exec(h);
  if (!m) return false;
  const s = Buffer.from(m[1], "base64").toString("utf8");
  const i = s.indexOf(":");
  return i >= 0 && safeEq(s.slice(i + 1), ADMIN_PASSWORD!);
}

const internal = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/admin")) return sendJson(res, 404, { error: "not found" });
  if (!adminAuthorized(req)) {
    return sendJson(res, 401, { error: "unauthorized" }, { "WWW-Authenticate": 'Basic realm="revit-relay-admin"' });
  }
  const isWrite = req.method === "POST" || req.method === "DELETE";
  if (isWrite && !String(req.headers["content-type"] ?? "").includes("application/json")) {
    return sendJson(res, 415, { error: "json required" });
  }

  if (url.pathname === "/admin" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(ADMIN_HTML);
  }
  if (url.pathname === "/admin/api/state" && req.method === "GET") {
    const users = store.list().map((u) => ({ ...u, online: hub.isOnline(u.id), onlineHost: hub.hostOf(u.id) }));
    return sendJson(res, 200, { users, log: store.recentLog() });
  }
  if (url.pathname === "/admin/api/users" && req.method === "POST") {
    let body: any;
    try { body = JSON.parse(await readBody(req, 10_000)); } catch { return sendJson(res, 400, { error: "bad json" }); }
    if (!body?.name || typeof body.name !== "string") return sendJson(res, 400, { error: "name required" });
    const { user, token } = store.create(body.name);
    store.log({ user: user.name, event: "token_created", status: "ok" });
    return sendJson(res, 200, { id: user.id, name: user.name, token });
  }
  const m = /^\/admin\/api\/users\/([a-f0-9]+)(\/revoke)?$/.exec(url.pathname);
  if (m) {
    const id = m[1];
    if (m[2] && req.method === "POST") {
      const ok = store.revoke(id);
      if (ok) { hub.kick(id); store.log({ user: id, event: "token_revoked", status: "ok" }); }
      return sendJson(res, ok ? 200 : 404, { ok });
    }
    if (!m[2] && req.method === "DELETE") {
      hub.kick(id);
      const ok = store.remove(id);
      return sendJson(res, ok ? 200 : 404, { ok });
    }
  }
  return sendJson(res, 404, { error: "not found" });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
internal.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname !== "/agent") { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => onAgent(ws));
});

function onAgent(ws: WebSocket) {
  // noServer-режим: событие 'connection' само не срабатывает, поэтому pong ловим здесь
  (ws as any)._alive = true;
  ws.on("pong", () => { (ws as any)._alive = true; });

  let conn: ReturnType<Hub["attach"]> | undefined;
  let user: User | undefined;
  const helloTimer = setTimeout(() => { if (!user) ws.close(4001, "hello timeout"); }, 10_000);

  ws.on("message", (data) => {
    let m: AgentToGateway;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (!user) {
      if (m.t !== "hello") return ws.close(4001, "hello expected");
      user = store.authenticate(m.token);
      if (!user) return ws.close(4001, "bad token");
      clearTimeout(helloTimer);
      conn = hub.attach(ws, user.id, String(m.host).slice(0, 100));
      store.touch(user, conn.host);
      store.log({ user: user.name, event: "agent_connected", status: conn.host });
      ws.send(JSON.stringify({ t: "ready", userName: user.name }));
      return;
    }
    if (!conn) return;
    if (m.t === "tools") hub.setTools(conn, m.tools);
    else if (m.t === "result") hub.onResult(conn, m.id, m.result, m.error);
  });

  ws.on("close", () => {
    clearTimeout(helloTimer);
    if (conn && user) {
      hub.detach(conn);
      store.log({ user: user.name, event: "agent_disconnected", status: conn.host });
    }
  });
  ws.on("error", () => undefined);
}

// ping/pong: быстро замечаем «мёртвые» соединения
setInterval(() => {
  for (const ws of wss.clients) {
    const w = ws as WebSocket & { _alive?: boolean };
    if (w._alive === false) { w.terminate(); continue; }
    w._alive = false;
    w.ping();
  }
}, 20_000);

pub.listen(PUBLIC_PORT, BIND_HOST, () => console.log("public  http://" + BIND_HOST + ":" + PUBLIC_PORT + "/mcp"));
internal.listen(INTERNAL_PORT, BIND_HOST, () => console.log("internal http://" + BIND_HOST + ":" + INTERNAL_PORT + " (/agent, /admin)"));

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { WebSocket } from "ws";
import type { GatewayToAgent, RpcErrorBody, ToolDef } from "@relay/shared";
import { CLOSE_EVICTED } from "@relay/shared";

export class NoAgentError extends Error {}
export class CallTimeoutError extends Error {}
export class RpcError extends Error {
  constructor(public body: RpcErrorBody) { super(body.message); }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class AgentConn {
  tools: ToolDef[] = [];
  pending = new Map<string, Pending>();
  chain: Promise<unknown> = Promise.resolve();
  alive = true;
  isAlive = true;
  constructor(public ws: WebSocket, public userId: string, public host: string) {}

  failAll(err: Error) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }
}

export class Hub {
  private conns = new Map<string, AgentConn>();
  private toolsByUser = new Map<string, ToolDef[]>();
  private globalTools: ToolDef[] = [];

  constructor(private cacheFile: string) {
    if (existsSync(cacheFile)) {
      try { this.globalTools = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { /* ignore */ }
    }
  }

  isOnline(userId: string) { return this.conns.has(userId); }
  hostOf(userId: string) { return this.conns.get(userId)?.host; }

  // новая сессия вытесняет прошлую
  attach(ws: WebSocket, userId: string, host: string): AgentConn {
    const old = this.conns.get(userId);
    if (old) {
      old.alive = false;
      old.failAll(new NoAgentError("evicted"));
      this.conns.delete(userId);
      try { old.ws.close(CLOSE_EVICTED, "evicted by newer session"); } catch { /* ignore */ }
    }
    const c = new AgentConn(ws, userId, host);
    this.conns.set(userId, c);
    return c;
  }

  detach(c: AgentConn) {
    c.alive = false;
    c.failAll(new NoAgentError("disconnected"));
    if (this.conns.get(c.userId) === c) this.conns.delete(c.userId);
  }

  kick(userId: string) {
    const c = this.conns.get(userId);
    if (c) { this.detach(c); try { c.ws.close(4001, "revoked"); } catch { /* ignore */ } }
  }

  setTools(c: AgentConn, tools: ToolDef[]) {
    c.tools = tools;
    this.toolsByUser.set(c.userId, tools);
    if (tools.length) {
      this.globalTools = tools;
      try { writeFileSync(this.cacheFile, JSON.stringify(tools)); } catch { /* ignore */ }
    }
  }

  toolsFor(userId: string): ToolDef[] {
    return this.conns.get(userId)?.tools.length
      ? this.conns.get(userId)!.tools
      : this.toolsByUser.get(userId) ?? this.globalTools;
  }

  onResult(c: AgentConn, id: string, result: unknown, error?: RpcErrorBody) {
    const p = c.pending.get(id);
    if (!p) return;
    c.pending.delete(id);
    clearTimeout(p.timer);
    if (error) p.reject(new RpcError(error)); else p.resolve(result);
  }

  // один активный вызов на пользователя: Revit API однопоточный
  call(userId: string, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const c = this.conns.get(userId);
    if (!c) return Promise.reject(new NoAgentError());
    const run = () => new Promise<unknown>((resolve, reject) => {
      if (!c.alive) return reject(new NoAgentError());
      const id = randomUUID();
      const timer = setTimeout(() => {
        c.pending.delete(id);
        reject(new CallTimeoutError());
      }, timeoutMs);
      c.pending.set(id, { resolve, reject, timer });
      const msg: GatewayToAgent = { t: "call", id, method, params };
      c.ws.send(JSON.stringify(msg), (err) => {
        if (err) { c.pending.delete(id); clearTimeout(timer); reject(new NoAgentError()); }
      });
    });
    const p = c.chain.then(run, run);
    c.chain = p.catch(() => undefined);
    return p;
  }
}

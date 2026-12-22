import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { RpcErrorBody, ToolDef } from '@relay/shared';
import { log } from './log';

export class LocalRpcError extends Error {
  constructor(public body: RpcErrorBody) { super(body.message); }
}

interface Waiter { resolve: (v: any) => void; reject: (e: Error) => void }

// Локальный MCP-сервер (mcp-server-for-revit) как дочерний процесс по stdio
export class LocalMcp {
  private child?: ChildProcess;
  private seq = 0;
  private waiters = new Map<number, Waiter>();
  ready = false;
  private starting?: Promise<void>;

  constructor(private command: string[]) {}

  ensure(): Promise<void> {
    if (this.ready && this.child) return Promise.resolve();
    if (!this.starting) {
      this.starting = this.start().finally(() => { this.starting = undefined; });
    }
    return this.starting;
  }

  private async start() {
    const [cmd, ...args] = this.command;
    // stderr читаем сами и пишем в лог: в GUI-сборке консоли нет
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout! }).on('line', (l) => this.onLine(l));
    createInterface({ input: child.stderr! }).on('line', (l) => log('[mcp]', l));
    const dead = (err: Error) => {
      this.ready = false;
      if (this.child === child) this.child = undefined;
      for (const w of this.waiters.values()) w.reject(err);
      this.waiters.clear();
    };
    child.on('exit', () => dead(new Error('локальный MCP-сервер завершился')));
    child.on('error', (e) => dead(e));
    await this.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'revit-relay-agent', version: '1.0.0-beta' },
    }, 60_000);
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.ready = true;
  }

  private send(obj: unknown) {
    this.child?.stdin?.write(JSON.stringify(obj) + '\n');
  }

  private onLine(line: string) {
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id === undefined || m.method) return; // запросы/уведомления от сервера игнорируем
    const w = this.waiters.get(m.id);
    if (!w) return;
    this.waiters.delete(m.id);
    if (m.error) w.reject(new LocalRpcError(m.error)); else w.resolve(m.result);
  }

  // timeoutMs не задан = ждём сколько нужно (тяжёлые операции); лимит держит шлюз
  request(method: string, params?: unknown, timeoutMs?: number): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('локальный MCP-сервер не запущен'));
      const id = ++this.seq;
      let timer: NodeJS.Timeout | undefined;
      if (timeoutMs) timer = setTimeout(() => { this.waiters.delete(id); reject(new Error('timeout')); }, timeoutMs);
      this.waiters.set(id, {
        resolve: (v) => { if (timer) clearTimeout(timer); resolve(v); },
        reject: (e) => { if (timer) clearTimeout(timer); reject(e); },
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  async listTools(): Promise<ToolDef[]> {
    const tools: ToolDef[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, 60_000);
      tools.push(...(r.tools ?? []));
      cursor = r.nextCursor;
    } while (cursor);
    return tools;
  }

  stop() { this.child?.kill(); }
}

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface User {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  revoked: boolean;
  lastUsedAt?: string;
  lastHost?: string;
}

export interface LogEntry {
  ts: string;
  user: string;
  event: string;
  tool?: string;
  status: string;
  ms?: number;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export class Store {
  private users: User[] = [];
  private byHash = new Map<string, User>();
  private recent: LogEntry[] = [];

  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
    if (existsSync(this.usersFile)) this.users = JSON.parse(readFileSync(this.usersFile, "utf8"));
    this.reindex();
    if (existsSync(this.logFile)) {
      const lines = readFileSync(this.logFile, "utf8").split("\n").filter(Boolean).slice(-500);
      this.recent = lines.map((l) => JSON.parse(l));
    }
  }

  private get usersFile() { return join(this.dir, "users.json"); }
  private get logFile() { return join(this.dir, "activity.jsonl"); }

  private reindex() {
    this.byHash.clear();
    for (const u of this.users) this.byHash.set(u.tokenHash, u);
  }

  private save() {
    const tmp = this.usersFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.users, null, 2));
    renameSync(tmp, this.usersFile);
  }

  create(name: string): { user: User; token: string } {
    const token = "rvt_" + randomBytes(24).toString("base64url");
    const user: User = {
      id: randomBytes(6).toString("hex"),
      name: name.trim().slice(0, 100),
      tokenHash: sha(token),
      createdAt: new Date().toISOString(),
      revoked: false,
    };
    this.users.push(user);
    this.reindex();
    this.save();
    return { user, token };
  }

  authenticate(token: string): User | undefined {
    const u = this.byHash.get(sha(token));
    return u && !u.revoked ? u : undefined;
  }

  touch(user: User, host?: string) {
    user.lastUsedAt = new Date().toISOString();
    if (host) user.lastHost = host;
    this.save();
  }

  revoke(id: string): boolean {
    const u = this.users.find((x) => x.id === id);
    if (!u) return false;
    u.revoked = true;
    this.save();
    return true;
  }

  remove(id: string): boolean {
    const n = this.users.length;
    this.users = this.users.filter((x) => x.id !== id);
    this.reindex();
    this.save();
    return this.users.length < n;
  }

  list(): Omit<User, "tokenHash">[] {
    return this.users.map(({ tokenHash, ...rest }) => rest);
  }

  log(e: Omit<LogEntry, "ts">) {
    const entry: LogEntry = { ts: new Date().toISOString(), ...e };
    this.recent.push(entry);
    if (this.recent.length > 500) this.recent.shift();
    appendFileSync(this.logFile, JSON.stringify(entry) + "\n");
  }

  recentLog(): LogEntry[] {
    return [...this.recent].reverse().slice(0, 200);
  }
}

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

export const logDir = join(process.env.APPDATA ?? join(os.homedir(), '.revit-relay'), 'RevitRelay');
export const logFile = join(logDir, 'agent.log');

try {
  mkdirSync(logDir, { recursive: true });
  if (existsSync(logFile) && statSync(logFile).size > 2 * 1024 * 1024) renameSync(logFile, logFile + '.old');
} catch {}

const fmt = (x: unknown) => (typeof x === 'string' ? x : x instanceof Error ? x.message : JSON.stringify(x));

export function log(...a: unknown[]) {
  const line = [new Date().toISOString(), ...a.map(fmt)].join(' ');
  try { appendFileSync(logFile, line + os.EOL); } catch {}
  try { console.log(line); } catch {}
}

// Фатальная ошибка: в лог и (на Windows) в окно сообщения, т.к. консоли в GUI-сборке нет
export function fatal(msg: string) {
  log('ОШИБКА:', msg);
  if (process.platform !== 'win32') return;
  try {
    const text = msg.split("'").join("''");
    const ps = `Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show('${text}', 'Revit Relay')`;
    spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch {}
}

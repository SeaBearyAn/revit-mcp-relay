import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fatal, log } from './log';

export interface Config {
  gatewayUrl: string;
  token: string;
  command: string[];
  maxPayloadMb: number;
}

export function loadConfig(): Config {
  const baseDir = (process as any).pkg ? dirname(process.execPath) : process.cwd();
  const appDataFile = process.env.APPDATA ? join(process.env.APPDATA, 'RevitRelay', 'config.json') : undefined;
  // Порядок поиска: RELAY_CONFIG, рядом с программой, %APPDATA%/RevitRelay/config.json
  const candidates = [process.env.RELAY_CONFIG, join(baseDir, 'config.json'), appDataFile].filter((p): p is string => !!p);
  const file = candidates.find((p) => existsSync(p));
  let raw: Partial<Config> = {};
  if (file) {
    try {
      const text = readFileSync(file, 'utf8');
      raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); // Блокнот может добавить BOM
      log('конфиг:', file);
    } catch (e) {
      fatal('Не удалось прочитать ' + file + ': ' + (e as Error).message);
      process.exit(2);
    }
  }
  const cfg: Config = {
    gatewayUrl: process.env.RELAY_GATEWAY_URL ?? raw.gatewayUrl ?? '',
    token: process.env.RELAY_TOKEN ?? raw.token ?? '',
    command: raw.command ?? (process.platform === 'win32'
      ? ['cmd', '/c', 'npx', '-y', 'mcp-server-for-revit']
      : ['npx', '-y', 'mcp-server-for-revit']),
    maxPayloadMb: raw.maxPayloadMb ?? 256,
  };
  if (!cfg.gatewayUrl || !cfg.token) {
    fatal('Нужны gatewayUrl и token. Создайте config.json рядом с программой или в %APPDATA%/RevitRelay (образец: config.example.json).');
    process.exit(2);
  }
  return cfg;
}

import os from 'node:os';
import WebSocket from 'ws';
import { CLOSE_BAD_TOKEN, CLOSE_EVICTED, type AgentToGateway, type GatewayToAgent } from '@relay/shared';
import { loadConfig } from './config';
import { LocalMcp, LocalRpcError } from './local';
import { log, logFile } from './log';
import { startTray, type TrayHandle } from './tray';

const VERSION = '1.0.0-beta';
const cfg = loadConfig();
const local = new LocalMcp(cfg.command);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let tray: TrayHandle = { setState() {}, notify() {}, kill() {} };

function shutdown(code: number): never {
  local.stop();
  tray.kill();
  process.exit(code);
}

function session(): Promise<{ code: number; wasReady: boolean }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(cfg.gatewayUrl.replace(/\/$/, '') + '/agent', { maxPayload: cfg.maxPayloadMb * 1024 * 1024 });
    let wasReady = false;
    const send = (m: AgentToGateway) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

    ws.on('open', () => send({ t: 'hello', token: cfg.token, host: os.hostname(), version: VERSION }));

    ws.on('message', async (data) => {
      let m: GatewayToAgent;
      try { m = JSON.parse(data.toString()); } catch { return; }
      if (m.t === 'ready') {
        wasReady = true;
        log('подключено к шлюзу как', m.userName);
        tray.setState('connected', 'подключено: ' + m.userName);
        try {
          await local.ensure();
          send({ t: 'tools', tools: await local.listTools() });
        } catch (e) {
          log('не удалось получить список инструментов:', (e as Error).message);
        }
      } else if (m.t === 'call') {
        try {
          await local.ensure();
          const result = await local.request(m.method, m.params);
          send({ t: 'result', id: m.id, result });
        } catch (e) {
          if (e instanceof LocalRpcError) send({ t: 'result', id: m.id, error: e.body });
          else send({ t: 'result', id: m.id, error: { code: -32603, message: (e as Error).message } });
        }
      }
    });

    ws.on('close', (code) => resolve({ code, wasReady }));
    ws.on('error', (e) => log('ошибка соединения:', e.message));
  });
}

async function main() {
  log('Revit Relay Agent', VERSION, 'ПК:', os.hostname(), 'лог:', logFile);
  tray = await startTray(() => { log('выход по команде из трея'); shutdown(0); });
  tray.setState('disconnected', 'подключение...');
  let delay = 2000;
  for (;;) {
    const { code, wasReady } = await session();
    if (code === CLOSE_EVICTED) {
      log('сессия вытеснена: пользователь подключился с другого ПК. Выход.');
      tray.setState('disconnected', 'сессия вытеснена');
      tray.notify('Revit Relay', 'Сессия вытеснена: этот токен запущен на другом ПК.');
      await sleep(5000);
      shutdown(3);
    }
    if (code === CLOSE_BAD_TOKEN) {
      log('токен неверен или отозван. Выход.');
      tray.setState('disconnected', 'токен неверен');
      tray.notify('Revit Relay', 'Токен неверен или отозван. Возьмите новый у администратора.');
      await sleep(5000);
      shutdown(2);
    }
    delay = wasReady ? 2000 : Math.min(delay * 2, 30_000);
    log('соединение потеряно, повтор через', delay / 1000, 'с');
    tray.setState('disconnected', 'нет связи, повтор через ' + delay / 1000 + ' с');
    await sleep(delay);
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (e) => { log('критическая ошибка:', e); shutdown(1); });
process.on('unhandledRejection', (e) => log('необработанная ошибка:', e));
main();

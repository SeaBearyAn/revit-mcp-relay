import { spawn } from 'node:child_process';
import { ICON_CONNECTED, ICON_DISCONNECTED } from './icons';
import { log, logFile } from './log';

export type TrayState = 'connected' | 'disconnected';

export interface TrayHandle {
  setState(state: TrayState, text: string): void;
  notify(title: string, message: string): void;
  kill(): void;
}

const noop: TrayHandle = { setState() {}, notify() {}, kill() {} };

// Значок в трее (только Windows). Если не получилось поднять, работаем без него, только лог.
export async function startTray(onQuit: () => void): Promise<TrayHandle> {
  if (process.platform !== 'win32') return noop;
  try {
    const Tray = require('trayicon');
    const icons = {
      connected: Buffer.from(ICON_CONNECTED, 'base64'),
      disconnected: Buffer.from(ICON_DISCONNECTED, 'base64'),
    };
    // useTempDir: нужен, чтобы вспомогательный exe трея работал внутри pkg
    const tray = await Tray.create({ title: 'Revit Relay', icon: icons.disconnected, useTempDir: 'clean' });
    const openLog = tray.item('Открыть лог', {
      action: () => { spawn('notepad.exe', [logFile], { detached: true, stdio: 'ignore' }).unref(); },
    });
    const quit = tray.item('Выход', { action: () => onQuit() });
    const render = (text: string) => tray.setMenu(tray.item(text, { disabled: true }), openLog, quit);
    render('Запуск...');
    return {
      setState(state, text) {
        tray.setIcon(icons[state]);
        tray.setTitle(('Revit Relay: ' + text).slice(0, 60));
        render(text);
      },
      notify(title, message) { tray.notify(title, message); },
      kill() { try { tray.kill(); } catch {} },
    };
  } catch (e) {
    log('значок в трее недоступен:', e);
    return noop;
  }
}

// Desktop notifications when harness needs you and you are not looking at the terminal.
// Away = the terminal reported losing focus (focus reporting, ESC[?1004h), or, when the terminal
// never reports focus, no key pressed for a while. On unless HARNESS_NOTIFY=0; harness asks again at each start while they are off.
import { execFile } from 'node:child_process';
import { env, stdin, stdout } from 'node:process';

const IDLE_MS = 30_000;
let focused: boolean | undefined;
let lastKey = Date.now();

export function watchFocus(input: NodeJS.EventEmitter = stdin) {
  if (!stdin.isTTY || !stdout.isTTY) return;
  stdout.write('\x1b[?1004h');
  process.on('exit', () => stdout.write('\x1b[?1004l'));
  input.on('keypress', (_s, key: { sequence?: string } | undefined) => {
    if (key?.sequence === '\x1b[I') focused = true;
    else if (key?.sequence === '\x1b[O') focused = false;
    else lastKey = Date.now();
  });
}

const away = () => (focused === undefined ? Date.now() - lastKey > IDLE_MS : !focused);

export function notify(title: string, body: string, always = false): Promise<void> {
  if (env.HARNESS_NOTIFY === '0' || (!always && !away())) return Promise.resolve();
  const text = body.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const ps = (s: string) => s.replace(/'/g, "''");
  const [file, args] = process.platform === 'darwin'
    ? ['osascript', ['-e', `display notification ${JSON.stringify(text)} with title ${JSON.stringify(title)} sound name "Glass"`]]
    : process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; ' +
        `$n.ShowBalloonTip(8000, '${ps(title)}', '${ps(text)}', 'Info'); Start-Sleep -Seconds 8; $n.Dispose()`]]
      : ['notify-send', ['--app-name=harness', title, text]];
  return new Promise((done) => execFile(file, args as string[], () => done()));
}

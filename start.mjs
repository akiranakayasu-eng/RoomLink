// ブラウザ版の起動: サーバーを立ち上げ、会議映像と共有モニターを Edge か Chrome で開く
// Starts the server and opens the meeting page and the share monitor
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const server = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))],
  { stdio: ['ignore', 'pipe', 'inherit'] });

function browser() {
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    return ['\\Microsoft\\Edge\\Application\\msedge.exe', '\\Google\\Chrome\\Application\\chrome.exe']
      .flatMap(path => roots.map(root => root + path)).find(existsSync);
  }
  if (process.platform === 'darwin') {
    return ['/Applications/Google Chrome.app', '/Applications/Microsoft Edge.app'].find(existsSync);
  }
  return null;
}

function open(urls) {
  const found = browser();
  if (found && process.platform === 'win32') spawn(found, urls, { detached: true, stdio: 'ignore' }).unref();
  else if (found) spawn('open', ['-a', found, ...urls]);
  else console.log('Edge か Chrome で次を開いてください / Open these in Edge or Chrome:\n' + urls.join('\n'));
}

createInterface({ input: server.stdout }).once('line', line => {
  const { room, sender } = JSON.parse(line);
  const meeting = new URL('/meeting', room).href;
  console.log(`RoomLink を起動しました。このウィンドウを閉じると終了します。\n会議映像: ${meeting}\n学生用リンク: ${sender}`);
  if (!process.argv.includes('--no-open')) open([room, meeting]);
});
server.on('exit', code => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill());

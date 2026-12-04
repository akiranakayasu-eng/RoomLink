// Build a Windows download using the host's ZIP tool and no npm dependencies.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const zip = resolve(process.argv[2] || join(root, 'build', 'RoomLink-Windows.zip'));
if (extname(zip).toLowerCase() !== '.zip') throw new Error('出力先は .zip にしてください。 / Use a .zip output path.');
mkdirSync(dirname(zip), { recursive: true });
const work = mkdtempSync(join(dirname(zip), '.roomlink-zip-'));
const contents = join(work, 'contents');
const packed = join(work, 'RoomLink-Windows.zip');

try {
  // Only staged runtime files enter the ZIP; local config and recordings stay outside it.
  mkdirSync(contents);
  const topFiles = ['server.mjs', 'start.mjs', 'start-windows.bat', 'README.md'];
  for (const name of topFiles) copyFileSync(join(root, name), join(contents, name));
  for (const [dir, types] of [
    ['public', ['.js', '.mjs', '.html', '.css']],
    ['minutes', ['.mjs']],
    [join('minutes', 'public'), ['.js', '.mjs', '.html', '.css']],
  ]) {
    mkdirSync(join(contents, dir), { recursive: true });
    for (const file of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (file.isFile() && !file.name.startsWith('.') && types.includes(extname(file.name))) {
        copyFileSync(join(root, dir, file.name), join(contents, dir, file.name));
      }
    }
  }
  const entries = [...topFiles, 'public', 'minutes'];
  const [command, args] = process.platform === 'win32'
    ? ['tar.exe', ['-a', '-cf', packed, ...entries]]
    : ['zip', ['-q', '-r', packed, ...entries]];
  execFileSync(command, args, { cwd: contents, stdio: 'inherit' });
  renameSync(packed, zip);
  console.log(zip);
} finally {
  rmSync(work, { recursive: true, force: true });
}

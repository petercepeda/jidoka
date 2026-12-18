// Builds Jidoka as an app for this computer: Jidoka.app on a Mac, a Jidoka folder with Jidoka.exe on Windows.
// `--install` (Mac only) also puts it in /Applications, replacing an older copy.
//
// Built on the computer that runs it, so a Mac never marks it as downloaded and opens it without a warning.
// It is not signed with a developer certificate: it is for this computer, not for handing out.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'electron-builder';

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(app, 'release');
const stage = path.join(out, 'stage');
const mac = process.platform === 'darwin';
const install = process.argv.includes('--install');

const run = (cmd, args) => execFileSync(cmd, args, { cwd: app, stdio: 'inherit' });
execSync('npm run build', { cwd: app, stdio: 'inherit' }); // npm is a script on Windows, so it goes through a shell

// The main process and preload are bundled with everything they use, and the page is plain files, so the app needs
// only dist/ and a package.json with no dependencies: nothing from node_modules, and nothing from the workspace.
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(path.join(app, 'dist'), path.join(stage, 'dist'), { recursive: true, filter: (p) => !p.endsWith('.map') });
const electronVersion = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.resolve('electron'))), 'package.json'), 'utf8')).version;
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'jidoka', productName: 'Jidoka', version: '0.1.0', description: 'Jidoka', main: 'dist/main/main.cjs' }, null, 2));

await build({
  projectDir: stage,
  config: {
    appId: 'dev.jidoka.app',
    productName: 'Jidoka',
    electronVersion,
    directories: { output: out },
    files: ['dist/**', 'package.json'],
    npmRebuild: false,
    // A folder, not an installer: nothing to click through, and the Mac step below copies it into place.
    mac: { target: ['dir'], category: 'public.app-category.developer-tools', identity: null },
    win: { target: ['dir'], signAndEditExecutable: false },
    linux: { target: ['dir'] },
  },
});

const built = fs.readdirSync(out).map((d) => path.join(out, d)).filter((d) => d !== stage && fs.statSync(d).isDirectory());
if (mac) {
  const bundle = built.map((d) => path.join(d, 'Jidoka.app')).find((p) => fs.existsSync(p));
  if (!bundle) throw new Error('The build finished but Jidoka.app is not where it should be.');
  // Changing the app's files breaks Electron's own signature, and Apple chips will not run an app without one. Sign it for this computer only.
  run('codesign', ['--force', '--deep', '--sign', '-', bundle]);
  if (install) {
    const dest = '/Applications/Jidoka.app';
    fs.rmSync(dest, { recursive: true, force: true });
    run('ditto', [bundle, dest]);
    console.log(`\nInstalled ${dest}. Open it from Launchpad or Spotlight.`);
  } else console.log(`\nBuilt ${bundle}. Run "npm run install-app -w @jidoka/app" to put it in /Applications.`);
} else console.log(`\nBuilt ${built.join(', ')}`);

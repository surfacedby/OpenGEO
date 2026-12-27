const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { readdirSync, renameSync, existsSync } = require('node:fs');
const { name, storageName } = require('../brand/identity.json');

/**
 * Electron reads CFBundleName before loading JavaScript, for both Keychain
 * access and child process lookup. Keep that private namespace consistent
 * while Finder, the main executable and the Dock use the display name.
 */
module.exports = async ({ electronPlatformName, appOutDir }) => {
  if (electronPlatformName !== 'darwin') return;
  const contents = join(appOutDir, name + '.app', 'Contents');
  const plist = (...args) => execFileSync('/usr/bin/plutil', args, { encoding: 'utf8' }).trim();
  const read = (path, key) => plist('-extract', key, 'raw', '-o', '-', join(path, 'Info.plist'));
  if (read(contents, 'CFBundleName') !== storageName || read(contents, 'CFBundleDisplayName') !== name ||
      read(contents, 'CFBundleExecutable') !== name) throw new Error('Unexpected Mac application identity');
  const root = join(contents, 'Frameworks');
  const helpers = readdirSync(root).filter(file => file.startsWith(name + ' Helper') && file.endsWith('.app'));
  if (!helpers.includes(name + ' Helper.app') || !helpers.includes(name + ' Helper (Renderer).app'))
    throw new Error('Missing Electron helpers');
  for (const file of helpers) {
    const from = file.slice(0, -4);
    const to = storageName + from.slice(name.length);
    const inner = join(root, file, 'Contents');
    const destination = join(root, to + '.app');
    if (existsSync(destination) || read(inner, 'CFBundleExecutable') !== from) throw new Error('Unexpected helper ' + file);
    renameSync(join(inner, 'MacOS', from), join(inner, 'MacOS', to));
    plist('-replace', 'CFBundleExecutable', '-string', to, join(inner, 'Info.plist'));
    renameSync(join(root, file), destination);
  }
};

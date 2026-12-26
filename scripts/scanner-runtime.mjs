import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { scannerImages } from './scanner-config.mjs';

// These binaries are extracted from the corresponding official release archives.
const nativeReleases = {
  gitleaks: { version: '8.30.1', directory: 'gitleaks-windows', sha256: '17157e2ee8b76fc8b1d8bee607a250e34b8a8023c8bc81822d4b5ee4d78fcb7c' },
  trufflehog: { version: '3.97.9', directory: 'trufflehog-windows', sha256: 'a1825a8b0feb00a0a3a2b1fed765fdde4d0d65c9e775adb91ff5be15170ec5db' },
};

function windowsGitUri(directory) {
  const path = directory.replaceAll('\\', '/');
  if (!/^[A-Za-z]:\//.test(path)) throw new Error('Native Git history scans require a local Windows drive.');
  // This pinned scanner duplicates the drive for standard triple-slash file URLs.
  return 'file://' + path.split('/').map((part, index) => index === 0 ? part : encodeURIComponent(part)).join('/');
}

function nativeBinary(scanner) {
  if (process.platform !== 'win32') throw new Error('Pinned native scanners currently support Windows x64 only.');
  const release = nativeReleases[scanner];
  const file = resolve(process.env.OPENGEO_SCANNER_DIR, release.directory, scanner + '.exe');
  if (!existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== release.sha256)
    throw new Error('Scanner binary does not match its pinned release digest.');
  return { file, release };
}

/** Scan installed packages in bounded groups. A single Windows filesystem pass can
 * exit before reaching the last package. Include hidden files and fail on any drift. */
export function filesystemGroups(root) {
  const entries = readdirSync(root, { withFileTypes: true });
  const modules = entries.find(entry => entry.name === 'node_modules' && entry.isDirectory());
  if (!modules) return [[root]];
  const directory = resolve(root, modules.name);
  const dependencies = readdirSync(directory).map(name => resolve(directory, name));
  if (!dependencies.length) return [[root]];
  const groups = [];
  const other = entries.filter(entry => entry !== modules).map(entry => resolve(root, entry.name));
  for (const paths of [other, dependencies]) {
    for (let start = 0; start < paths.length; start += 48) groups.push(paths.slice(start, start + 48));
  }
  return groups;
}

function requireComplete(scanner, exit, batch) {
  const accepted = scanner === 'gitleaks' ? [0, 1] : [0, 183];
  if (!accepted.includes(exit)) {
    throw Object.assign(new Error(scanner + ' scan incomplete (exit ' + exit + ').'), {
      code: scanner + '-incomplete' + (batch ? '-batch-' + batch : ''), status: exit,
    });
  }
}

/** Keep detector output private; callers receive only paths, rules and scan provenance. */
export function runScanner(scanner, directory, report, history = false) {
  const native = !!process.env.OPENGEO_SCANNER_DIR;
  const target = native ? resolve(directory) : '/repo';
  // Bound parallel file readers on Windows. This changes scheduling only. All detectors
  // and fail-on-scan-errors remain enabled, including for unpacked release files.
  const workers = native && scanner === 'trufflehog' && !history ? 3 : undefined;
  const command = scanner === 'gitleaks'
    ? [history ? 'git' : 'dir', target, '--redact=100', '--ignore-gitleaks-allow', '--max-decode-depth=3', '--report-format=json', '--report-path=' + (native ? report : '/tmp/report.json'), ...(history ? ['--log-opts=--all'] : [])]
    : [history ? 'git' : 'filesystem', history ? (native ? windowsGitUri(target) : 'file:///repo') : target, ...(workers ? ['--concurrency=' + workers] : []), '--no-verification', '--no-update', '--no-ignore-tag', '--fail-on-scan-errors', '--json', '--fail'];
  let logs, provenance;
  if (native) {
    const { file, release } = nativeBinary(scanner);
    const groups = workers ? filesystemGroups(target) : [[target]];
    logs = '';
    for (const [index, group] of groups.entries()) {
      const args = workers ? [command[0], ...group, ...command.slice(2)] : command;
      const result = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true });
      if (result.error) throw result.error;
      requireComplete(scanner, result.status, index + 1);
      logs += result.stdout + '\n';
    }
    if (workers && JSON.stringify(groups) !== JSON.stringify(filesystemGroups(target)))
      throw new Error('Filesystem scan inputs changed during review.');
    provenance = { transport: 'native', workers, batches: groups.length, version: release.version, sha256: release.sha256, credentialVerification: false, networkIsolated: false };
  } else {
    const name = 'opengeo-audit-' + randomUUID();
    // WSL is optional for Windows Docker bridges that lose command output.
    // Every transport must return a valid terminal state before a scan can pass.
    const wsl = process.platform === 'win32' && process.env.OPENGEO_DOCKER_TRANSPORT === 'wsl';
    const docker = (args) => execFileSync(wsl ? 'wsl' : 'docker', wsl ? ['--exec', 'docker', ...args] : args,
      { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const localPath = path => wsl
      ? execFileSync('wsl', ['--exec', 'wslpath', '-a', '-u', resolve(path)], { encoding: 'utf8' }).trim()
      : resolve(path);
    try {
      // Scan the exact files without making another copy of dependencies or builds.
      docker(['create', '--pull', 'never', '--name', name, '--network', 'none',
        '--mount', 'type=bind,source=' + localPath(directory) + ',target=/repo,readonly', scannerImages[scanner], ...command]);
      docker(['start', name]); docker(['wait', name]);
      const status = JSON.parse(docker(['inspect', name, '--format', '{{json .State}}']));
      if (status.Running || status.OOMKilled || status.Status !== 'exited' || !Number.isInteger(status.ExitCode))
        throw new Error('Scanner did not exit normally.');
      requireComplete(scanner, status.ExitCode);
      logs = docker(['logs', name]);
      if (scanner === 'gitleaks') docker(['cp', name + ':/tmp/report.json', localPath(report)]);
    } finally { try { docker(['rm', '-f', name]); } catch {} }
    provenance = { transport: 'docker', image: scannerImages[scanner], credentialVerification: false, networkIsolated: true };
  }
  let findings;
  if (scanner === 'gitleaks') {
    if (!existsSync(report)) throw new Error('Gitleaks report is missing.');
    findings = JSON.parse(readFileSync(report, 'utf8')).map(row => ({ path: row.File, rule: 'gitleaks:' + row.RuleID, ...(history ? { commit: row.Commit } : {}) }));
  } else {
    findings = [];
    for (const line of logs.split('\n')) {
      let row; try { row = JSON.parse(line); } catch { continue; }
      if (row.DetectorName) findings.push({ path: row.SourceMetadata?.Data?.Filesystem?.file ?? row.SourceMetadata?.Data?.Git?.file ?? '(unknown)', rule: 'trufflehog:' + row.DetectorName, ...(history ? { commit: row.SourceMetadata?.Data?.Git?.commit } : {}) });
    }
  }
  findings = findings.map(finding => ({ ...finding, path: (native && !history && resolve(finding.path).startsWith(resolve(directory) + '\\') ? relative(directory, finding.path) : finding.path.replace(/^\/repo\//, '')).replaceAll('\\', '/') }));
  return { findings, provenance };
}

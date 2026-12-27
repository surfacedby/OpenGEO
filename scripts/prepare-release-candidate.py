"""Exercise actual installers and an existing beta workspace on matching hosted runners."""
from pathlib import Path
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tarfile
from release_files import digest, download_public, git, inventory, upload

source = os.environ['REVIEW_SOURCE']
target = os.environ['REVIEW_TARGET']
assert source == git('rev-parse', 'HEAD') and not git('status', '--porcelain=v1')
assert target in ['windows-x64', 'macos-x64', 'macos-arm64']
root = Path.cwd()
out = Path(os.environ['RUNNER_TEMP']) / ('release-' + target)
out.mkdir()
version = json.loads((root / 'package.json').read_text())['version']
suffix = '.exe' if target.startswith('windows') else '.dmg'
name = 'AsCited-' + version + '-' + target + suffix
candidate = out / name
build = root / 'release' / ('candidate' if suffix == '.exe' else 'mac-sealed')
files = list(build.glob('*' + suffix))
assert len(files) == 1
shutil.copyfile(files[0], candidate)
# Pin the last published installers so upgrade checks exercise the exact builds users received.
previous_version = '0.1.0-beta.14'
old_hash = {
    'windows-x64': 'dc004624a46495e45bf3f19b79b82672f3f568dc7a3cace14dbc1f3bb12a88d7',
    'macos-arm64': '2c1af25a547ee0e4a85a9ef7ce81fbfaedc817c70bfaa5a778c36968b48344ee',
    'macos-x64': '593c8f21a3ea242034fb1512bf491979f3d0a6c32806e9a8f05657c67853693a',
}[target]
previous = out / ('previous' + suffix)
download_public(f'https://github.com/surfacedby/AsCited/releases/download/v{previous_version}/OpenGEO-{previous_version}-{target}{suffix}', previous, old_hash)
profile = out / 'upgrade-profile'
profile.mkdir()
receipt = out / 'upgrade-workspace.json'
installation = out / 'installation'
payload = out / 'payload'
signatures = {}


def install(installer):
    product = 'OpenGEO' if installer == previous else 'AsCited'
    if suffix == '.exe':
        # NSIS requires /D as the final argument, without embedded quotes.
        subprocess.run([str(installer), '/S', '/D=' + str(installation)], check=True, timeout=180)
        assert (installation / f'{product}.exe').is_file()
        return installation / f'{product}.exe'
    attached = plistlib.loads(subprocess.check_output(['hdiutil', 'attach', '-readonly', '-nobrowse', '-plist', str(installer)]))
    mounts = [Path(row['mount-point']) for row in attached['system-entities'] if 'mount-point' in row]
    assert len(mounts) == 1
    mount = mounts[0]
    try:
        app = installation / f'{product}.app'
        if app.exists():
            shutil.rmtree(app)
        installation.mkdir(exist_ok=True)
        before = inventory(mount / f'{product}.app')
        subprocess.run(['ditto', str(mount / f'{product}.app'), str(app)], check=True)
        assert before == inventory(app)
    finally:
        subprocess.run(['hdiutil', 'detach', str(mount)], check=True)
    return app / 'Contents/MacOS' / product


def smoke(executable, phase=None, label=None):
    command = ['node', 'scripts/desktop-smoke.mjs', str(executable)]
    if phase:
        command += ['--profile', str(profile), '--phase', phase, '--receipt', str(receipt)]
    log_name = label or phase or 'fresh'
    with (out / ('smoke-' + log_name + '.stdout')).open('wb') as stdout, (out / ('smoke-' + log_name + '.stderr')).open('wb') as stderr:
        result = subprocess.run(command, stdout=stdout, stderr=stderr, timeout=180)
    if result.returncode:
        # This isolated test profile contains synthetic data; retain the actual failure in the job log too.
        print((out / ('smoke-' + log_name + '.stderr')).read_text(), file=sys.stderr)
        raise RuntimeError('Installed workflow failed at phase ' + str(phase))


keychain_consent = None
if suffix == '.dmg':
    # Fresh startup uses the normal runner Keychain. The upgrade's synthetic value
    # uses a separate owner-authorized Keychain because ad hoc code updates need consent.
    executable = install(candidate)
    built_app = build / ('mac-arm64' if target.endswith('arm64') else 'mac') / 'AsCited.app'
    assert inventory(built_app) == inventory(installation / 'AsCited.app'), 'Consent must bind the exact mounted installer code'
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(installation / 'AsCited.app')], check=True, timeout=30)
    smoke(executable)
    shutil.rmtree(installation / 'AsCited.app')
    old_executable = install(previous)
    controller = out / 'keychain-fixture'
    subprocess.run(['clang', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'Security', 'scripts/mac-keychain-fixture.m', '-o', str(controller)], check=True, timeout=60)
    try:
        subprocess.run([str(controller), 'setup', str(out), str(installation / 'OpenGEO.app'), str(built_app)], check=True, timeout=30)
        smoke(old_executable, 'seed')
        executable = install(candidate)
        smoke(executable, 'verify')
        shutil.rmtree(installation / 'OpenGEO.app')
    finally:
        if (out / 'keychain-state.json').exists():
            subprocess.run([str(controller), 'cleanup', str(out)], check=True, timeout=30)
    keychain_consent = json.loads((out / 'keychain-consent.json').read_text())
    cleanup = json.loads((out / 'keychain-cleanup.json').read_text())
    assert cleanup['originalDefaultAndSearchRestored'] and cleanup['ownedKeychainRemoved']
    keychain_consent.update(cleanup)
    keychain_consent['fixtureSourceSha256'] = digest(root / 'scripts/mac-keychain-fixture.m')
else:
    executable = install(candidate)
    smoke(executable)
    subprocess.run(['pwsh', '-NoProfile', '-File', 'scripts/verify-installer-finish.ps1', '-Installer', str(candidate), '-Installation', str(installation), '-Receipt', str(out / 'installer-finish.json')], check=True, timeout=240)
    old_executable = install(previous)
    smoke(old_executable, 'seed')
    subprocess.run(['node', 'scripts/desktop-update-smoke.mjs', str(old_executable), str(candidate), str(profile), str(out / 'automatic-update.json'), previous_version], check=True, timeout=300)
    smoke(executable, 'verify', 'verify-after-update')
if suffix == '.exe':
    built = build / 'win-unpacked'
    actual = inventory(installation)
    expected = inventory(built)
    assert all(actual.get(path) == row for path, row in expected.items())
    assert set(actual) - set(expected) == {'Uninstall AsCited.exe'}
    shutil.copytree(installation, payload)
    signature_script = out / 'signature.ps1'
    signature_result = out / 'signature.json'
    signature_script.write_text('param([string]$Installer,[string]$Output)\n$ErrorActionPreference="Stop"\n@{status=[string](Get-AuthenticodeSignature -LiteralPath $Installer).Status} | ConvertTo-Json -Compress | Set-Content -LiteralPath $Output -Encoding utf8\n')
    result = subprocess.run(['pwsh', '-NoProfile', '-File', str(signature_script), '-Installer', str(candidate), '-Output', str(signature_result)], capture_output=True, check=True)
    (out / 'signature.stdout').write_bytes(result.stdout)
    (out / 'signature.stderr').write_bytes(result.stderr)
    actual_signature = json.loads(signature_result.read_text(encoding='utf-8-sig'))
    assert actual_signature['status'] == 'NotSigned', repr(actual_signature)
    signatures = {'windowsAuthenticode': 'NotSigned'}
    uninstaller = installation / 'Uninstall AsCited.exe'
    subprocess.run([str(uninstaller), '/S', '_?=' + str(installation)], check=True, timeout=180)
    assert not (installation / 'AsCited.exe').exists()
else:
    app = installation / 'AsCited.app'
    built = build / ('mac-arm64' if target.endswith('arm64') else 'mac') / 'AsCited.app'
    assert inventory(built) == inventory(app)
    for key, command in {
        'display': ['codesign', '-dv', '--verbose=4', str(app)],
        'verify': ['codesign', '--verify', '--deep', '--strict', str(app)],
        'gatekeeper': ['spctl', '--assess', '--type', 'execute', '--verbose=4', str(app)],
    }.items():
        result = subprocess.run(command, capture_output=True, text=True, timeout=30)
        signatures[key] = {'exit': result.returncode, 'stdout': result.stdout, 'stderr': result.stderr}
    assert signatures['verify']['exit'] == 0 and 'Signature=adhoc' in signatures['display']['stderr']
    payload.mkdir()
    subprocess.run(['ditto', str(app), str(payload / 'AsCited.app')], check=True)
    shutil.rmtree(app)
assert not git('status', '--porcelain=v1')
record = {'source': source, 'runId': os.environ['GITHUB_RUN_ID'], 'target': target, 'version': version,
          'installer': {'name': name, 'bytes': candidate.stat().st_size, 'sha256': digest(candidate)},
          'payload': inventory(payload), 'previousInstallerSha256': old_hash,
          'freshInstalledWorkflow': True, 'upgradeWorkspaceAndOsEncryptedStorage': True,
          'assistedFinishScreen': json.loads((out / 'installer-finish.json').read_text(encoding='utf-8-sig')) if suffix == '.exe' else None,
          'packagedAutomaticUpdate': json.loads((out / 'automatic-update.json').read_text()) if suffix == '.exe' else None,
          'macUpgradeExplicitKeychainConsent': keychain_consent,
          'removedOwnedInstallation': True, 'signatures': signatures,
          'cleanMachineCertification': False, 'publicationApproved': False}
(out / 'candidate.json').write_text(json.dumps(record, indent=2))
bundle = out / ('candidate-' + os.environ['GITHUB_RUN_ID'] + '-' + target + '.tar.gz')
with tarfile.open(bundle, 'w:gz', dereference=False) as archive:
    for path in [candidate, out / 'candidate.json', payload, *out.glob('smoke-*.stdout'), *out.glob('smoke-*.stderr'), *out.glob('*finish.json'), *out.glob('automatic-update.json')]:
        archive.add(path, arcname=path.name, recursive=True)
upload(bundle)
print(json.dumps({'target': target, 'installerSha256': record['installer']['sha256'], 'installedAndUpgradeChecks': True, 'privateBundleSha256': digest(bundle)}))

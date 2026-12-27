"""Keep candidates private until exact runtime, source and payload reviews approve publication."""
from pathlib import Path, PureWindowsPath
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import struct
import sys
import tarfile
import tempfile
import urllib.request
from release_files import api, digest, download_asset, extract_bundle, git, inventory, review_release, upload, verify_bundle_inventory
from release_updates import update_feeds

TARGETS = ['windows-x64', 'macos-arm64', 'macos-x64']
# GitHub reports expanded matrix names for jobs that ran and the bare job ID
# for other phases skipped by release.yml. Update these with any workflow change.
REQUIRED_RUNS = {
    'prepare': ('release.yml', {
        'candidate (windows-2022, windows-x64, win, x64)',
        'candidate (macos-15, macos-arm64, mac, arm64)',
        'candidate (macos-15-intel, macos-x64, mac, x64)',
        'docker (ubuntu-24.04)', 'docker (ubuntu-24.04-arm)',
    }, {'audit', 'inspect', 'publish'}),
    'audit': ('release.yml', {f'audit ({target})' for target in TARGETS}, {'candidate', 'docker', 'inspect', 'publish'}),
    'applicationRun': ('verify.yml', {
        'keychain (macos-15)', 'keychain (macos-15-intel)',
        'application (windows-2022)', 'application (macos-15)', 'application (macos-15-intel)',
        'application (ubuntu-24.04)', 'application (ubuntu-24.04-arm)',
    }, set()),
    'remoteRun': ('verify-remote-access.yml', {'remote'}, set()),
}
source = os.environ.get('REVIEW_SOURCE', '')
run = os.environ.get('CANDIDATE_RUN', '')
phase = sys.argv[1] if len(sys.argv) > 1 else ''


def publication_tree(source_commit):
    """Allow publisher repairs without rebuilding or relabeling verified application bytes."""
    head = git('rev-parse', 'HEAD')
    assert not git('status', '--porcelain=v1')
    assert api('repos/surfacedby/AsCited/git/ref/heads/master')['object']['sha'] == head
    subprocess.run(['git', 'merge-base', '--is-ancestor', source_commit, head], check=True)
    tooling = {'.github/workflows/release.yml', 'scripts/release-review.py',
               'scripts/inspect_release_metadata.py', 'tests/package_inspection_test.py',
               'tests/release_publication_test.py'}
    assert set(git('diff', '--name-only', source_commit, head).splitlines()) <= tooling, 'Application source changed after qualification'
    return head


def release_for_tag(tag):
    """Drafts require release listing/ID; the tag endpoint only returns published releases."""
    matches, page = [], 1
    while True:
        rows = api('repos/surfacedby/AsCited/releases?per_page=100&page=' + str(page))
        matches.extend(row for row in rows if row['tag_name'] == tag)
        if len(rows) < 100:
            break
        page += 1
    assert len(matches) == 1, 'Release tag must identify exactly one release'
    release = api('repos/surfacedby/AsCited/releases/' + str(matches[0]['id']))
    assert release['tag_name'] == tag and release['id'] == matches[0]['id']
    return release


def require_successful_run(run_id, gate):
    """A green workflow can skip every required job. Check each job's last actual attempt."""
    assert re.fullmatch('[1-9][0-9]*', str(run_id)), 'Invalid qualification run ID'
    path, required, skipped = REQUIRED_RUNS[gate]
    route = 'repos/surfacedby/AsCited/actions/runs/' + str(run_id)
    workflow = api(route)
    assert (workflow['id'], workflow['head_sha'], workflow['path'], workflow['head_branch'], workflow['event']) == (
        int(run_id), source, '.github/workflows/' + path, 'master', 'workflow_dispatch'
    ), f'{gate} must be dispatched on the exact release source on master'
    assert workflow['status'] == 'completed' and workflow['conclusion'] == 'success', f'{gate} did not pass'
    # A partial rerun may leave successful jobs only on earlier attempts. The API
    # does not promise attempt order, so never let an earlier pass mask a later skip.
    latest, seen = {}, set()
    unassigned, deferred = set(), set()
    page, total = 1, None
    while True:
        batch = api(f'{route}/jobs?filter=all&per_page=100&page={page}')
        if total is None:
            total = batch['total_count']
        assert total == batch['total_count'] and batch['jobs'], f'Incomplete or changing {gate} job list'
        for job in batch['jobs']:
            name, attempt = job['name'], job['run_attempt']
            assert job['run_id'] == workflow['id'] and job['head_sha'] == source and job['status'] == 'completed'
            assert 1 <= attempt <= workflow['run_attempt'] and (name, attempt) not in seen, f'Ambiguous {gate} attempt'
            seen.add((name, attempt))
            if gate == 'applicationRun' and not job.get('runner_name') and job.get('steps') == []:
                if name in required and name.startswith('keychain (') and job['conclusion'] == 'cancelled':
                    unassigned.add(attempt)
                if name == 'application' and job['conclusion'] == 'skipped':
                    # GitHub records an unexpanded matrix when the prerequisite never gets a runner.
                    # A retry must actually run every platform after this attempt.
                    deferred.add(attempt)
                    continue
            if name not in latest or latest[name]['run_attempt'] < attempt:
                latest[name] = job
        assert len(seen) <= total, f'Inconsistent {gate} job count'
        if len(seen) == total:
            break
        page += 1
    if deferred:
        assert deferred <= unassigned, 'Missing unassigned Keychain prerequisite'
        for name in required:
            if name.startswith('application ('):
                assert name in latest and latest[name]['run_attempt'] > max(deferred), 'Incomplete application retry'
                assert not any((name, attempt) in seen for attempt in deferred), 'Ambiguous application matrix'
    successes = {name for name, job in latest.items() if job['conclusion'] == 'success'}
    assert successes == required, f'{gate} job coverage differs: {sorted(successes ^ required)}'
    assert all(name in skipped and latest[name]['conclusion'] == 'skipped' for name in latest.keys() - required)
    assert any(latest[name]['run_attempt'] == workflow['run_attempt'] for name in required), f'Stale {gate} job list'


def scope():
    assert re.fullmatch('[0-9a-f]{40}', source) and re.fullmatch('[0-9]+', os.environ['REVIEW_RELEASE'])
    if phase == 'publish':
        publication_tree(source)
    else:
        assert source == git('rev-parse', 'HEAD') and not git('status', '--porcelain=v1')
        assert api('repos/surfacedby/AsCited/git/ref/heads/master')['object']['sha'] == source
    review_release()
    if phase != 'scope':
        assert re.fullmatch('[0-9]+', run)
        require_successful_run(run, 'prepare')


def seven_extract(archive, output):
    listing = subprocess.check_output(['7z', 'l', '-slt', str(archive)], text=True)
    for line in listing.split('----------', 1)[-1].splitlines():
        if line.startswith('Path = '):
            path = PureWindowsPath(line[7:])
            assert not path.is_absolute() and not path.drive and '..' not in path.parts
        assert not line.startswith(('Symbolic Link = ', 'Hard Link = '))
    subprocess.run(['7z', 'x', str(archive), '-o' + str(output), '-y'], check=True, stdout=subprocess.DEVNULL)


def manual_review_metadata(payload, app, asar, native_files, app_files, provenance, findings):
    """Retain bounded exact metadata privately without transferring installers."""
    files = []
    selected = {(str(payload), row['path']) for row in provenance['differencesRequireReview']}
    selected.update((str(app), row['path']) for row in findings if row.get('scope') == 'artifact:app-asar')
    selected.update((str(payload), row['path']) for row in findings if row.get('scope') == 'artifact:payload' and row.get('path') == 'Uninstall AsCited.exe')
    for home, relative in sorted(selected):
        path = Path(home) / relative
        if path.name not in ['package.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'CodeResources', 'Uninstall AsCited.exe'] and path.suffix != '.plist':
            continue
        canonical = path.resolve(strict=True)
        assert canonical.is_relative_to(Path(home).resolve())
        rows = native_files if Path(home) == payload else app_files
        native = rows[canonical.relative_to(Path(home).resolve()).as_posix()]
        assert native['kind'] == 'file' and canonical.stat().st_size == native['bytes'] <= 1_000_000 and digest(canonical) == native['sha256']
        data = canonical.read_bytes()
        files.append({'scope': 'artifact:payload' if Path(home) == payload else 'artifact:app-asar', 'path': relative,
                      'sha256': native['sha256'], 'bytes': len(data), 'base64': base64.b64encode(data).decode('ascii')})
    # This is the original container header, including its pickle padding. Its
    # offsets can be checked against the separately inventoried unpacked files.
    header = json.loads(subprocess.check_output(['node', '-e', 'const {headerSize}=require("@electron/asar").getRawHeader(process.argv[1]);console.log(JSON.stringify({headerSize}));', str(asar)], timeout=30))
    assert 0 < header['headerSize'] < 8_000_000
    with asar.open('rb') as stream:
        raw_header = stream.read(header['headerSize'] + 8)
    assert len(raw_header) == header['headerSize'] + 8
    result = {'files': files, 'asarHeader': {'containerSha256': digest(asar), 'containerBytes': asar.stat().st_size,
              'headerBytes': len(raw_header), 'headerSha256': hashlib.sha256(raw_header).hexdigest(), 'base64': base64.b64encode(raw_header).decode('ascii')}}
    executable = next((row for row in provenance['differencesRequireReview'] if row['path'] == 'AsCited.exe'), None)
    if executable:
        assert executable['nonResourceSectionsEqual'] is True
        image = (payload / 'AsCited.exe').read_bytes()
        assert hashlib.sha256(image).hexdigest() == executable['sha256']
        assert image[:2] == b'MZ'
        pe = struct.unpack_from('<I', image, 0x3c)[0]
        assert image[pe:pe + 4] == b'PE\0\0'
        count = struct.unpack_from('<H', image, pe + 6)[0]
        table = pe + 24 + struct.unpack_from('<H', image, pe + 20)[0]
        assert 0 < count < 97 and table + count * 40 <= len(image)
        resources = []
        for index in range(count):
            row = table + index * 40
            if image[row:row + 8].rstrip(b'\0') == b'.rsrc':
                size, offset = struct.unpack_from('<II', image, row + 16)
                assert 0 < size <= 4_000_000 and offset + size <= len(image)
                data = image[offset:offset + size]
                assert hashlib.sha256(data).hexdigest() == executable['packagedSections']['.rsrc']
                resources.append({'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'base64': base64.b64encode(data).decode('ascii')})
        assert len(resources) == 1
        result['windowsBrandingResource'] = resources[0]
    return result


def verify_application_files(app_files):
    """Reject a partial desktop runtime or artwork outside the reviewed package list."""
    tracked = set(git('ls-files').splitlines())
    patterns = json.loads(Path('package.json').read_text(encoding='utf-8'))['build']['files']
    assets = {path for path in patterns if path.startswith('assets/')}
    required = assets | {'LICENSE', 'THIRD_PARTY_NOTICES.md', 'assets/Inter-OFL.txt'}
    required.update(path for path in tracked if path.startswith('desktop/') and path.endswith('.cjs'))
    assert required <= tracked, 'Desktop resources must be explicit tracked files'
    for path, row in app_files.items():
        if path.startswith(('assets/', 'desktop/')) and row['kind'] != 'directory':
            assert row['kind'] == 'file' and path in tracked, f'Unexpected application entry: {path}'
            if path.startswith('assets/'):
                assert path in assets, f'Unlisted artwork or asset: {path}'
            required.add(path)
    for path in sorted(required):
        row = app_files.get(path)
        assert row and row['kind'] == 'file', f'Missing packaged file: {path}'
        assert digest(Path(path)) == row['sha256'], f'Packaged application source differs: {path}'


def audit():
    target = os.environ['REVIEW_TARGET']
    assert target in TARGETS
    out = Path(tempfile.mkdtemp(prefix='opengeo-release-review-'))
    bundle = download_asset('candidate-' + run + '-' + target + '.tar.gz', out)
    unpacked = extract_bundle(bundle, out / 'candidate')
    record = json.loads((unpacked / 'candidate.json').read_text())
    assert record['source'] == source and record['runId'] == run and record['target'] == target
    assert record['freshInstalledWorkflow'] and record['upgradeWorkspaceAndOsEncryptedStorage'] and record['removedOwnedInstallation']
    if target == 'windows-x64':
        finish = record['assistedFinishScreen']
        assert all(finish[key] is True for key in ['finishScreen', 'launchCheckbox', 'shortcutCheckbox', 'shortcutTargetVerified'])
        assert finish['installerExit'] == 0
        update = record['packagedAutomaticUpdate']
        assert all(update[key] is True for key in ['packagedUpdateDownload', 'explicitInstallRequired', 'unsavedWorkBlockedInstall', 'actualInstallerCompleted', 'relaunchedBySeparateWorkspaceVerification'])
        assert update['completeDownloads'] == 1
        update_finish = json.loads((unpacked / 'automatic-update.json.finish.json').read_text(encoding='utf-8-sig'))
        assert update_finish == finish
    if target.startswith('macos'):
        consent = record['macUpgradeExplicitKeychainConsent']
        assert consent['trustedDecryptClients'] == 2 and consent['explicitFixtureOwnerConsent']
        assert consent['protectedKeychainFormat'] is True and len(consent['partitionMetadataBefore']) == 1
        assert len(set(consent['partitionCodeIdentities'])) == 2 and consent['unlistedClientDenied'] is True
        assert all(re.fullmatch(r'cdhash:[0-9a-f]{40}', identity) for identity in consent['partitionCodeIdentities'])
        assert consent['originalDefaultAndSearchRestored'] and consent['ownedKeychainRemoved']
        assert consent['fixtureSourceSha256'] == digest('scripts/mac-keychain-fixture.m')
    installer = unpacked / record['installer']['name']
    assert digest(installer) == record['installer']['sha256'] and installer.stat().st_size == record['installer']['bytes']
    payload = unpacked / 'payload'
    transport = verify_bundle_inventory(bundle, payload, record['payload'], 'darwin' if target.startswith('macos') else 'win32')
    asar = payload / ('AsCited.app/Contents/Resources/app.asar' if target.startswith('macos') else 'resources/app.asar')
    app = out / 'app-asar'
    subprocess.run(['node', '-e', "require('@electron/asar').extractAll(process.argv[1],process.argv[2])", str(asar), str(app)], check=True)
    app_files = inventory(app)
    assert json.loads((app / 'package.json').read_text())['version'] == record['version']
    verify_application_files(app_files)
    assert (app / 'dist-server/main.js').is_file() and (app / 'dist/index.html').is_file()
    extra = []
    if target == 'windows-x64':
        wrapper = out / 'nsis-wrapper'
        seven_extract(installer, wrapper)
        archives = list(wrapper.rglob('app-64.7z'))
        assert len(archives) == 1
        extracted = out / 'nsis-application'
        seven_extract(archives[0], extracted)
        installed_files = {k: v['sha256'] for k, v in inventory(payload).items() if v['kind'] == 'file' and k != 'Uninstall AsCited.exe'}
        assert installed_files == {k: v['sha256'] for k, v in inventory(extracted).items() if v['kind'] == 'file'}
        extra.append(wrapper)
    provenance = out / 'provenance'
    provenance.mkdir()
    subprocess.run(['python', 'scripts/release-provenance.py', str(payload), str(provenance)], check=True)
    fresh = out / 'source'
    subprocess.run(['git', 'clone', '--no-hardlinks', '--quiet', '.', str(fresh)], check=True)
    subprocess.run(['git', 'checkout', '--quiet', '--detach', source], cwd=fresh, check=True)
    env = {name: value for name, value in os.environ.items() if name in ['PATH', 'HOME', 'TMPDIR', 'LANG']}
    env['OPENGEO_AUDIT_OUTPUT'] = str(out / 'audit')
    dispositions = next((row for row in review_release()['assets'] if row['name'] == 'dispositions-' + run + '-' + target + '.json'), None)
    if dispositions:
        env['OPENGEO_DISPOSITIONS_FILE'] = str(download_asset(dispositions['name'], out))
    command = ['node', 'scripts/release-audit.mjs']
    for directory in [payload, app, provenance / 'signatures', *extra]:
        command += ['--artifact', str(directory)]
    with (out / 'audit.stdout').open('wb') as stdout, (out / 'audit.stderr').open('wb') as stderr:
        result = subprocess.run(command, cwd=fresh, env=env, stdout=stdout, stderr=stderr)
    assert result.returncode in [0, 1]
    audit_record = json.loads((out / 'audit/release-receipt.json').read_text())
    assert audit_record['commit'] == source and audit_record['clean']
    from release_confidentiality import write_review_pack
    pack = out / ('matching-input-' + run + '-' + target + '.zip')
    roots = {'working-tree': fresh, **{'artifact:' + d.name: d for d in [payload, app, provenance / 'signatures', *extra]}}
    if (fresh / '.git/lfs/objects').is_dir():
        roots['artifact:objects'] = fresh / '.git/lfs/objects'
    write_review_pack(pack, audit_record['matchingFiles'], roots)
    pack_hash = digest(pack)
    existing = next((item for item in review_release()['assets'] if item['name'] == pack.name), None)
    if existing:
        assert existing['digest'] == 'sha256:' + pack_hash and existing['size'] == pack.stat().st_size
    else:
        upload(pack)
    vendor_record = json.loads((provenance / 'vendor-provenance.json').read_text())
    report = {'source': source, 'candidateRun': run, 'auditRun': os.environ['GITHUB_RUN_ID'], 'target': target,
              'bundleSha256': digest(bundle), 'installer': record['installer'], 'nativeChecks': record,
              'asarFiles': app_files, 'payloadTransport': transport, 'provenance': vendor_record,
              'manualReviewMetadata': manual_review_metadata(payload, app, asar, record['payload'], app_files, vendor_record, audit_record['findings']),
              'matchingPack': {'name': pack.name, 'sha256': pack_hash, 'bytes': pack.stat().st_size},
              'audit': audit_record, 'auditExit': result.returncode, 'publicationApproved': False}
    file = out / ('review-' + run + '-' + target + '-' + os.environ['GITHUB_RUN_ID'] + '.json')
    file.write_text(json.dumps(report, indent=2))
    upload(file)
    print(json.dumps({'target': target, 'auditExit': result.returncode, 'unresolved': len(audit_record['findings']), 'privateReviewSha256': digest(file)}))
    return result.returncode


def publish():
    out = Path(tempfile.mkdtemp(prefix='opengeo-release-publication-'))
    approval_path = download_asset('publication-' + run + '.json', out)
    approval = json.loads(approval_path.read_text())
    assert approval['sourceCommit'] == source and approval['candidateRun'] == run and approval['approvedForUnsignedBeta'] is True
    assert set(approval['targets']) == set(TARGETS)
    for name in ['applicationRun', 'remoteRun']:
        require_successful_run(approval[name], name)
    version = json.loads(git('show', source + ':package.json'))['version']
    assert re.fullmatch(r'\d+\.\d+\.\d+-beta\.\d+', version)
    tag = 'v' + version
    public = release_for_tag(tag)
    assert public['draft'] and public['prerelease'] and public['target_commitish'] == source and not public['assets']
    published = []
    update_installers = {}
    checked_audits = set()
    for target in TARGETS:
        approved = approval['targets'][target]
        report_path = download_asset(approved['reviewFile'], out)
        assert digest(report_path) == approved['reviewSha256']
        report = json.loads(report_path.read_text())
        assert report['source'] == source and report['candidateRun'] == run and report['target'] == target
        if report['auditRun'] not in checked_audits:
            require_successful_run(report['auditRun'], 'audit')
            checked_audits.add(report['auditRun'])
        assert report['auditExit'] == 0 and not report['audit']['findings']
        assert report['audit']['clean'] and report['audit']['commit'] == source
        from release_confidentiality import verify_local_receipt
        name = 'local-matching-' + run + '-' + target + '-' + str(report['auditRun']) + '.json'
        receipt_asset = next(row for row in review_release()['assets'] if row['name'] == name)
        approval_asset = next(row for row in review_release()['assets'] if row['name'] == approval_path.name)
        assert approval_asset['uploader']['type'] == 'User' and receipt_asset['uploader']['id'] == approval_asset['uploader']['id']
        verify_local_receipt(json.loads(download_asset(name, out).read_text()), report, digest(report_path))
        assert report['payloadTransport']['allArchiveHeaderModesVerified'] and report['payloadTransport']['allNativeFilesAndDirectoriesExact']
        assert approved['provenanceAndPackagingReviewed'] is True
        bundle = download_asset('candidate-' + run + '-' + target + '.tar.gz', out)
        assert digest(bundle) == report['bundleSha256']
        info = report['installer']
        with tarfile.open(bundle) as package:
            member = package.getmember(info['name'])
            assert member.isfile() and member.size == info['bytes'] and Path(member.name).name == member.name
            installer = out / member.name
            with package.extractfile(member) as source_file, installer.open('xb') as destination:
                shutil.copyfileobj(source_file, destination)
        assert digest(installer) == info['sha256']
        with installer.open('rb') as stream:
            update_installers[target] = {**info, 'sha512': base64.b64encode(hashlib.file_digest(stream, 'sha512').digest()).decode('ascii')}
        subprocess.run(['gh', 'release', 'upload', tag, str(installer), '--repo', 'surfacedby/AsCited'], check=True, timeout=900)
        published.append(info)
        if version == '0.1.0-beta.15' and target.startswith('macos-'):
            alias = installer.with_name(info['name'].replace('AsCited-', 'OpenGEO-', 1))
            assert alias != installer and not alias.exists()
            os.link(installer, alias)
            subprocess.run(['gh', 'release', 'upload', tag, str(alias), '--repo', 'surfacedby/AsCited'], check=True, timeout=900)
            published.append({**info, 'name': alias.name})
            alias.unlink()
        bundle.unlink()
        installer.unlink()
    # JSON is a YAML subset. Feeds contain only exact reviewed installer names and hashes.
    for name, body in update_feeds(version, update_installers).items():
        feed = out / name
        feed.write_text(json.dumps(body, indent=2))
        subprocess.run(['gh', 'release', 'upload', tag, str(feed), '--repo', 'surfacedby/AsCited'], check=True)
        published.append({'name': name, 'bytes': feed.stat().st_size, 'sha256': digest(feed)})
    archive = out / ('AsCited-' + version + '-source.zip')
    subprocess.run(['git', 'archive', '--format=zip', '--prefix=AsCited-' + version + '/', '--output=' + str(archive), source], check=True)
    published.append({'name': archive.name, 'bytes': archive.stat().st_size, 'sha256': digest(archive)})
    manifest = {'schemaVersion': 1, 'version': version, 'sourceCommit': source, 'artifacts': published,
                'publicationToolCommit': git('rev-parse', 'HEAD'),
                'buildOrigin': 'GitHub hosted native runners', 'candidateRun': run,
                'cryptographicBuildAttestation': False, 'windowsAuthenticodeSigned': False,
                'macAdHocSealVerified': True, 'macDeveloperIdSigned': False, 'macNotarized': False,
                'macUpgradeRequiresKeychainApproval': True,
                'cleanMachineCertification': False, 'manualUpdates': False,
                'updateDelivery': {'windows': 'download-and-confirm-restart', 'mac': 'download-and-open-disk-image', 'macReplacementRequiresUser': True},
                'verification': {'applicationRun': approval['applicationRun'], 'remoteRun': approval['remoteRun'],
                                 'freshInstallAndUpgrade': TARGETS, 'docker': ['linux-amd64', 'linux-arm64'],
                                 'unresolvedConfidentialityFindings': 0},
                'scope': 'Beta local workflow and optional authenticated private-network access; no paid provider or managed production acceptance implied'}
    manifest_file = out / 'release-manifest.json'
    manifest_file.write_text(json.dumps(manifest, indent=2))
    sums = out / 'SHA256SUMS.txt'
    sums.write_text(''.join(row['sha256'] + '  ' + row['name'] + '\n' for row in published) + digest(manifest_file) + '  release-manifest.json\n')
    subprocess.run(['gh', 'release', 'upload', tag, str(archive), str(manifest_file), str(sums), '--repo', 'surfacedby/AsCited'], check=True)
    release = api('repos/surfacedby/AsCited/releases/' + str(public['id']))
    expected = {row['name']: (row['bytes'], row['sha256']) for row in published}
    for file in [manifest_file, sums]:
        expected[file.name] = (file.stat().st_size, digest(file))
    assert set(row['name'] for row in release['assets']) == set(expected)
    assert all((row['size'], row['digest']) == (expected[row['name']][0], 'sha256:' + expected[row['name']][1]) for row in release['assets'])
    subprocess.run(['gh', 'release', 'edit', tag, '--draft=false', '--prerelease', '--repo', 'surfacedby/AsCited'], check=True)
    release = api('repos/surfacedby/AsCited/releases/' + str(public['id']))
    assert release['tag_name'] == tag and not release['draft'] and release['target_commitish'] == source
    downloaded = []
    for asset in release['assets']:
        # urllib receives no GitHub credentials. This is a complete anonymous download.
        destination = out / ('download-' + asset['name'])
        with urllib.request.urlopen(asset['browser_download_url'], timeout=60) as response, destination.open('xb') as stream:
            shutil.copyfileobj(response, stream, length=1024 * 1024)
        assert destination.stat().st_size == expected[asset['name']][0] and digest(destination) == expected[asset['name']][1]
        downloaded.append({'name': asset['name'], 'bytes': destination.stat().st_size, 'sha256': digest(destination)})
        destination.unlink()
    receipt = out / ('public-download-verification-' + run + '.json')
    receipt.write_text(json.dumps({'source': source, 'publicationToolCommit': git('rev-parse', 'HEAD'), 'tag': tag, 'publicationRun': os.environ['GITHUB_RUN_ID'], 'anonymousFullDownloads': downloaded}, indent=2))
    upload(receipt)
    print(json.dumps({'tag': tag, 'assets': len(downloaded), 'anonymousFullDownloadVerification': True}))


if __name__ == '__main__':
    scope()
    if phase == 'audit':
        sys.exit(audit())
    elif phase == 'publish':
        publish()
    else:
        assert phase == 'scope'

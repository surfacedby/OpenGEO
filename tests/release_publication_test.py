"""Exercise draft discovery and actual Git boundaries before spending release runners."""
from pathlib import Path
import importlib.util
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

class ApplicationFiles(unittest.TestCase):
    def test_packaged_resources_must_be_present_unchanged_and_listed(self):
        paths = {'LICENSE', 'THIRD_PARTY_NOTICES.md', 'assets/Inter-OFL.txt',
                 'assets/identity.json', 'assets/app-icon.ico', 'assets/app-icon.png'}
        paths.update(path.as_posix() for path in Path('desktop').glob('*.cjs'))
        files = {path: dict(kind='file', sha256=review.digest(path)) for path in paths}
        review.verify_application_files(files)
        for path in paths:
            with self.subTest(path=path):
                incomplete = files.copy()
                del incomplete[path]
                with self.assertRaisesRegex(AssertionError, 'Missing packaged file'):
                    review.verify_application_files(incomplete)
                with self.assertRaisesRegex(AssertionError, 'Packaged application source differs'):
                    review.verify_application_files({**files, path: dict(kind='file', sha256='0' * 64)})
        with self.assertRaisesRegex(AssertionError, 'Unlisted artwork'):
            review.verify_application_files({**files, 'assets/workspace-preview.webp':
                                              dict(kind='file', sha256=review.digest('assets/workspace-preview.webp'))})
        with self.assertRaisesRegex(AssertionError, 'Unexpected application entry'):
            review.verify_application_files({**files, 'assets/app-icon.ico': dict(kind='symlink')})

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
spec = importlib.util.spec_from_file_location('release_review', Path(__file__).resolve().parent.parent / 'scripts/release-review.py')
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)
from release_confidentiality import scan, verify_local_receipt, write_review_pack
from zipfile import ZipFile


class LocalMatching(unittest.TestCase):
    def test_exact_files_are_required_and_receipt_binds_the_hosted_report(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            value = 'synthetic:/review'
            private = root / 'private.json'
            private.write_text(json.dumps([value]))
            for i, content in enumerate([b'public fixture', value.encode('utf-16-be'),
                                         b'synthetic%3A%2Freview', value.encode().hex().encode()]):
                file = root / 'sample'
                file.write_bytes(content)
                sha = hashlib.sha256(content).hexdigest()
                rows = [dict(scope=s, path='sample', sha256=sha, bytes=len(content)) for s in ('working-tree', 'artifact:payload')]
                pack = root / f'pack-{i}.zip'
                write_review_pack(pack, rows, {r['scope']: root for r in rows})
                with ZipFile(pack) as archive:
                    self.assertEqual(archive.namelist(), [sha])
                repeated = root / f'repeated-{i}.zip'
                write_review_pack(repeated, list(reversed(rows)), {r['scope']: root for r in rows})
                self.assertEqual(review.digest(pack), review.digest(repeated))
                report = dict(source='source', candidateRun='1', auditRun='2', target='windows-x64',
                              audit={'matchingFiles': rows}, matchingPack={'bytes': pack.stat().st_size, 'sha256': review.digest(pack)})
                report_file = root / 'review.json'
                report_file.write_text(json.dumps(report))
                if i:
                    with self.assertRaisesRegex(ValueError, 'Private value detected'):
                        scan(report_file, pack, private)
                    decisions = [{**r, 'publicText': value, 'reason': 'Exact synthetic marker deliberately included in the test.'} for r in rows]
                    with self.assertRaisesRegex(ValueError, 'Private value detected'):
                        scan(report_file, pack, private, decisions[:1])
                    self.assertEqual(scan(report_file, pack, private, decisions)['unresolved'], 0)
                    if i == 1:
                        private.write_text(json.dumps([value, value[:9]]))
                        with self.assertRaisesRegex(ValueError, 'Private value detected'):
                            scan(report_file, pack, private, decisions)
                        private.write_text(json.dumps([value]))
                else:
                    receipt = scan(report_file, pack, private)
                    self.assertNotIn(value, json.dumps(receipt))
                    verify_local_receipt(receipt, report, review.digest(report_file))
                    with self.assertRaises(ValueError):
                        verify_local_receipt(receipt, {**report, 'target': 'macos-arm64'}, review.digest(report_file))
                    report['audit']['matchingFiles'] = []
                    report_file.write_text(json.dumps(report))
                    with self.assertRaises(ValueError):
                        scan(report_file, pack, private)


class WorkflowCoverage(unittest.TestCase):
    # Matrix names and inactive phases as returned for the previous public beta.
    gates = {
        'prepare': ('release.yml', [
            'candidate (windows-2022, windows-x64, win, x64)',
            'candidate (macos-15, macos-arm64, mac, arm64)',
            'candidate (macos-15-intel, macos-x64, mac, x64)',
            'docker (ubuntu-24.04)', 'docker (ubuntu-24.04-arm)',
        ], ['audit', 'publish', 'inspect']),
        'audit': ('release.yml', ['audit (macos-x64)', 'audit (windows-x64)', 'audit (macos-arm64)'],
                  ['candidate', 'docker', 'publish', 'inspect']),
        'applicationRun': ('verify.yml', [
            'keychain (macos-15-intel)', 'keychain (macos-15)', 'application (ubuntu-24.04)',
            'application (ubuntu-24.04-arm)', 'application (windows-2022)',
            'application (macos-15-intel)', 'application (macos-15)',
        ], []),
        'remoteRun': ('verify-remote-access.yml', ['remote'], []),
    }
    commit = 'a' * 40

    def evidence(self, gate):
        path, ran, skipped = self.gates[gate]
        workflow = dict(id=123, path='.github/workflows/' + path, head_sha=self.commit, head_branch='master',
                        event='workflow_dispatch', run_attempt=1, status='completed', conclusion='success')
        jobs = [dict(name=name, head_sha=self.commit, run_id=123, run_attempt=1, status='completed',
                     conclusion='success' if name in ran else 'skipped') for name in ran + skipped]
        return workflow, jobs

    def verify(self, gate, workflow, jobs, total=None):
        pages = [dict(total_count=len(jobs) if total is None else total, jobs=jobs[start:start+100])
                 for start in range(0, max(1, len(jobs)), 100)]
        route = 'repos/surfacedby/AsCited/actions/runs/123'
        with patch.object(review, 'source', self.commit), patch.object(review, 'api', side_effect=[workflow, *pages]) as api:
            review.require_successful_run('123', gate)
            self.assertEqual([call.args[0] for call in api.call_args_list], [route] + [
                f'{route}/jobs?filter=all&per_page=100&page={n+1}' for n in range(len(pages))])

    def test_complete_runs_pass_and_each_missing_or_skipped_required_job_fails(self):
        for gate, (_, ran, _) in self.gates.items():
            workflow, jobs = self.evidence(gate)
            self.verify(gate, workflow, jobs)
            for index, name in enumerate(ran):
                with self.subTest(gate=gate, missing=name), self.assertRaises(AssertionError):
                    self.verify(gate, workflow, jobs[:index] + jobs[index+1:])
                with self.subTest(gate=gate, skipped=name), self.assertRaises(AssertionError):
                    self.verify(gate, workflow, jobs[:index] + [{**jobs[index], 'conclusion': 'skipped'}] + jobs[index+1:])

    def test_wrong_branch_event_source_or_job_identity_never_qualifies(self):
        workflow, jobs = self.evidence('prepare')
        for values in [dict(head_branch='develop'), dict(head_sha='b' * 40), dict(id=124), dict(event='push'),
                       dict(path='.github/workflows/verify.yml'), dict(status='in_progress'), dict(conclusion='failure'),
                       dict(run_attempt=2)]:
            with self.subTest(workflow=values), self.assertRaises(AssertionError):
                self.verify('prepare', {**workflow, **values}, jobs)
        for values in [dict(run_id=124), dict(head_sha='b' * 40), dict(status='in_progress'), dict(run_attempt=2)]:
            with self.subTest(job=values), self.assertRaises(AssertionError):
                self.verify('prepare', workflow, [{**jobs[0], **values}, *jobs[1:]])
        for extra in [jobs[0], {**jobs[0], 'name': 'unexpected'}, {**jobs[0], 'name': 'missing', 'conclusion': 'cancelled'}]:
            with self.subTest(extra=extra), self.assertRaises(AssertionError):
                self.verify('prepare', workflow, [*jobs, extra])
        with self.assertRaises(AssertionError):
            self.verify('prepare', workflow, jobs, total=len(jobs)-1)
        with self.assertRaises(AssertionError):
            self.verify('audit', workflow, jobs)

    def test_partial_retry_retains_earlier_success_but_never_masks_a_later_failure(self):
        workflow, jobs = self.evidence('applicationRun')
        workflow['run_attempt'] = 2
        retry = {**jobs[0], 'run_attempt': 2}
        self.verify('applicationRun', workflow, [retry, {**jobs[0], 'conclusion': 'failure'}, *jobs[1:]])
        for result in ['failure', 'skipped', 'cancelled']:
            with self.subTest(result=result), self.assertRaises(AssertionError):
                self.verify('applicationRun', workflow, [{**retry, 'conclusion': result}, *jobs])

    def test_unassigned_keychain_requires_a_complete_later_matrix(self):
        workflow, jobs = self.evidence('applicationRun')
        workflow['run_attempt'] = 2
        cancelled = dict(jobs[1], conclusion='cancelled', runner_name=None, steps=[])
        deferred = dict(cancelled, name='application', conclusion='skipped')
        retry = [dict(job, run_attempt=2) for job in jobs]
        self.verify('applicationRun', workflow, [*retry, jobs[0], cancelled, deferred])
        for bad in [dict(deferred, conclusion='failure'), dict(deferred, steps=[{}]),
                    dict(deferred, runner_name='host'), dict(deferred, run_attempt=2)]:
            with self.subTest(bad=bad), self.assertRaises(AssertionError):
                self.verify('applicationRun', workflow, [cancelled, bad, *retry])
        for wrong in [[], [dict(cancelled, runner_name='host')], [dict(cancelled, conclusion='success')],
                      [cancelled, jobs[2]]]:
            with self.subTest(wrong=wrong), self.assertRaises(AssertionError):
                self.verify('applicationRun', workflow, [*wrong, deferred, *retry])
        for index in range(len(retry)):
            others = retry[:index] + retry[index+1:]
            for missing in [[], [dict(retry[index], conclusion='skipped')], [dict(retry[index], conclusion='failure')]]:
                with self.subTest(job=retry[index]['name'], missing=missing), self.assertRaises(AssertionError):
                    self.verify('applicationRun', workflow, [cancelled, deferred, *others, *missing])

    def test_all_pages_contribute_to_qualification(self):
        workflow, jobs = self.evidence('remoteRun')
        workflow['run_attempt'] = 101
        retries = [{**jobs[0], 'run_attempt': n, 'conclusion': 'failure'} for n in range(1, 101)]
        self.verify('remoteRun', workflow, [*retries, {**jobs[0], 'run_attempt': 101}])


class DraftDiscovery(unittest.TestCase):
    def test_draft_on_later_page_is_read_by_id(self):
        first = [{'tag_name': 'older-' + str(i), 'id': i} for i in range(100)]
        draft = {'tag_name': 'v1-beta', 'id': 101, 'draft': True}
        with patch.object(review, 'api', side_effect=[first, [draft], draft]) as api:
            self.assertEqual(review.release_for_tag('v1-beta'), draft)
            self.assertEqual(api.call_args_list[-1].args, ('repos/surfacedby/AsCited/releases/101',))

    def test_missing_duplicate_and_changed_id_are_refused(self):
        row = {'tag_name': 'v1-beta', 'id': 1}
        for responses in [[[]], [[row, row]], [[row], {**row, 'id': 2}]]:
            with self.subTest(responses=responses), patch.object(review, 'api', side_effect=responses):
                with self.assertRaises(AssertionError):
                    review.release_for_tag('v1-beta')


class SourceBoundary(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.original = Path.cwd()
        os.chdir(self.directory.name)
        self.git('init', '--quiet')
        self.git('config', 'user.name', 'Release test')
        self.git('config', 'user.email', 'release-test@example.invalid')
        Path('package.json').write_text('{}')
        self.commit('original source')
        self.source = self.git('rev-parse', 'HEAD')

    def tearDown(self):
        os.chdir(self.original)
        # Git creates read-only loose objects on Windows; retain its native cleanup.
        if os.name == 'nt':
            for path in Path(self.directory.name).rglob('*'):
                if path.is_file():
                    path.chmod(0o600)
        self.directory.cleanup()

    def git(self, *args):
        return subprocess.check_output(['git', *args], text=True, stderr=subprocess.PIPE).strip()

    def commit(self, message):
        self.git('add', '--all')
        self.git('commit', '--quiet', '-m', message)

    def verify(self, remote=None):
        with patch.object(review, 'api', return_value={'object': {'sha': remote or self.git('rev-parse', 'HEAD')}}):
            return review.publication_tree(self.source)

    def test_exact_source_and_publisher_only_extension_are_accepted(self):
        self.assertEqual(self.verify(), self.source)
        Path('scripts').mkdir()
        Path('scripts/release-review.py').write_text('publisher repair')
        self.commit('publisher only')
        self.assertEqual(self.verify(), self.git('rev-parse', 'HEAD'))

    def test_application_change_dirty_tree_and_remote_drift_are_refused(self):
        Path('untracked.txt').write_text('not qualified')
        with self.assertRaises(AssertionError):
            self.verify()
        Path('untracked.txt').unlink()
        with self.assertRaises(AssertionError):
            self.verify('0' * 40)
        Path('package.json').write_text('{"changed":true}')
        self.commit('application change')
        with self.assertRaises(AssertionError):
            self.verify()


if __name__ == '__main__':
    unittest.main()

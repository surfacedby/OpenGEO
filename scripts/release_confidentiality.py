"""Bind a trusted workstation's private matching result to an exact hosted review."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.parse import quote
from zipfile import ZIP_DEFLATED, ZipFile

from release_files import digest


def required_files(rows):
    files = {}
    paths = set()
    for row in rows:
        key = (row['scope'], row['path'])
        sha, size = row['sha256'], row['bytes']
        if key in paths or not re.fullmatch(r'[0-9a-f]{64}', sha) or type(size) is not int or not 0 <= size <= 100_000_000:
            raise ValueError('Invalid matching inventory')
        paths.add(key)
        if files.setdefault(sha, size) != size:
            raise ValueError('Inconsistent file size')
    if not files:
        raise ValueError('Empty matching inventory')
    return files


def write_review_pack(path, rows, roots):
    """One copy per digest keeps repeated files from inflating review transfers."""
    remaining = required_files(rows)
    with ZipFile(path, 'x', ZIP_DEFLATED, compresslevel=1) as archive:
        for row in rows:
            sha = row['sha256']
            if sha not in remaining:
                continue
            root = roots[row['scope']].resolve(strict=True)
            file = (root / row['path']).resolve(strict=True)
            if not file.is_relative_to(root):
                raise ValueError('Matching inventory escaped its source')
            data = file.read_bytes()
            if len(data) != remaining.pop(sha) or hashlib.sha256(data).hexdigest() != sha:
                raise ValueError('Audited bytes changed before transport')
            archive.writestr(sha, data)


def private_patterns(values):
    if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
        raise ValueError('Invalid private matching input')
    patterns = set()
    for value in values:
        if len(value.encode('utf-16-le')) < 16:
            continue
        raw = value.encode('utf-8')
        for text in (value, raw.hex(), base64.b64encode(raw).decode(), quote(value, safe="~()*!.'-_")):
            for encoding in ('utf-8', 'utf-16-le', 'utf-16-be'):
                patterns.add(text.encode(encoding))
    if not patterns:
        raise ValueError('At least one eligible private value is required')
    return patterns


def receipt_fields(report, report_sha):
    rows = report['audit']['matchingFiles']
    files = required_files(rows)
    return {'method': 'local-exact-bytes-v1', 'reviewSha256': report_sha,
            'source': report['source'], 'target': report['target'], 'candidateRun': report['candidateRun'],
            'auditRun': report['auditRun'], 'files': len(rows), 'uniqueFiles': len(files),
            'uniqueBytes': sum(files.values()), 'unresolved': 0}


def verify_local_receipt(receipt, report, report_sha):
    if type(receipt) is not dict or json.dumps(receipt, sort_keys=True) != json.dumps(receipt_fields(report, report_sha), sort_keys=True):
        raise ValueError('Missing or mismatched trusted local matching receipt')


def scan(report_path, pack, private_path):
    report_data = report_path.read_bytes()
    report = json.loads(report_data)
    info = report['matchingPack']
    if pack.stat().st_size != info['bytes'] or digest(pack) != info['sha256']:
        raise ValueError('Matching pack differs from its hosted review')
    files = required_files(report['audit']['matchingFiles'])
    values = json.loads(private_path.read_bytes())
    patterns = private_patterns(values)
    decoded_patterns = [v for v in values if '\ufffd' in v and len(v.encode('utf-16-le')) >= 16]
    with ZipFile(pack) as archive:
        if len(archive.infolist()) != len(files) or set(archive.namelist()) != set(files):
            raise ValueError('Matching pack coverage differs')
        for member in archive.infolist():
            if member.file_size != files[member.filename]:
                raise ValueError('Matching pack member size differs')
            data = archive.read(member)
            if hashlib.sha256(data).hexdigest() != member.filename:
                raise ValueError('Matching pack member digest differs')
            if any(pattern in data for pattern in patterns) or (
                    decoded_patterns and any(p in data.decode('utf-8', 'replace') for p in decoded_patterns)):
                raise ValueError('Private value detected in reviewed content')
    return receipt_fields(report, hashlib.sha256(report_data).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('report', 'pack', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    private = Path(os.environ['OPENGEO_CONFIDENTIAL_VALUES_FILE']).resolve(strict=True)
    if private.is_relative_to(Path(__file__).resolve().parent.parent) or os.environ.get('GITHUB_ACTIONS'):
        parser.error('Supply private matching inputs outside the repository on a trusted workstation')
    result = scan(args.report, args.pack, private)
    with args.output.open('x', encoding='utf-8') as output:
        json.dump(result, output, indent=2)

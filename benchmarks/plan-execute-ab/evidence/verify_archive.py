#!/usr/bin/env python3
"""Verify retained historical evidence without extracting or executing any member."""
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile


def digest(value):
    return hashlib.sha256(value).hexdigest()


def verify():
    evidence = Path(__file__).resolve().parent
    index = json.loads((evidence / 'historical-evidence.index.json').read_text())
    archive = evidence / index['archive']
    compressed_manifest = (evidence / index['manifest']).read_bytes()
    assert digest(archive.read_bytes()) == index['archiveSha256'], 'Archive digest mismatch'
    assert archive.stat().st_size == index['archiveBytes'], 'Archive size mismatch'
    assert digest(compressed_manifest) == index['manifestCompressedSha256'], 'Manifest file digest mismatch'
    manifest_bytes = gzip.decompress(compressed_manifest)
    assert digest(manifest_bytes) == index['manifestContentSha256'], 'Manifest content digest mismatch'
    manifest = json.loads(manifest_bytes)
    files = manifest['files']
    assert manifest['sourceHEAD'] == index['sourceHEAD'], 'Source revision mismatch'
    assert manifest['fileCount'] == index['originalFileCount'] == len(files), 'File count mismatch'
    assert sum(row['bytes'] for row in files) == manifest['totalSourceBytes'] == index['originalBytes'], 'Source size mismatch'
    expected_names = [row['path'] for row in files]
    assert len(set(expected_names)) == len(expected_names), 'Duplicate manifest paths'
    for name in expected_names:
        path = PurePosixPath(name)
        assert not path.is_absolute() and '..' not in path.parts, 'Unsafe member path'
        assert name.startswith('benchmarks/plan-execute-ab/evidence/'), 'Unexpected member root'
    with tarfile.open(archive, 'r:xz') as retained:
        members = retained.getmembers()
        names = [member.name for member in members]
        assert len(names) == len(set(names)), 'Duplicate archive members'
        assert set(names) == set(expected_names) | {'ARCHIVE-MANIFEST.json'}, 'Archive member set mismatch'
        assert retained.extractfile('ARCHIVE-MANIFEST.json').read() == manifest_bytes, 'Embedded manifest mismatch'
        for row in files:
            member = retained.getmember(row['path'])
            assert member.isfile(), 'Archive contains a non-file member'
            assert member.size == row['bytes'], 'Member size mismatch: ' + row['path']
            assert member.mode == int(row['mode'], 8), 'Member mode mismatch: ' + row['path']
            assert digest(retained.extractfile(member).read()) == row['sha256'], 'Member digest mismatch: ' + row['path']
    print(json.dumps({
        'archiveVerified': True,
        'historicalFilesVerified': len(files),
        'historicalBytesVerified': index['originalBytes'],
        'archiveSha256': index['archiveSha256'],
        'extractedOrExecutedMembers': 0,
        'experimentAccepted': False,
    }, indent=2))


if __name__ == '__main__':
    verify()

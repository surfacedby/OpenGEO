import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filesystemGroups } from '../scripts/scanner-runtime.mjs';

test('filesystem review covers root files and installed packages exactly once across group boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'opengeo scan groups-'));
  try {
    const modules = join(root, 'node_modules');
    mkdirSync(modules);
    assert.deepEqual(filesystemGroups(root), [[root]]);
    const expected = [join(root, '.hidden'), join(root, 'read me'), join(modules, '.package-lock.json')];
    for (const file of expected) writeFileSync(file, 'test');
    for (let i = 0; i < 101; i++) {
      const folder = join(modules, i ? 'library-' + i : '@scope');
      mkdirSync(folder);
      expected.push(folder);
    }
    const groups = filesystemGroups(root);
    assert.ok(groups.length >= 4);
    assert.deepEqual(groups.flat().sort(), expected.sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

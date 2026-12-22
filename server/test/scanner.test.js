import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan, parseGithub } from '../src/scanner.js';

test('parseGithub: https và ssh', () => {
  assert.deepEqual(parseGithub('git@github.com:dinhviettuan1980/xsmbapi.git'), { owner: 'dinhviettuan1980', name: 'xsmbapi' });
  assert.deepEqual(parseGithub('https://github.com/dinhviettuan1980/KinhDich.git'), { owner: 'dinhviettuan1980', name: 'KinhDich' });
  assert.deepEqual(parseGithub('git@github-kinhdichapi:dinhviettuan1980/kinhdichapi.git'), { owner: 'dinhviettuan1980', name: 'kinhdichapi' });
  assert.equal(parseGithub('https://gitlab.com/a/b.git'), null);
});

test('tìm backend Node/Python trong repo của đúng chủ, bỏ frontend và repo người khác', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-scan-'));
  const mk = (rel, files) => {
    for (const [f, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel, f)), { recursive: true });
      fs.writeFileSync(path.join(root, rel, f), c);
    }
  };
  const git = (owner, name) => `[remote "origin"]\n\turl = https://github.com/${owner}/${name}.git\n`;
  mk('mine', { '.git/config': git('dinhviettuan1980', 'mine'), 'api/package.json': '{"dependencies":{"fastify":"4"}}',
    'web/package.json': '{"dependencies":{"react":"18"}}', 'py/requirements.txt': 'fastapi==0.1\nuvicorn\n' });
  mk('other', { '.git/config': git('someone', 'other'), 'package.json': '{"dependencies":{"express":"4"}}' });
  const found = scan({ roots: [root], owner: 'dinhviettuan1980' });
  assert.deepEqual(found.map((s) => `${s.id}:${s.language}:${s.framework}`).sort(), ['mine-api:node:fastify', 'mine-py:python:fastapi']);
});

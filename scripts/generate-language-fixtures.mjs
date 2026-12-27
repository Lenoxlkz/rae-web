#!/usr/bin/env node
/** Genera clientes de ejemplo saneados para compilar/ejecutar en CI. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Project } from '../docs/js/core/model.js';
import { GENERATORS } from '../docs/js/core/codegen.js';
import { assertNoSecrets } from '../docs/js/core/sanitize.js';

const outDir = process.argv[2] || '/tmp/rae-language-fixtures';
const SECRET = 'SECRET_FIXTURE_VALUE_123456';
const EMAIL = 'persona.fixture@example.com';
const base = 'http://127.0.0.1:8765';

const project = new Project({
  name: 'Fixture local',
  calls: [
    {
      method: 'GET', url: `${base}/api/series/popular?page=1&token=${SECRET}`,
      status: 200, mimeType: 'application/json',
      headers: { Authorization: `Bearer ${SECRET}`, 'X-Api-Key': SECRET },
      cookies: { sid: SECRET }, query: { page: '1', token: SECRET },
      responseBody: JSON.stringify({
        data: [{ id: 1, title: 'Fixture', score: 4.5, active: true,
          status: 'ongoing', author: { name: 'Ana', email: EMAIL } }],
        page: 1, total_pages: 1, next: null,
      }),
    },
    {
      method: 'GET', url: `${base}/api/series/popular?page=2`,
      status: 200, mimeType: 'application/json', query: { page: '2' },
      responseBody: JSON.stringify({
        data: [{ id: 2, title: 'Otra', score: 5, status: 'completed' }],
        page: 2, total_pages: 1,
      }),
    },
    {
      method: 'GET', url: `${base}/api/search/suggest?q=fixture`,
      status: 200, mimeType: 'application/json', query: { q: 'fixture' },
      responseBody: JSON.stringify({ suggestions: [{ id: 1, title: 'Fixture' }] }),
    },
    {
      method: 'POST', url: `${base}/api/login`, status: 401,
      mimeType: 'application/json', requestBodyType: 'json',
      requestBody: JSON.stringify({ email: EMAIL, password: SECRET }),
      responseBody: JSON.stringify({ error: 'bad credentials', code: 'AUTH' }),
    },
  ],
});

rmSync(outDir, { recursive: true, force: true });
for (const [id, generator] of Object.entries(GENERATORS)) {
  const dir = join(outDir, id);
  mkdirSync(dir, { recursive: true });
  for (const file of generator.gen(project)) {
    assertNoSecrets(file.content, [SECRET, EMAIL]);
    writeFileSync(join(dir, file.name), file.content);
  }
}
console.log(`Clientes fixture generados en ${outDir}`);

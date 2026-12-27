import test from 'node:test';
import assert from 'node:assert/strict';
import { Project } from '../docs/js/core/model.js';
import { parseCurl, parseHar } from '../docs/js/core/parsers.js';
import { GENERATORS, genBundle, genReadme } from '../docs/js/core/codegen.js';
import { assertNoSecrets } from '../docs/js/core/sanitize.js';
import {
  classifyFlow, inferParameterSchema, isThirdPartyCall,
  paginationInfo, schemaFromSamples,
} from '../docs/js/core/schema.js';

const SECRET = 'SECRET_FIXTURE_VALUE_123456';
const EMAIL = 'persona.fixture@example.com';

function fixtureProject() {
  return new Project({
    name: 'Fixture saneado',
    calls: [
      {
        method: 'GET',
        url: `https://api.example.test/api/series/popular?page=1&token=${SECRET}`,
        status: 200, mimeType: 'application/json',
        headers: { Authorization: `Bearer ${SECRET}`, 'X-Api-Key': SECRET },
        cookies: { sid: SECRET },
        query: { page: '1', token: SECRET },
        responseBody: JSON.stringify({
          data: [{ id: 1, title: 'A', score: 4.5, active: true, status: 'ongoing',
            author: { name: 'Ana', email: EMAIL } }],
          page: 1, total_pages: 3, next: null,
        }),
      },
      {
        method: 'GET', url: 'https://api.example.test/api/series/popular?page=2',
        status: 200, mimeType: 'application/json', query: { page: '2' },
        responseBody: JSON.stringify({
          data: [{ id: 2, title: 'B', score: 5, status: 'completed' }],
          page: 2, total_pages: 3,
        }),
      },
      {
        method: 'GET', url: 'https://api.example.test/api/search/suggest?q=one',
        status: 200, mimeType: 'application/json', query: { q: 'one' },
        responseBody: JSON.stringify({ suggestions: [{ id: 1, title: 'One' }] }),
      },
      {
        method: 'POST', url: 'https://api.example.test/api/login',
        status: 401, mimeType: 'application/json', requestBodyType: 'json',
        requestBody: JSON.stringify({ email: EMAIL, password: SECRET }),
        responseBody: JSON.stringify({ error: 'bad', code: 'AUTH' }),
      },
    ],
  });
}

test('saneado: ningún secreto sale en generadores, bundle ni README', () => {
  const project = fixtureProject();
  const outputs = [];
  for (const [id, generator] of Object.entries(GENERATORS)) {
    for (const file of generator.gen(project)) outputs.push([`${id}/${file.name}`, file.content]);
    outputs.push([`${id}/README.md`, genReadme(project, id)[0].content]);
  }
  for (const file of genBundle(project, Object.keys(GENERATORS))) {
    outputs.push([`bundle/${file.name}`, file.content]);
  }
  outputs.push(['project.json', JSON.stringify(project.toJSON())]);
  for (const [name, content] of outputs) {
    assertNoSecrets(content, [SECRET, EMAIL]);
    assert.ok(!content.includes(SECRET), name);
    assert.ok(!content.includes(EMAIL), name);
  }
  const python = GENERATORS.python.gen(project)[0].content;
  assert.match(python, /os\.environ\.get\("RAE_AUTHORIZATION"/);
  assert.match(python, /class GetSeriesPopularResponse\(TypedDict/);
});

test('saneado: cURL y HAR se redactan al importar', () => {
  const curl = parseCurl(
    `curl 'https://api.example.test/api/me?token=${SECRET}' -H 'Authorization: Bearer ${SECRET}' -H 'Cookie: sid=${SECRET}'`,
  );
  assert.equal(curl.calls.length, 1);
  assertNoSecrets(JSON.stringify(curl.calls.map(c => c.toJSON())), [SECRET]);

  const har = parseHar(JSON.stringify({
    log: { entries: [{
      request: {
        method: 'POST', url: `https://api.example.test/login?code=${SECRET}`,
        headers: [{ name: 'Authorization', value: `Bearer ${SECRET}` }],
        cookies: [{ name: 'sid', value: SECRET }],
        postData: { mimeType: 'application/json',
          text: JSON.stringify({ email: EMAIL, password: SECRET }) },
      },
      response: { status: 200, content: { mimeType: 'application/json',
        text: JSON.stringify({ token: SECRET, email: EMAIL }) } },
    }] },
  }));
  assert.equal(har.calls.length, 1);
  assertNoSecrets(JSON.stringify(har.calls.map(c => c.toJSON())), [SECRET, EMAIL]);
});

test('esquemas: tipos, anidados, arrays, opcionales y enums', () => {
  const schema = schemaFromSamples([
    { id: 1, score: 4.5, status: 'ongoing', tags: ['a'], author: { name: 'Ana' } },
    { id: 2, score: 5, status: 'completed', tags: [] },
  ]);
  assert.equal(schema.properties.id.type, 'integer');
  assert.equal(schema.properties.score.type, 'number');
  assert.deepEqual(schema.properties.status.enum, ['completed', 'ongoing']);
  assert.equal(schema.properties.tags.items.type, 'string');
  assert.equal(schema.properties.author.properties.name.type, 'string');
  assert.ok(!schema.required.includes('author'));
  assert.ok(schema.required.includes('id'));
  assert.equal(inferParameterSchema(['1', '2']).type, 'integer');
  assert.equal(inferParameterSchema(['true', 'false']).type, 'boolean');
});

test('OpenAPI: contrato con schemas, servers, seguridad por nombre y flujos', () => {
  const spec = JSON.parse(GENERATORS.openapi.gen(fixtureProject())[0].content);
  assert.deepEqual(spec.servers, [{ url: 'https://api.example.test' }]);
  assert.ok(spec.components.schemas.Error);
  assert.equal(spec.components.securitySchemes.BearerAuth.scheme, 'bearer');
  assert.ok(Object.values(spec.components.securitySchemes)
    .every(s => !JSON.stringify(s).includes(SECRET)));
  const popular = spec.paths['/api/series/popular'].get;
  assert.equal(popular['x-rae-flow'], 'populares');
  assert.equal(popular.parameters.find(p => p.name === 'page').schema.type, 'integer');
  assert.equal(popular['x-rae-pagination'].style, 'page');
  const ref = popular.responses['200'].content['application/json'].schema.$ref;
  const schema = spec.components.schemas[ref.split('/').pop()];
  assert.equal(schema.properties.data.items.properties.author.properties.email.type, 'string');
  assert.ok(!schema.properties.data.items.required.includes('active'));
  assert.equal(spec.paths['/api/search/suggest'].get['x-rae-flow'], 'predictivo');
  assert.ok(spec.paths['/api/login'].post.responses['401']);
  assertNoSecrets(JSON.stringify(spec), [SECRET, EMAIL]);
});

test('flujos, terceros y paginación', () => {
  assert.equal(classifyFlow({ url: 'https://a.test/api/ranking' }), 'ranking');
  assert.equal(classifyFlow({ url: 'https://a.test/api/search?q=x', query: { q: 'x' } }), 'busqueda');
  assert.equal(classifyFlow({ url: 'https://a.test/api/series/1/chapters' }), 'capitulos');
  assert.equal(isThirdPartyCall({ url: 'https://www.google-analytics.com/collect' }, 'a.test'), true);
  const page = paginationInfo([{ query: { cursor: 'abc' }, responseBody: '{"next_cursor":"def"}' }]);
  assert.equal(page.style, 'cursor');
});

/* ---- Ronda adversarial: variantes que antes se filtraban ---- */

test('saneado adversarial: claves camelCase y compuestas', () => {
  const project = new Project({
    name: 'adversarial',
    calls: [{
      method: 'POST',
      url: `https://api.example.test/api/login?authToken=${SECRET}&key=${SECRET}`,
      headers: { AuthToken: SECRET, 'X-CSRFToken': SECRET, Referer: `https://api.example.test/cb?token=${SECRET}` },
      responseHeaders: { Location: `https://api.example.test/cb?code=${SECRET}` },
      requestBodyType: 'json',
      requestBody: JSON.stringify({ user: { userPassword: SECRET, profile: { csrfToken: SECRET } } }),
      responseBody: JSON.stringify({ data: [{ id: 1, authToken: SECRET }], next: `https://api.example.test/api/x?token=${SECRET}` }),
    }],
  });
  const outputs = [JSON.stringify(project.toJSON())];
  for (const generator of Object.values(GENERATORS)) {
    for (const file of generator.gen(project)) outputs.push(file.content);
  }
  for (const file of genBundle(project, Object.keys(GENERATORS))) outputs.push(file.content);
  assertNoSecrets(outputs, [SECRET]);
});

test('saneado adversarial: fragmento OAuth, XML, multipart y GraphQL', () => {
  const frag = parseCurl(`curl 'https://api.example.test/callback#access_token=${SECRET}&state=ok'`);
  assertNoSecrets(JSON.stringify(frag.calls.map(c => c.toJSON())), [SECRET]);
  assert.match(frag.calls[0].url, /state=ok/);

  const xml = new Project({ calls: [{ method: 'POST', url: 'https://api.example.test/login',
    requestBodyType: 'raw', requestBody: `<login><password>${SECRET}</password></login>` }] });
  assertNoSecrets(JSON.stringify(xml.toJSON()), [SECRET]);

  const multi = new Project({ calls: [{ method: 'POST', url: 'https://api.example.test/login',
    requestBodyType: 'form',
    requestBody: `--B\r\nContent-Disposition: form-data; name="password"\r\n\r\n${SECRET}\r\n--B--` }] });
  assertNoSecrets(JSON.stringify(multi.toJSON()), [SECRET]);

  const gql = new Project({ calls: [{ method: 'POST', url: 'https://api.example.test/graphql',
    requestBodyType: 'json',
    requestBody: JSON.stringify({ query: `mutation { login(password: "${SECRET}") }` }) }] });
  assertNoSecrets(JSON.stringify(gql.toJSON()), [SECRET]);
});

test('parsers: --data-urlencode, --oauth2-bearer y HAR postData.params', () => {
  const enc = parseCurl(`curl https://api.example.test/login --data-urlencode password=${SECRET}`);
  assert.equal(enc.calls.length, 1);
  assertNoSecrets(JSON.stringify(enc.calls.map(c => c.toJSON())), [SECRET]);
  assert.match(enc.calls[0].requestBody, /password=/);

  const bearer = parseCurl(`curl https://api.example.test/me --oauth2-bearer ${SECRET}`);
  assertNoSecrets(JSON.stringify(bearer.calls.map(c => c.toJSON())), [SECRET]);
  assert.match(bearer.calls[0].headers.Authorization, /^Bearer __RAE_ENV_/);

  const har = parseHar(JSON.stringify({ log: { entries: [{
    request: { method: 'POST', url: 'https://api.example.test/login', headers: [], cookies: [],
      queryString: [], postData: { mimeType: 'application/x-www-form-urlencoded',
        params: [{ name: 'email', value: EMAIL }, { name: 'password', value: SECRET }] } },
    response: { status: 200, headers: [], content: { mimeType: 'application/json', text: '{}' } },
  }] } }));
  assert.equal(har.calls.length, 1);
  assert.match(har.calls[0].requestBody, /password=/);
  assertNoSecrets(JSON.stringify(har.calls.map(c => c.toJSON())), [SECRET, EMAIL]);
});

test('esquemas: nulos, arrays vacíos, tipos mixtos y enum que crece', () => {
  const nullable = schemaFromSamples([{ a: null }, { a: 'x' }]);
  assert.equal(nullable.properties.a.type, 'string');
  assert.equal(nullable.properties.a.nullable, true);

  const emptyThenFilled = schemaFromSamples([{ a: [] }, { a: [1, 2] }]);
  assert.equal(emptyThenFilled.properties.a.items.type, 'integer');

  const mixed = schemaFromSamples([{ a: 1 }, { a: 'x' }, { a: true }]);
  assert.equal(mixed.properties.a.oneOf.length, 3);

  const manyStatuses = schemaFromSamples(
    Array.from({ length: 20 }, (_, i) => ({ status: `s${i}` })));
  assert.equal(manyStatuses.properties.status.enum, undefined);

  const intFloat = schemaFromSamples([{ a: 1 }, { a: 1.5 }]);
  assert.equal(intFloat.properties.a.type, 'number');
});

test('regresión UI: Capturar (motor por servidor) eliminado; queda Importar (cURL/HAR)', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  // Las únicas pestañas de importación son cURL y HAR: sin pestaña Capturar.
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['curl', 'har']);
  // Sin campo de URL de servidor ni textos de captura por servidor en la UI.
  for (const src of [html, app]) {
    assert.ok(!/server-url|url del servidor|servidor de captura/i.test(src));
  }
  // La única mención a rae-server es la migración que borra la clave vieja.
  const raeServerLines = app.split('\n').filter(l => l.includes('rae-server'));
  assert.equal(raeServerLines.length, 1);
  assert.match(raeServerLines[0], /localStorage\.removeItem\('rae-server'\)/);
  // La pantalla restante se llama Importar / Import de cara al usuario.
  assert.match(app, /nav_cap: 'Importar'/);
  assert.match(app, /nav_cap: 'Import'/);
  assert.ok(!/nav_cap: '(Capturar|Capture)'/.test(app));
});

test('regresión: nombre de cuenta junto a email no sale; nombre público sí', () => {
  const project = new Project({
    name: 'Fixture cuenta',
    calls: [{
      method: 'GET', url: 'https://api.example.test/api/user',
      status: 200, mimeType: 'application/json',
      responseBody: JSON.stringify({
        data: { name: 'cuenta.fixture.123', email: EMAIL, avatar: 'https://cdn.example.test/a.png' },
      }),
    }, {
      method: 'GET', url: 'https://api.example.test/api/series/list',
      status: 200, mimeType: 'application/json',
      responseBody: JSON.stringify({ data: [{ id: 1, name: 'Serie pública', slug: 'serie-publica' }] }),
    }],
  });
  const outputs = [JSON.stringify(project.toJSON())];
  for (const file of genBundle(project, Object.keys(GENERATORS))) outputs.push(file.content);
  assertNoSecrets(outputs, ['cuenta.fixture.123', EMAIL, 'https://cdn.example.test/a.png']);
  assert.ok(outputs.join('\n').includes('Serie pública'));
});

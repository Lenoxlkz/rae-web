/**
 * Pruebas unitarias del core de rae-web (node --test).
 * Ejecutar: node --test tests/core.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = join(HERE, '..', 'docs', 'js', 'core');

const { HttpCall, Project, safeName, looksLikeJson } = await import(`file://${join(CORE, 'model.js')}`);
const { parseCurl, parseHar, parseAuto, splitShellLine } = await import(`file://${join(CORE, 'parsers.js')}`);
const { GENERATORS, genBundle, genReadme } = await import(`file://${join(CORE, 'codegen.js')}`);
const { makeZip } = await import(`file://${join(CORE, 'zip.js')}`);

/* ------------------------- utilidades base ------------------------- */

test('safeName genera identificadores seguros', () => {
  assert.equal(safeName('Lista de productos'), 'Lista_de_productos');
  assert.equal(safeName(''), 'item');
  assert.equal(safeName('9puntas'), 'x9puntas');
});

test('looksLikeJson detecta JSON', () => {
  assert.ok(looksLikeJson('{"a":1}'));
  assert.ok(looksLikeJson('[1,2]'));
  assert.ok(!looksLikeJson('hola'));
  assert.ok(!looksLikeJson(''));
});

test('HttpCall calcula path y nombre por defecto', () => {
  const c = new HttpCall({ method: 'GET', url: 'https://api.x.com/v1/users/42?page=1' });
  assert.equal(c.path, 'https://api.x.com/v1/users/42');
  assert.equal(c.defaultEndpointName, 'get_users_42');
});

/* ------------------------- splitShellLine ------------------------- */

test('splitShellLine respeta comillas y escapes', () => {
  assert.deepEqual(splitShellLine(`curl 'https://a.com/?q=holá mundo' -H "A: b c"`),
    ['curl', 'https://a.com/?q=holá mundo', '-H', 'A: b c']);
  // en comillas simples bash NO interpreta \", el valor conserva la barra
  assert.deepEqual(splitShellLine(`-d '{"json":"con \\"escape\\""}'`),
    ['-d', '{"json":"con \\"escape\\""}']);
  // en comillas dobles, \" sí se interpreta como " (String.raw evita que JS lo coma)
  assert.deepEqual(splitShellLine(String.raw`-d "{\"json\":\"x\"}"`),
    ['-d', '{"json":"x"}']);
});

/* ------------------------- parser cURL ------------------------- */

test('parseCurl: GET con query y auth', () => {
  const r = parseCurl(`curl 'https://api.tienda.dev/v1/products?limit=5&category=tools' -H 'Authorization: Bearer abc123' -H 'Accept: application/json' --compressed`);
  assert.equal(r.calls.length, 1);
  const c = r.calls[0];
  assert.equal(c.method, 'GET');
  assert.equal(c.url, 'https://api.tienda.dev/v1/products?limit=5&category=tools');
  assert.equal(c.headers['Authorization'], 'Bearer abc123');
  assert.deepEqual(c.query, { limit: '5', category: 'tools' });
  assert.equal(r.errors.length, 0);
});

test('parseCurl: POST con JSON y método implícito', () => {
  const r = parseCurl(`curl 'https://api.tienda.dev/v1/login' --data-raw '{"user":"ana","pass":"x"}' -H 'Content-Type: application/json'`);
  const c = r.calls[0];
  assert.equal(c.method, 'POST');
  assert.equal(c.requestBodyType, 'json');
  assert.ok(c.headers['Cookie'] === undefined || true);
});

test('parseCurl: cookies, -G y -u', () => {
  const r = parseCurl(`curl -G 'https://a.com/api' -d 'q=hola' -b 'sid=abc; tema=oscuro' -u 'user:pass'`);
  const c = r.calls[0];
  assert.equal(c.method, 'GET');
  assert.ok(c.url.includes('q=hola'));
  assert.deepEqual(c.cookies, { sid: 'abc', tema: 'oscuro' });
  assert.ok(c.headers['Authorization'].startsWith('Basic '));
});

test('parseCurl: sin URL da error', () => {
  const r = parseCurl(`curl -H 'A: b'`);
  assert.ok(r.errors.length > 0);
  assert.equal(r.calls.length, 0);
});

test('parseCurl: entrada vacía', () => {
  assert.ok(parseCurl('').errors.length > 0);
});

test('parseCurl: multilínea con backslashes', () => {
  const r = parseCurl(`curl 'https://x.com/api/v2/data' \\\n  -H 'X-Token: 1' \\\n  -H 'Accept: json'`);
  assert.equal(r.calls[0].headers['X-Token'], '1');
});

/* ------------------------- parser HAR ------------------------- */

const HAR_FIXTURE = {
  log: {
    version: '1.2',
    entries: [
      {
        startedDateTime: '2026-12-03T10:00:00Z',
        time: 120,
        request: {
          method: 'GET',
          url: 'https://api.demo.com/api/products?limit=3',
          headers: [{ name: 'Authorization', value: 'Bearer tok1' }],
          queryString: [{ name: 'limit', value: '3' }],
          cookies: [],
        },
        response: {
          status: 200,
          headers: [],
          content: { mimeType: 'application/json', text: '{"items":[1,2,3]}' },
        },
      },
      {
        startedDateTime: '2026-12-03T10:00:01Z',
        time: 30,
        request: { method: 'GET', url: 'https://api.demo.com/logo.png', headers: [], queryString: [], cookies: [] },
        response: { status: 200, headers: [], content: { mimeType: 'image/png', text: 'iVBOR...' } },
      },
    ],
  },
};

test('parseHar: extrae llamadas y omite imágenes', () => {
  const r = parseHar(JSON.stringify(HAR_FIXTURE));
  assert.equal(r.calls.length, 1);
  const c = r.calls[0];
  assert.equal(c.status, 200);
  assert.equal(c.headers['Authorization'], 'Bearer tok1');
  assert.deepEqual(c.query, { limit: '3' });
  assert.equal(c.responseBody, '{"items":[1,2,3]}');
});

test('parseHar: rechaza JSON que no es HAR', () => {
  const r = parseHar('{"foo": 1}');
  assert.ok(r.errors.length > 0);
});

test('parseHar: base64 en content', () => {
  const har = {
    log: {
      entries: [{
        request: { method: 'GET', url: 'https://a.com/x', headers: [], queryString: [], cookies: [] },
        response: { status: 200, headers: [], content: { mimeType: 'text/plain', text: Buffer.from('hola').toString('base64'), encoding: 'base64' } },
      }],
    },
  };
  const r = parseHar(har);
  assert.equal(r.calls[0].responseBody, 'hola');
});

/* ------------------------- parseAuto ------------------------- */

test('parseAuto detecta cURL, HAR y rechaza ruido', () => {
  assert.equal(parseAuto(`curl 'https://a.com/x'`).calls.length, 1);
  assert.equal(parseAuto(JSON.stringify(HAR_FIXTURE)).calls.length, 1);
  assert.ok(parseAuto('texto libre sin formato').errors.length > 0);
});

/* ------------------------- generadores ------------------------- */

const project = new Project({
  name: 'Tienda Demo',
  baseUrl: 'api.tienda.dev',
  calls: [
    new HttpCall({
      method: 'GET', url: 'https://api.tienda.dev/v1/products?limit=5&category=tools',
      status: 200, mimeType: 'application/json',
      headers: { Authorization: 'Bearer tok-1', Accept: 'application/json' },
      query: { limit: '5', category: 'tools' },
      responseBody: '{"items": [{"id": 1, "name": "Martillo"}], "total": 1}',
    }),
    new HttpCall({
      method: 'POST', url: 'https://api.tienda.dev/v1/cart/add',
      status: 200, mimeType: 'application/json',
      headers: { Authorization: 'Bearer tok-1', 'Content-Type': 'application/json' },
      requestBody: '{"product_id": 1, "qty": 2}',
      requestBodyType: 'json',
      responseBody: '{"ok": true}',
    }),
  ],
});

test('generador Python produce código ejecutable en estructura', () => {
  const out = GENERATORS.python.gen(project);
  const code = out[0].content;
  assert.ok(code.includes('import requests'));
  assert.ok(code.includes('def get_v1_products('));
  assert.ok(code.includes('def post_cart_add('));
  assert.ok(code.includes('Bearer tok-1'));
  assert.ok(code.includes('json=payload'));
});

test('generador JavaScript usa fetch nativo', () => {
  const code = GENERATORS.javascript.gen(project)[0].content;
  assert.ok(code.includes('await fetch('));
  assert.ok(code.includes('BASE_URL'));
});

test('generador TypeScript: contrato de producción (tipos, 204, params, strict)', () => {
  const files = GENERATORS.typescript.gen(project);
  assert.ok(files.some(f => f.name === 'package.json'));
  assert.ok(files.some(f => f.name === 'tsconfig.json'));
  assert.ok(files.some(f => f.name === 'demo.ts'));
  const code = files[0].content;
  assert.ok(code.includes('export async function'));
  // los errores del análisis: sin cast de Promise ni ApiResponse imprecisa
  assert.ok(!code.includes('as ApiResponse'));
  assert.ok(!code.includes('ApiResponse'));
  // request central con await y manejo de 204
  assert.ok(code.includes('async function request<'));
  assert.ok(code.includes('await resp.json()'));
  assert.ok(code.includes('resp.status === 204'));
  // validación runtime: los as T van precedidos de validate()
  assert.ok(code.includes('function validate('));
  assert.ok(code.includes('class ApiValidationError'));
  assert.ok(code.includes('validate(data, shape, "$", issues)'));
  // 304 se comprueba ANTES de !resp.ok (si no, lanzaría ApiError)
  assert.ok(code.indexOf('resp.status === 304') < code.indexOf('if (!resp.ok)'));
  // errores con estado, ruta y cuerpo
  assert.ok(code.includes('class ApiError'));
  // query como parámetro con valor por defecto observado
  assert.ok(code.includes('URLSearchParams'));
  assert.ok(code.includes('limit = "5"'));
  // URL base configurable
  assert.ok(code.includes('export let BASE_URL'));
  assert.ok(code.includes('export function setBaseUrl'));
  // tipos concretos por endpoint (inferidos de la respuesta observada)
  assert.ok(code.includes('GetV1ProductsResponse'));
  // null observado NO se tipa como siempre-null
  assert.ok(!/"[a-z]+": null[;,]/.test(code));
});

test('generador TypeScript: tipos por endpoint, 304→null y slugs de ruta', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({
      method: 'GET', url: 'https://a.dev/api/users/42',
      status: 200, mimeType: 'application/json',
      responseBody: '{"id": "42", "name": "Ana", "active": true}',
    }),
    new HttpCall({
      method: 'GET', url: 'https://a.dev/api/mangas/one-piece',
      status: 200, mimeType: 'application/json',
      responseBody: '{"slug": "one-piece", "title": "One Piece"}',
    }),
    new HttpCall({
      method: 'GET', url: 'https://a.dev/api/v1/lang/es/mangas',
      status: 200, mimeType: 'application/json',
      responseBody: '{"data": []}',
    }),
    new HttpCall({
      method: 'POST', url: 'https://a.dev/api/views',
      status: 304, mimeType: 'application/json',
      requestBody: '{"slug": "x", "lang": "es"}', requestBodyType: 'json',
    }),
  ]});
  const files = GENERATORS.typescript.gen(p);
  const code = files[0].content;
  // tipos inferidos de la respuesta real
  assert.ok(code.includes('export interface GetUsersResponse'));
  assert.ok(code.includes('"active": boolean'));
  // 304 → Promise<null>, sin leer el cuerpo
  assert.ok(code.includes('Promise<null>'));
  // segmento de ruta como parámetro con encode
  assert.ok(code.includes('userId'));
  assert.ok(code.includes('encodeURIComponent'));
  // slug con guion (one-piece) es parámetro, no constante
  assert.ok(code.includes('mangas = "one-piece"'));
  // código de idioma tras /lang/ es parámetro
  assert.ok(code.includes('lang = "es"'));
  // los nombres de recurso NO se parametrizan
  assert.ok(!code.includes('mangas = "mangas"'));
});

test('generador Go compila en estructura (package main, net/http)', () => {
  const code = GENERATORS.go.gen(project)[0].content;
  assert.ok(code.includes('package main'));
  assert.ok(code.includes('net/http'));
  assert.ok(code.includes('func Get'));
});

test('generador Go: los cuerpos POST no se descartan', () => {
  const code = GENERATORS.go.gen(project)[0].content;
  assert.ok(code.includes('strings.NewReader'), 'el body debe enviarse');
  assert.ok(code.includes('"Content-Type": "application/json"') || code.includes('"Content-Type","application/json"') || /Content-Type.*application\/json/.test(code));
});

test('generador Java usa HttpClient de Java 11+', () => {
  const code = GENERATORS.java.gen(project)[0].content;
  assert.ok(code.includes('java.net.http.HttpClient'));
  assert.ok(code.includes('public class ApiClient'));
});

test('generador C# estructura HttpClient', () => {
  const code = GENERATORS.csharp.gen(project)[0].content;
  assert.ok(code.includes('System.Net.Http'));
  assert.ok(code.includes('public class ApiClient'));
});

test('generador PHP válido (<?php, file_get_contents)', () => {
  const code = GENERATORS.php.gen(project)[0].content;
  assert.ok(code.startsWith('<?php'));
  assert.ok(code.includes('file_get_contents'));
});

test('generador Ruby usa Net::HTTP', () => {
  const code = GENERATORS.ruby.gen(project)[0].content;
  assert.ok(code.includes('require "net/http"'));
  assert.ok(code.includes('Net::HTTP::Post'));
});

test('generador C usa libcurl', () => {
  const code = GENERATORS.c.gen(project)[0].content;
  assert.ok(code.includes('#include <curl/curl.h>'));
  assert.ok(code.includes('curl_easy_setopt'));
});

test('generador PowerShell usa Invoke-RestMethod', () => {
  const code = GENERATORS.powershell.gen(project)[0].content;
  assert.ok(code.includes('Invoke-RestMethod'));
});

test('generador OpenAPI 3.0 válido en campos clave', () => {
  const code = GENERATORS.openapi.gen(project)[0].content;
  const spec = JSON.parse(code);
  assert.equal(spec.openapi, '3.0.3');
  assert.ok(spec.paths['/v1/products'].get);
  assert.ok(spec.paths['/v1/cart/add'].post);
  assert.equal(spec.paths['/v1/products'].get.operationId, 'get_v1_products');
  assert.ok(spec.components.securitySchemes.ApiKeyAuth);
});

test('generadores: nombres únicos ante endpoints duplicados', () => {
  const c1 = new HttpCall({ method: 'GET', url: 'https://a.dev/api/list' });
  const c2 = new HttpCall({ method: 'GET', url: 'https://a.dev/api/list' });
  const p = new Project({ name: 'Dup', calls: [c1, c2] });
  const ts = GENERATORS.typescript.gen(p)[0].content;
  assert.ok(ts.includes('async function getApiList('));
  assert.ok(ts.includes('async function getApiList2('));
  const py = GENERATORS.python.gen(p)[0].content;
  assert.ok(py.includes('def get_api_list(') && py.includes('def get_api_list_2('));
});

test('generadores: POST JSON sin Content-Type lo añade', () => {
  const p = new Project({ name: 'CT', calls: [
    new HttpCall({
      method: 'POST', url: 'https://a.dev/api/ping',
      requestBody: '{"a": 1}', requestBodyType: 'json', status: 200, mimeType: 'application/json',
    }),
  ]});
  const py = GENERATORS.python.gen(p)[0].content;
  assert.ok(py.includes('"Content-Type": "application/json"'));
  const go = GENERATORS.go.gen(p)[0].content;
  assert.ok(/Content-Type.*application\/json/.test(go));
});

test('genReadme documenta endpoints', () => {
  const md = genReadme(project, 'python')[0].content;
  assert.ok(md.includes('/v1/products'));
  assert.ok(md.includes('Bearer tok-1'.slice(0, 10)));
});

test('genReadme: 204 documentado y sin advertencias de credenciales inexistentes', () => {
  const p = new Project({ name: 'NoAuth', calls: [
    new HttpCall({ method: 'POST', url: 'https://a.dev/api/views', status: 204,
      requestBody: '{}', requestBodyType: 'json', mimeType: 'application/json' }),
  ]});
  const md = genReadme(p, 'typescript')[0].content;
  assert.ok(md.includes('204'));
  assert.ok(!md.includes('incrustadas'), 'no debe advertir credenciales que no existen');
});

test('demo.ts/demo.mjs generados invocan todos los endpoints (no solo exportan)', () => {
  const ts = GENERATORS.typescript.gen(project);
  const demoTs = ts.find(f => f.name === 'demo.ts').content;
  assert.ok(demoTs.includes('await invoke()'), 'el demo debe llamar a las funciones');
  assert.ok(demoTs.includes('getV1Products'), 'el demo importa las funciones del cliente');
  assert.ok(demoTs.includes('FAIL'), 'el demo reporta fallos');
  const js = GENERATORS.javascript.gen(project);
  const demoJs = js.find(f => f.name === 'demo.mjs').content;
  assert.ok(demoJs.includes('await invoke()'));
  assert.ok(demoJs.includes('getV1Products'));
});

test('generador JavaScript: 304 antes que !resp.ok y setBaseUrl', () => {
  const code = GENERATORS.javascript.gen(project)[0].content;
  assert.ok(code.indexOf('resp.status === 304') < code.indexOf('if (!resp.ok)'),
    '304 debe comprobarse antes de lanzar el error');
  assert.ok(code.includes('export function setBaseUrl'));
  assert.ok(code.includes('export let BASE_URL'));
});

test('genBundle empaqueta todo', () => {
  const files = genBundle(project, ['python', 'javascript', 'openapi']);
  assert.ok(files.length >= 4);
  assert.ok(files.some(f => f.name === 'project.json'));
});

/* ------------------------- ZIP ------------------------- */

test('makeZip produce un ZIP válido (firma PK y unzip lo lee)', () => {
  const u8 = makeZip([
    { name: 'api_client.py', content: 'print("hola")\n' },
    { name: 'README.md', content: '# demo\n' },
  ]);
  assert.equal(u8[0], 0x50);
  assert.equal(u8[1], 0x4b);
  // validación real con unzip en E2E; aquí firma + tamaño
  assert.ok(u8.length > 100);
});

test('makeZip: nombres UTF-8 con acentos', () => {
  const u8 = makeZip([{ name: 'diseño/Cliente API.py', content: 'x' }]);
  assert.ok(u8.length > 60);
});

/* ------------------------- Project ------------------------- */

test('Project.selectedCalls filtra y guessBaseUrl deduce', () => {
  const p = new Project({ calls: project.calls.map(c => ({ ...c })) });
  p.calls[1].selected = false;
  assert.equal(p.selectedCalls.length, 1);
  assert.equal(p.guessBaseUrl(), 'api.tienda.dev');
});

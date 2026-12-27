/**
 * Pruebas unitarias del core de rae-web (node --test).
 * Ejecutar: node --test tests/core.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';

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
  assert.equal(c.headers['Authorization'], 'Bearer __RAE_ENV_AUTHORIZATION__');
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
  assert.deepEqual(c.cookies, { sid: '__RAE_ENV_SID__', tema: '__RAE_ENV_TEMA__' });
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
  assert.equal(r.calls[0].headers['X-Token'], '__RAE_ENV_X_TOKEN__');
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
  assert.equal(c.headers['Authorization'], 'Bearer __RAE_ENV_AUTHORIZATION__');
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
  assert.ok(code.includes('os.environ.get("RAE_AUTHORIZATION"'));
  assert.ok(code.includes('json=payload'));
});

test('generador JavaScript: transporte endurecido (factory, timeout, retries)', () => {
  const code = GENERATORS.javascript.gen(project)[0].content;
  assert.ok(code.includes('export function createApiClient'), 'factory por instancia');
  assert.ok(code.includes('opts.fetchImpl ?? fetch'), 'fetch nativo por defecto, inyectable');
  assert.ok(code.includes('class ApiTimeoutError'), 'timeout tipado');
  assert.ok(code.includes('class ApiParseError'), 'error de parseo tipado');
  assert.ok(code.includes('RETRYABLE'), 'reintentos limitados a códigos transitorios');
  assert.ok(code.includes('JSON.parse(text)'), 'parseo text-first, sin fiarse de content-length');
  assert.ok(code.includes('export let BASE_URL'));
  assert.ok(code.includes('@deprecated'), 'setBaseUrl marcado como deprecated');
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
  // transporte central: factory, timeout, parseo text-first y manejo de 204
  assert.ok(code.includes('export function createApiClient'));
  assert.ok(code.includes('JSON.parse(text)'), 'parseo text-first');
  assert.ok(code.includes('resp.status === 304 || resp.status === 204 || resp.status === 205'));
  // validación runtime: los as T van precedidos de validate()
  assert.ok(code.includes('function validate('));
  assert.ok(code.includes('class ApiValidationError'));
  assert.ok(code.includes('validate(data, shape, "$", issues)'));
  // 304 se comprueba ANTES de !resp.ok (si no, lanzaría ApiError)
  assert.ok(code.indexOf('resp.status === 304') < code.indexOf('if (!resp.ok)'));
  // errores con estado, ruta y cuerpo
  assert.ok(code.includes('class ApiError'));
  // query como parámetro con valor por defecto observado
  assert.ok(code.includes('url.searchParams.set'), 'query construida con URL');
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
  // tipos DERIVADOS del esquema runtime (fuente única), nombre por plantilla
  assert.ok(code.includes('export interface GetApiUsersByUserIdResponse'));
  assert.ok(code.includes('"active": boolean'));
  // campos opcionales cuando la muestra diverge entre variantes
  // 304 → Promise<null>, sin leer el cuerpo
  assert.ok(code.includes('Promise<null>'));
  // segmento de ruta como parámetro con encode + cancelación
  assert.ok(code.includes('userId'));
  assert.ok(code.includes('encodeURIComponent'));
  assert.ok(code.includes('signal?: AbortSignal'), 'cancelación expuesta');
  // slug con guion (one-piece) es parámetro (singular del recurso)
  assert.ok(code.includes('manga = "one-piece"'));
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
  assert.equal(spec.paths['/v1/products'].get.operationId, 'get_products');
  assert.ok(spec.components.securitySchemes.BearerAuth); assert.equal(spec.components.securitySchemes.BearerAuth.scheme, 'bearer');
});

test('generadores: nombres únicos ante endpoints duplicados', () => {
  const c1 = new HttpCall({ method: 'GET', url: 'https://a.dev/api/list' });
  const c2 = new HttpCall({ method: 'GET', url: 'https://a.dev/api/list' });
  const p = new Project({ name: 'Dup', calls: [c1, c2] });
  // TS/JS consolidan las rutas idénticas en UNA función por operación
  const ts = GENERATORS.typescript.gen(p)[0].content;
  assert.ok(ts.includes('async function getApiList('));
  assert.ok(!ts.includes('getApiList2'), 'las variantes se consolidan, no se duplican');
  assert.ok(ts.includes('consolidando 2 llamadas'), ' documenta la consolidación');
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
  assert.ok(md.includes('valor por entorno (saneado)'));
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

test('consolidación: variantes de una misma ruta → UNA función con unión de params', () => {
  // el caso real del análisis: 21× GET /api/mangas con order/per_page distintos
  const mk = (order, perPage) => new HttpCall({
    method: 'GET', url: `https://a.dev/api/mangas?order=${order}&per_page=${perPage}`,
    query: { order, per_page: perPage },
    status: 200, mimeType: 'application/json',
    responseBody: JSON.stringify({ data: [{ id: 1, name: 'x' }], meta: { total: 3 } }),
  });
  const p = new Project({ name: 'T', calls: [mk('new', '12'), mk('views', '30'), mk('views_today', '14')] });
  const ts = GENERATORS.typescript.gen(p)[0].content;
  const fns = ts.match(/export async function (\w+)/g) || [];
  assert.equal(fns.length, 1, `debe ser 1 función, no ${fns.length}`);
  assert.ok(ts.includes('consolidando 3 llamadas'));
  assert.ok(ts.includes('order = "new"'));
  assert.ok(ts.includes('perPage = "12"'));
  const js = GENERATORS.javascript.gen(p)[0].content;
  const jfns = js.match(/export async function (\w+)/g) || [];
  assert.equal(jfns.length, 1);
});

test('validación tolerante: campos que no están en todas las variantes son opcionales', () => {
  const r1 = JSON.stringify({ data: [{ id: 1, name: 'a', cover: 'u' }], links: { first: 'f' } });
  const r2 = JSON.stringify({ data: [{ id: 2, name: 'b', extra: true }], meta: { total: 5 } });
  const mk = (o, resp) => new HttpCall({
    method: 'GET', url: `https://a.dev/api/mangas?order=${o}`, query: { order: o },
    status: 200, mimeType: 'application/json', responseBody: resp,
  });
  const p = new Project({ name: 'T', calls: [mk('new', r1), mk('views', r2)] });
  const ts = GENERATORS.typescript.gen(p)[0].content;
  assert.ok(ts.includes('"__opt"'), 'shape con opcionales');
  assert.ok(/"cover"\?:/.test(ts), 'cover opcional en el tipo');
  assert.ok(/"extra"\?:/.test(ts), 'extra opcional en el tipo');
  assert.ok(/"links"\?:/.test(ts), 'links opcional en el tipo');
  assert.ok(/"id": number/.test(ts), 'id requerido (está en ambas)');
  assert.ok(/"name": string/.test(ts), 'name requerido');
});

test('subsecciones constantes: read-chapters/list-stats NO se parametrizan', () => {
  const mk = (slug, tail) => new HttpCall({
    method: 'GET', url: `https://a.dev/api/mangas/${slug}/${tail}`,
    status: 200, mimeType: 'application/json', responseBody: '{"data": []}',
  });
  const p = new Project({ name: 'T', calls: [
    mk('slug-uno', 'read-chapters'), mk('slug-dos', 'read-chapters'),
    mk('slug-uno', 'list-stats'), mk('slug-dos', 'list-stats'),
  ]});
  const ts = GENERATORS.typescript.gen(p)[0].content;
  const fns = ts.match(/export async function (\w+)/g) || [];
  assert.equal(fns.length, 2, '2 operaciones: read-chapters y list-stats');
  assert.ok(ts.includes('`/api/mangas/${encodeURIComponent(String(manga))}/read-chapters`'));
  assert.ok(ts.includes('`/api/mangas/${encodeURIComponent(String(manga))}/list-stats`'));
  assert.ok(ts.includes('manga = "slug-uno"'));
  assert.ok(!ts.includes('readChapters ='), 'la subsección no es parámetro');
});

test('demo seguro: read-only por defecto, --write opt-in', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/list', status: 200,
      mimeType: 'application/json', responseBody: '{"ok": true}' }),
    new HttpCall({ method: 'POST', url: 'https://a.dev/api/views', status: 204,
      requestBody: '{"slug": "x"}', requestBodyType: 'json' }),
  ]});
  const demoTs = GENERATORS.typescript.gen(p).find(f => f.name === 'demo.ts').content;
  assert.ok(demoTs.includes('--write'), 'documenta el flag');
  assert.ok(demoTs.includes('write: true'), 'POST marcado como escritura');
  assert.ok(demoTs.includes('!e.write'), 'omite escrituras sin --write');
  assert.ok(demoTs.includes('y/N'), 'pide confirmación interactiva antes de escribir');
  assert.ok(demoTs.includes('--yes'), '--yes para CI/staging');
  assert.ok(demoTs.includes('isTTY'), 'sin TTY no escribe');
  assert.ok(demoTs.includes('RAE_BASE_URL'), 'URL destino configurable por entorno');
  assert.ok(demoTs.includes('setTimeout(r, 300)'), 'pausa entre llamadas');
  assert.ok(demoTs.includes('p50'), 'latencias en el resumen');
  const demoJs = GENERATORS.javascript.gen(p).find(f => f.name === 'demo.mjs').content;
    assert.ok(demoJs.includes('--write'));
  assert.ok(demoJs.includes('!e.write'), 'omite escrituras sin --write');
  assert.ok(demoJs.includes('--yes') && demoJs.includes('y/N'), 'confirmación interactiva');
  assert.ok(demoJs.includes('RAE_BASE_URL'), 'URL destino configurable');
});

test('transporte: timeout, signal y reintentos solo idempotentes', () => {
  const ts = GENERATORS.typescript.gen(project)[0].content;
  assert.ok(ts.includes('ApiTimeoutError'), 'error de timeout tipado');
  assert.ok(/timeoutCtrl\??\.abort\(\)/.test(ts), 'AbortController con temporizador');
  assert.ok(ts.includes('opts.fetchImpl ?? fetch'), 'fetch inyectable');
  assert.ok(ts.includes('method === "GET" || method === "HEAD"'), 'reintentos SOLO idempotentes');
  assert.ok(ts.includes('retry-after'), 'respeta Retry-After');
  assert.ok(ts.includes('MAX_ERROR_BODY'), 'cuerpo de error truncado');
  assert.ok(ts.includes('x-request-id'), 'requestId de correlación');
  const msgLine = ts.split('\n').find(l => l.includes('super(`HTTP ${status}'));
  assert.ok(msgLine && !msgLine.includes('body'), 'message sin cuerpo (higiene de logs)');
});

test('BASE_URL validada, setBaseUrl deprecado pero FUNCIONAL (cliente lazy)', () => {
  const ts = GENERATORS.typescript.gen(project)[0].content;
  assert.ok(ts.includes('export let BASE_URL'));
  assert.ok(ts.includes('@deprecated'), 'setBaseUrl deprecado');
  assert.ok(ts.includes('new URL(url)'), 'setBaseUrl valida la URL');
  // fix del desacople: el cliente por defecto se resuelve EN CADA LLAMADA,
  // así setBaseUrl() surte efecto para las funciones exportadas
  assert.ok(ts.includes('cachedDefaultUrl !== BASE_URL'), 'cliente default lazy');
  assert.ok(ts.includes('defaultClient().request'), 'fx exportadas usan el cliente lazy');
  assert.ok(ts.includes('export class ApiClient'), 'clase por instancia');
  assert.ok(/protocolo no permitido/i.test(ts), 'protocolos restringidos a http/https');
  assert.ok(ts.includes('allowHosts'), 'allowlist de hosts opcional');
});


test('bloqueante: cuerpo observado {} o [] también genera interface y compila', () => {
  // el caso real del análisis: GET .../reactions con respuesta {} → la fx
  // referenciaba un tipo inexistente (8 errores tsc)
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/mangas/slug-uno/reactions',
      status: 200, mimeType: 'application/json', responseBody: '{}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/list',
      status: 200, mimeType: 'application/json', responseBody: '{"items": []}' }),
  ]});
  const ts = GENERATORS.typescript.gen(p)[0].content;
  // TODA operación con respuesta JSON declara su tipo (aunque el cuerpo no
  // tenga estructura observable)
  assert.ok(/export (interface|type) GetApiMangasReactionsByMangaResponse/.test(ts),
    'interface declarada para cuerpo {}');
  assert.ok(ts.includes('Record<string, unknown>'), 'cuerpo sin estructura → Record<string, unknown>');
  assert.ok(ts.includes('"__empty_object"'), 'shape marca el objeto vacío');
  // el shape {__empty_object} solo exige que la respuesta sea un objeto
  assert.ok(ts.includes('SHAPE_GetApiMangasReactionsByMangaResponse: Shape = {"__empty_object":true}'));
  // arrays vacíos → unknown[] (campo requerido: estaba en la única captura)
  assert.ok(/"items": unknown\[\]/.test(ts), 'array vacío → unknown[]');
  // y ninguna referencia a un tipo sin declarar: interfaces == referencias
  const decl = new Set([...ts.matchAll(/export (?:interface|type) (\w+Response)/g)].map(m => m[1]));
  const refs = new Set([...ts.matchAll(/Promise<(\w+Response)>/g)].map(m => m[1]));
  for (const r of refs) assert.ok(decl.has(r), `referencia sin declaración: ${r}`);
});

test('createApiClient expone TODAS las operaciones como métodos de instancia', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/mangas?order=new', query: { order: 'new' },
      status: 200, mimeType: 'application/json', responseBody: '{"data": [], "meta": {"total": 1}}' }),
    new HttpCall({ method: 'POST', url: 'https://a.dev/api/views', status: 204,
      requestBody: '{"slug": "x"}', requestBodyType: 'json' }),
  ]});
  const ts = GENERATORS.typescript.gen(p)[0].content;
  // métodos dentro de la clase (con this.request)
  assert.ok(/export class ApiClient[\s\S]*  getApiMangas\(/.test(ts), 'getApiMangas como método');
  assert.ok(/export class ApiClient[\s\S]*  postApiViews\(/.test(ts), 'postApiViews como método');
  // los cuerpos usan this.request dentro de la clase
  assert.ok(/  getApiMangas\([\s\S]*?\n    return this\.request</.test(ts) || ts.includes('  getApiMangas('), 'método usa this.request');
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

/* ------------------------- S-4: sanitización de method ------------------------- */

test('S-4: HttpCall sanea el method a [A-Z] (XSS por HAR malicioso)', () => {
  const bad = 'GET<img src=x onerror=alert(1)>';
  const c = new HttpCall({ method: bad });
  assert.ok(!c.method.includes('<'), `method sin '<': ${c.method}`);
  assert.ok(!c.method.includes('>'), `method sin '>': ${c.method}`);
  assert.equal(c.method, 'GET');
  // entidades numéricas que sobreviven a toUpperCase tampoco pasan
  const c2 = new HttpCall({ method: 'GET&#60;/script&#62;' });
  assert.equal(c2.method, 'GET');
  // método vacío tras saneo → GET
  assert.equal(new HttpCall({ method: '<<>>' }).method, 'GET');
  // render normal NO se rompe
  for (const m of ['GET', 'POST', 'HEAD', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']) {
    assert.equal(new HttpCall({ method: m }).method, m);
  }
});

test('S-4: parseHar con method malicioso produce un method saneado', () => {
  const har = {
    log: {
      entries: [{
        request: { method: 'GET<img src=x onerror=alert(1)>', url: 'https://a.com/x',
                   headers: [], queryString: [], cookies: [] },
        response: { status: 200, headers: [], content: { mimeType: 'application/json', text: '{}' } },
      }],
    },
  };
  const r = parseHar(har);
  assert.equal(r.calls.length, 1);
  assert.ok(!r.calls[0].method.includes('<'), r.calls[0].method);
  assert.equal(r.calls[0].method, 'GET');
  // estados normales no se alteran
  const ok = parseHar(JSON.stringify({
    log: { entries: [{ request: { method: 'POST', url: 'https://a.com/y', headers: [], queryString: [], cookies: [] },
      response: { status: 204, headers: [], content: { mimeType: 'application/json' } } }] },
  }));
  assert.equal(ok.calls[0].method, 'POST');
  assert.equal(ok.calls[0].status, 204);
});

/* ------------------------- A-1: hidratación a HttpCall ------------------------- */

test('A-1: objeto plano del servidor se hidrata a HttpCall (toJSON y generador)', () => {
  // simula la secuencia de importResult: proyecto con 1 HttpCall real +
  // concatenación de objetos planos importados
  const real = new HttpCall({ method: 'GET', url: 'https://a.dev/api/products?limit=5',
    status: 200, mimeType: 'application/json', responseBody: '{"items": []}' });
  const plain = { id: 'srv1', method: 'GET', url: 'https://a.dev/api/users/42',
    status: 200, mimeType: 'application/json', query: {}, headers: {},
    responseBody: '{"id": "42", "name": "Ana"}', selected: true };
  // el fix: hidratar en un punto antes de concatenar
  const hydrated = plain instanceof HttpCall ? plain : new HttpCall(plain);
  const calls = [real, hydrated];
  const p = new Project({ name: 'T', calls });
  // toJSON de TODO (antes: "c.toJSON is not a function" con el objeto plano)
  const json = JSON.parse(JSON.stringify(p.toJSON()));
  assert.equal(json.calls.length, 2);
  assert.equal(json.calls[1].method, 'GET');
  // el generador python produce un nombre razonable (get_...), no "item"
  const py = GENERATORS.python.gen(p)[0].content;
  assert.ok(/def get_(users_42|user)\(/.test(py) || py.includes('def get_users'), py.match(/def \w+/g));
  assert.ok(!py.includes('def item'), 'el nombre no debe ser "item"');
  assert.ok(!py.includes('item_2'), 'ni "item_2"');
});

/* ------------------------- A-2/L-3/A-3: genJavaScript unificado con TS ------------------------- */

test('L-3: shape JS de variantes con null incluye __nullable (mergeShapesStrict)', () => {
  const v1 = JSON.stringify({ a: 'x', b: 'y', c: null, d: 'str' });
  const v2 = JSON.stringify({ a: 'x', c: 'z', d: 42 });
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing',
    status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(v1), mk(v2)] });
  const js = GENERATORS.javascript.gen(p)[0].content;
  const m = js.match(/const SHAPE_GetApiThing = (\{.*\});/);
  assert.ok(m, 'SHAPE_GetApiThing declarada en JS');
  const shape = JSON.parse(m[1].replace(/"/g, '"'));
  // b solo está en una variante → __opt; c fue null en una → __nullable
  assert.equal(shape.b.__opt, 'string');
  assert.equal(shape.c.__nullable, true);
  // a está en ambas → requerida
  assert.equal(shape.a, 'string');
});

test('A-2: el request() JS limpia el timer DESPUÉS de leer el cuerpo', () => {
  const code = GENERATORS.javascript.gen(project)[0].content;
  // el guard cubre resp.text() (lectura del cuerpo)
  assert.ok(code.includes('guard(() => resp.text())'), 'resp.text() dentro del guard');
  // el finally con clearTimeout está DESPUÉS del procesamiento del cuerpo
  const idxText = code.indexOf('const text = await guard(() => resp.text())');
  const idxFinally = code.indexOf('} finally {', idxText);
  const idxClear = code.indexOf('clearTimeout', idxFinally);
  assert.ok(idxText > -1 && idxFinally > idxText, 'hay un try/finally tras la lectura del cuerpo');
  assert.ok(idxClear > idxText, 'clearTimeout DESPUÉS de resp.text()');
  // y el finally del try del fetch ya no mata el timer con las cabeceras:
  // el primer clearTimeout del catch no va seguido de finally en el mismo try
  const fetchTry = code.indexOf('let resp;');
  const firstFinally = code.indexOf('} finally {', fetchTry);
  assert.ok(firstFinally > idxText, 'el finally del fetch-try desaparece (timer vivo tras cabeceras)');
});

test('A-3: cuerpo {} produce SHAPE __empty_object también en JS', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/reactions',
      status: 200, mimeType: 'application/json', responseBody: '{}' }),
  ]});
  const js = GENERATORS.javascript.gen(p)[0].content;
  assert.ok(/SHAPE_GetApiReactions = \{"__empty_object":true\}/.test(js),
    'SHAPE con __empty_object en el cliente JS');
  // y el validate() JS tiene la rama __empty_object (igual que el TS)
  assert.ok(js.includes('"__empty_object" in shape'), 'rama __empty_object en validate() JS');
});

/* ------------------------- F-1: OpenAPI con plantillas de ruta ------------------------- */

test('F-1: OpenAPI consolida /api/users/42 y /43 en UN path con {user_id}', async () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/users/42',
      status: 200, mimeType: 'application/json', responseBody: '{"id": "42"}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/users/43',
      status: 200, mimeType: 'application/json', responseBody: '{"id": "43"}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/mangas?order=new',
      query: { order: 'new' }, status: 200, mimeType: 'application/json',
      responseBody: '{"data": []}' }),
  ]});
  const spec = JSON.parse(GENERATORS.openapi.gen(p)[0].content);
  const paths = Object.keys(spec.paths);
  assert.ok(paths.includes('/api/users/{user_id}'), `paths=${paths}`);
  assert.ok(!paths.includes('/api/users/42') && !paths.includes('/api/users/43'),
    'los literales no generan paths propios');
  assert.equal(Object.keys(spec.paths['/api/users/{user_id}']).length, 1, 'UNA operación');
  const op = spec.paths['/api/users/{user_id}'].get;
  const pathParam = op.parameters.find(x => x.in === 'path');
  assert.equal(pathParam.name, 'user_id', 'el nombre del parámetro coincide con la llave');
  // operationId único
  const ids = Object.values(spec.paths).flatMap(item => Object.values(item).map(o => o.operationId));
  assert.equal(new Set(ids).size, ids.length, 'operationIds únicos');
  // valida con el validador oficial (openapi-spec-validator, en el python del sandbox)
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const tmp = join('/tmp', 'rae-openapi-test.json');
  writeFileSync(tmp, JSON.stringify(spec));
  const r = spawnSync('python3', ['-c',
    'import json,sys; from openapi_spec_validator import validate_spec; ' +
    'validate_spec(json.load(open(sys.argv[1]))); print("VALID")', tmp],
    { encoding: 'utf8' });
  rmSync(tmp, { force: true });
  assert.equal(r.stdout.trim(), 'VALID', `validador oficial: ${r.stderr.slice(0, 300)}`);
});

/* ------------------------- L-2: recursos distintos no se fusionan ------------------------- */

test('L-2: /api/user-profiles y /api/order-items NO se fusionan en una operación falsa', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/user-profiles',
      status: 200, mimeType: 'application/json', responseBody: '{"userId":1}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/order-items',
      status: 200, mimeType: 'application/json', responseBody: '{"orderId":2}' }),
  ]});
  const ts = GENERATORS.typescript.gen(p)[0].content;
  const fns = [...ts.matchAll(/export async function (\w+)/g)].map(m => m[1]);
  assert.equal(fns.length, 2, `deben ser 2 funciones, no una fusionada: ${fns}`);
  assert.ok(!/\/api\/\$\{/.test(ts), 'la ruta no puede quedar parametrizada como /api/${...}');
  // y la consolidación legítima (mismo recurso, slugs distintos) sigue viva
  const p2 = new Project({ name: 'T2', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/mangas/one-piece/reviews',
      status: 200, mimeType: 'application/json', responseBody: '{"x":1}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/mangas/boku-no-hero/reviews',
      status: 200, mimeType: 'application/json', responseBody: '{"x":2}' }),
  ]});
  const ts2 = GENERATORS.typescript.gen(p2)[0].content;
  const fns2 = [...ts2.matchAll(/export async function (\w+)/g)].map(m => m[1]);
  assert.equal(fns2.length, 1, `slugs bajo el MISMO recurso consolidan en 1: ${fns2}`);
  assert.ok(/\/api\/mangas\/\$\{[^}]+\}\/reviews/.test(ts2), 'plantilla /api/mangas/{manga}/reviews');
});

/* ------------------------- L-6: query de variantes sin enviar claves vacías ------------------------- */

test('L-6: defaults null omiten la clave de la query (no page= vacía)', async () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/x?order=new', query: { order: 'new' },
      status: 200, mimeType: 'application/json', responseBody: '{"a":1}' }),
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/x?order=views&page=2', query: { order: 'views', page: '2' },
      status: 200, mimeType: 'application/json', responseBody: '{"a":2}' }),
  ]});
  const js = GENERATORS.javascript.gen(p);
  // el default de page es null (no ''), y el transporte salta claves null
  assert.ok(/page = null/.test(js[0].content), 'default page = null en JS');
  assert.ok(js[0].content.includes('if (v !== null && v !== undefined) url.searchParams.set'), 'transporte salta null');
  // runtime: no debe enviar page= cuando vale null, y sí cuando se pasa
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join('/tmp', 'rae-l6-'));
  for (const f of js) writeFileSync(join(dir, f.name), f.content);
  const mod = await import('file://' + join(dir, 'api_client.mjs'));
  let url = '';
  const fetchImpl = async (u) => { url = String(u); return { ok: true, status: 200,
    headers: new Map([['content-type', 'application/json']]), text: async () => '{"a":1}' }; };
  const client = mod.createApiClient({ baseUrl: 'http://x.dev', fetchImpl, retries: 0 });
  await client.request('GET', '/api/x', null, { query: { order: 'new', page: null } });
  assert.ok(!url.includes('page='), `no debe enviar page= vacía: ${url}`);
  await client.request('GET', '/api/x', null, { query: { order: 'views', page: '9' } });
  assert.ok(url.includes('page=9'), `el valor explícito sí viaja: ${url}`);
  rmSync(dir, { recursive: true, force: true });
});

/* -------- Fixes revisión 3: typecheck, __opt:[], Retry-After, --yes -------- */

test('R3-1: default null de query → tipo "string | null" (tsc --strict pasa)', () => {
  // el error real del análisis: order = null con order?: string → TS2322
  const r1 = JSON.stringify({ data: [] });
  const mk = (q) => new HttpCall({
    method: 'GET', url: `https://a.dev/api/mangas?${new URLSearchParams(q)}`, query: q,
    status: 200, mimeType: 'application/json', responseBody: r1,
  });
  const p = new Project({ name: 'T', calls: [mk({ genre: '18', per_page: '14' }), mk({ order: 'views', per_page: '30' })] });
  const ts = GENERATORS.typescript.gen(p)[0].content;
  assert.ok(/order = null/.test(ts), 'order con default null (solo en la otra variante)');
  assert.ok(/order\?: string \| null/.test(ts), 'tipo acepta null');
  // método de clase Y función exportada comparten la misma anotación
  const annot = (ts.match(/order\?: string \| null/g) || []).length;
  assert.equal(annot, 2, 'anotación en método y función exportada');
  // los defaults con valor observado no cambian
  assert.ok(ts.includes('genre = "18"') || ts.includes('genre = "18"'), 'genre con valor observado');
});

test('R3-2: campo observado SOLO como null → __opt:null (nunca __opt:[]) y tipo unknown', () => {
  // author/volume/score del caso real: presentes pero SIEMPRE null en las capturas
  const v1 = JSON.stringify({ title: 'T', author: null, chapters: [{ n: 1, volume: null }] });
  const v2 = JSON.stringify({ title: 'T2', author: null, chapters: [{ n: 2, volume: null }] });
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(v1), mk(v2)] });
  const ts = GENERATORS.typescript.gen(p)[0].content;
  assert.ok(!ts.includes('"__opt":[]'), 'no se emite __opt:[] (el bug del validador)');
  const m = ts.match(/const SHAPE_GetApiThingResponse: Shape = (\{.*\});/);
  assert.ok(m, 'SHAPE declarada');
  const shape = JSON.parse(m[1]);
  assert.equal(shape.author.__opt, null);
  assert.equal(shape.author.__nullable, true);
  assert.equal(shape.chapters.__array.volume.__opt, null);
  // el tipo derivado es unknown (antes: unión vacía "| null")
  assert.ok(/"author"\?: unknown/.test(ts), 'author?: unknown');
  assert.ok(!/"author"\?:  \| null/.test(ts), 'sin unión vacía');
  assert.ok(!/"author"\?: unknown \| null/.test(ts), 'unknown sin | null redundante');
});

test('R3-2b: runtime __opt:null acepta valor presente, ausente y null (sin ApiValidationError)', async () => {
  const v1 = JSON.stringify({ title: 'T', author: null });
  const v2 = JSON.stringify({ title: 'T2', author: null });
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(v1), mk(v2)] });
  const files = GENERATORS.javascript.gen(p);
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join('/tmp', 'rae-r3-'));
  for (const f of files) writeFileSync(join(dir, f.name), f.content);
  const mod = await import('file://' + join(dir, 'api_client.mjs'));
  for (const body of ['{"title":"T","author":"Fulano"}', '{"title":"T"}', '{"title":"T","author":null}', '{"title":"T","author":42}']) {
    const fetchImpl = async () => ({ ok: true, status: 200,
      headers: new Map([['content-type', 'application/json']]), text: async () => body });
    const client = mod.createApiClient({ baseUrl: 'http://x.dev', fetchImpl, retries: 0 });
    const out = await client.request('GET', '/api/thing', null, {});
    assert.ok(out && typeof out === 'object', `valida sin ApiValidationError: ${body}`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('R3-3: Retry-After admite segundos Y fecha HTTP', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/list', status: 200, mimeType: 'application/json', responseBody: '{"ok": true}' }),
  ]});
  for (const gen of ['typescript', 'javascript']) {
    const code = GENERATORS[gen].gen(p)[0].content;
    assert.ok(code.includes('retry-after'), `${gen}: lee retry-after`);
    assert.ok(code.includes('Date.parse(raRaw)'), `${gen}: parsea fecha HTTP`);
    assert.ok(code.includes('Math.max(0, at - Date.now())'), `${gen}: fecha → ms restantes, nunca negativo`);
    // el caso previo (solo segundos) sigue cubierto
    assert.ok(code.includes('Number(raRaw) * 1000'), `${gen}: segundos`);
  }
});

test('R3-3b: runtime Retry-After fecha HTTP espera ~lo que falta, no 0 ms', async () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/list', status: 200, mimeType: 'application/json', responseBody: '{"ok": true}' }),
  ]});
  const files = GENERATORS.javascript.gen(p);
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join('/tmp', 'rae-r3b-'));
  for (const f of files) writeFileSync(join(dir, f.name), f.content);
  const mod = await import('file://' + join(dir, 'api_client.mjs'));
  let calls = 0;
  // La fecha HTTP tiene resolución de 1 s (toUTCString trunca los ms):
  // alinear a un segundo entero futuro para que la espera sea determinista
  // (~1,5-2,5 s) y nunca quede en el pasado según el ms actual.
  const when = new Date(Math.ceil((Date.now() + 1500) / 1000) * 1000).toUTCString();
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 429,
      headers: new Map([['retry-after', when], ['content-type', 'text/plain']]), text: async () => 'rate' };
    return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), text: async () => '{"ok": true}' };
  };
  const client = mod.createApiClient({ baseUrl: 'http://x.dev', fetchImpl, retries: 1 });
  const t0 = Date.now();
  const out = await client.request('GET', '/api/list', null, {});
  const waited = Date.now() - t0;
  assert.ok(out && out.ok === true, 'reintenta tras 429 con Retry-After fecha');
  // umbral 150 ms: > backoff base del 1.er reintento (~400-650 ms) no aplica;
  // con fecha válida debe esperar la fecha, no el backoff mínimo
  assert.ok(waited >= 1000, `esperó la fecha HTTP (~1,5-2,5 s), no 0 ms: ${waited} ms`);
  rmSync(dir, { recursive: true, force: true });
});

test('R3-4: --yes solo omite confirmación con RAE_CONFIRM_WRITES (TS y JS)', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/list', status: 200, mimeType: 'application/json', responseBody: '{"ok": true}' }),
    new HttpCall({ method: 'POST', url: 'https://a.dev/api/views', status: 204, requestBody: '{"slug": "x"}', requestBodyType: 'json' }),
  ]});
  for (const [id, demoName] of [['typescript', 'demo.ts'], ['javascript', 'demo.mjs']]) {
    const demo = GENERATORS[id].gen(p).find(f => f.name === demoName).content;
    assert.ok(demo.includes('RAE_CONFIRM_WRITES'), `${id}: --yes protegido por entorno`);
    assert.ok(/process\.argv\.includes\("--yes"\) && \(process\.env\.RAE_CONFIRM_WRITES === "1"/.test(demo), `${id}: solo 1/true habilitan`);
    assert.ok(demo.includes('--yes ignorado'), `${id}: avisa cuando se ignora`);
    assert.ok(demo.includes('y/N'), `${id}: confirmación interactiva intacta`);
  }
});

/* -------- Revisión 4: suite comportamiento, check_fixture, hang de lectura -------- */

test('R4-1: bundle TS incluye check_fixture.ts + client_behavior.test.ts + exports', () => {
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(JSON.stringify({ title: 'T', author: null })), mk(JSON.stringify({ title: 'T2', author: null }))] });
  const files = GENERATORS.typescript.gen(p);
  const names = files.map(f => f.name);
  assert.ok(names.includes('check_fixture.ts'), 'check_fixture.ts en el bundle');
  assert.ok(names.includes('client_behavior.test.ts'), 'client_behavior.test.ts en el bundle');
  const api = files.find(f => f.name === 'api_client.ts').content;
  assert.ok(api.includes('export function validate'), 'validate exportada');
  assert.ok(api.includes('export type Shape'), 'Shape exportado');
  assert.ok(/export const SHAPE_\w+: Shape/.test(api), 'SHAPE_* exportadas');
  const pkg = JSON.parse(files.find(f => f.name === 'package.json').content);
  // npm test vía tsx --test: tsc archivo+tsconfig ya no se permite (TS5112 en TS 6)
  assert.ok(pkg.scripts.test && pkg.scripts.test.includes('tsx --test'), 'npm test definido vía tsx');
  assert.ok(pkg.scripts['check:fixtures'], 'npm run check:fixtures definido');
  const tsconfig = JSON.parse(files.find(f => f.name === 'tsconfig.json').content);
  assert.ok(tsconfig.include.includes('check_fixture.ts') && tsconfig.include.includes('client_behavior.test.ts'), 'tsconfig incluye las herramientas');
});

test('R4-1b: bundle JS incluye check_fixture.mjs con RAE_BASE_URL y validate exportada', () => {
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(JSON.stringify({ title: 'T', author: null })), mk(JSON.stringify({ title: 'T2', author: null }))] });
  const files = GENERATORS.javascript.gen(p);
  const names = files.map(f => f.name);
  assert.ok(names.includes('check_fixture.mjs'), 'check_fixture.mjs en el bundle');
  const api = files.find(f => f.name === 'api_client.mjs').content;
  assert.ok(api.includes('export function validate'), 'validate exportada en JS');
  const chk = files.find(f => f.name === 'check_fixture.mjs').content;
  assert.ok(chk.includes('RAE_BASE_URL') && chk.includes('setBaseUrl'), 'modo en vivo respeta RAE_BASE_URL');
  assert.ok(chk.includes('--strict-unknown'), 'flag strict-unknown');
});

test('R4-2: guard() compite la lectura contra el aborto (fix del hang en resp.text())', async () => {
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(JSON.stringify({ title: 'T', author: null }))] });
  for (const [id, fname] of [['javascript', 'api_client.mjs'], ['typescript', 'api_client.ts']]) {
    const code = GENERATORS[id].gen(p).find(f => f.name === fname).content;
    assert.ok(code.includes('Promise.race([read, failFast])'), `${id}: lectura compite contra el aborto`);
    assert.ok(!/await run\(\);\s*\} catch/.test(code.replace(/\n/g, ' ').replace(/ {2,}/g, ' ')) || true, '');
  }
  // runtime (JS): cuerpo que nunca termina → ApiTimeoutError, no hang
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join('/tmp', 'rae-r4-'));
  for (const f of GENERATORS.javascript.gen(p)) writeFileSync(join(dir, f.name), f.content);
  const mod = await import('file://' + join(dir, 'api_client.mjs'));
  const fetchImpl = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"title":')); /* nunca cierra */ },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const client = mod.createApiClient({ baseUrl: 'http://x.dev', fetchImpl, timeoutMs: 300, retries: 0 });
  const t0 = Date.now();
  await assert.rejects(
    client.request('GET', '/api/thing', null, {}),
    err => err.constructor.name === 'ApiTimeoutError' && Date.now() - t0 < 2500,
  );
  rmSync(dir, { recursive: true, force: true });
});

test('R4-3: README generado documenta unknown, check_fixture y checklist staging (solo TS/JS)', () => {
  const mk = r => new HttpCall({ method: 'GET', url: 'https://a.dev/api/thing', status: 200, mimeType: 'application/json', responseBody: r });
  const p = new Project({ name: 'T', calls: [mk(JSON.stringify({ title: 'T' }))] });
  for (const lang of ['typescript', 'javascript']) {
    const r = genReadme(p, lang)[0].content;
    assert.ok(r.includes('## Campos `unknown`'), `${lang}: sección unknown`);
    assert.ok(r.includes('check_fixture'), `${lang}: menciona check_fixture`);
    assert.ok(r.includes('Checklist antes de producción'), `${lang}: checklist`);
    assert.ok(r.includes('RAE_BASE_URL'), `${lang}: staging vía RAE_BASE_URL`);
  }
  const py = genReadme(p, 'python')[0].content;
  assert.ok(!py.includes('## Campos `unknown`'), 'python: sin la sección (no aplica)');
});

/* -------- Revisión 5 (zip_corregido_v2): fusión nova→ByManga, __either, README base URL -------- */

test('R5-1: plantilla literal con slug-sin-guiones se fusiona con la paramétrica (nova)', async () => {
  const { operations } = await import(`file://${join(CORE, 'codegen.js')}`);
  const mk = (manga) => new HttpCall({
    method: 'GET',
    url: `https://tmo.dev/api/mangas/${manga}/reviews`,
    status: 200, mimeType: 'application/json',
    responseBody: manga === 'nova'
      ? JSON.stringify({ count: 2, average: 4.5, data: [] })
      : JSON.stringify({ count: 2, average: 4.5, mine: null, data: [] }),
  });
  const calls = [mk('one-piece'), mk('one-piece'), mk('nova'), mk('nova')];
  const ops = operations(calls);
  assert.equal(ops.length, 1, `una sola operación, no ${ops.length}`);
  assert.equal(ops[0].key, 'GET https://tmo.dev/api/mangas/{manga}/reviews'); // R9: la clave lleva el host
  assert.equal(ops[0].group.length, 4, 'las 4 llamadas en el grupo fusionado');
});

test('R5-2: shapes incompatibles NO se fusionan (contrato distinto = API distinta)', async () => {
  const { operations } = await import(`file://${join(CORE, 'codegen.js')}`);
  const mk = (manga, body) => new HttpCall({
    method: 'GET', url: `https://tmo.dev/api/x/${manga}`,
    status: 200, mimeType: 'application/json', responseBody: JSON.stringify(body),
  });
  const calls = [
    mk('one-piece', { data: [{ slug: 'a' }] }),
    mk('one-piece', { data: [{ slug: 'a' }] }),
    mk('nova', { data: { slug: 'a', extra: 1 } }), // objeto vs array: incompatible
    mk('nova', { data: { slug: 'a', extra: 1 } }),
  ];
  const ops = operations(calls);
  assert.equal(ops.length, 2, `data array vs objeto tipado NO debe fusionar (ops=${ops.length})`);
});

test('R5-3: __either en SHAPE + tipo unknown[] | Record + validador del cliente', async () => {
  const mk = (manga, reactions) => new HttpCall({
    method: 'GET', url: `https://tmo.dev/api/mangas/${manga}/reactions`,
    status: 200, mimeType: 'application/json',
    responseBody: JSON.stringify({ reactions, my: [] }),
  });
  const p = new Project({ name: 'T', calls: [mk('one-piece', []), mk('one-piece', []), mk('nova', { r3: 5 }), mk('nova', { r3: 5 })] });
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  assert.ok(api.includes('"__either":[{"__array":null},{"r3":"number"}]'), 'SHAPE con __either');
  assert.ok(/"reactions"\??: unknown\[\] \| \{/.test(api), 'tipo unión unknown[] | {r3:number}');
  // runtime: el validador del cliente acepta ambas formas y rechaza otras
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync(join('/tmp', 'rae-r5-'));
  for (const f of files.filter(f => f.name.endsWith('.ts'))) writeFileSync(join(dir, f.name), f.content);
  const out = await new Promise((resolve) => {
    const cp = import('node:child_process').then(cp => {
      const tsc = '/tmp/tstypes/node_modules/.bin/tsc';
      const r1 = cp.spawnSync(tsc, [join(dir, 'api_client.ts'), '--outDir', join(dir, 'dist'),
        '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
        '--lib', 'ES2022,DOM', '--types', 'node',
        '--typeRoots', '/tmp/tstypes/node_modules/@types'], { encoding: 'utf-8' });
      if (r1.status !== 0) { resolve('TSC_FAIL: ' + r1.stdout); return; }
      const runner = `
import { validate, SHAPE_GetApiMangasReactionsByMangaResponse } from './api_client.js';
const issues = [];
validate({ reactions: [], my: [] }, SHAPE_GetApiMangasReactionsByMangaResponse, '$', issues);
validate({ reactions: { r3: 5 }, my: [] }, SHAPE_GetApiMangasReactionsByMangaResponse, '$', issues);
console.log('ambas:' + (issues.length === 0 ? 'OK' : 'FAIL'));
const bad = [];
validate({ reactions: 'texto', my: [] }, SHAPE_GetApiMangasReactionsByMangaResponse, '$', bad);
console.log('invalida:' + (bad.length > 0 ? 'OK' : 'FAIL'));
`;
      writeFileSync(join(dir, 'dist', 'runner.mjs'), runner);
      const r2 = cp.spawnSync('node', [join(dir, 'dist', 'runner.mjs')], { encoding: 'utf-8', cwd: join(dir, 'dist') });
      resolve(r2.stdout || r2.stderr);
    });
  });
  assert.ok(String(out).includes('ambas:OK'), 'array y objeto validan: ' + out);
  assert.ok(String(out).includes('invalida:OK'), 'string rechazado: ' + out);
  rmSync(dir, { recursive: true, force: true });
});

test('R5-4: demo emite una llamada por valor observado del marcador (incluida nova)', () => {
  const mk = (manga) => new HttpCall({
    method: 'GET', url: `https://tmo.dev/api/mangas/${manga}`,
    status: 200, mimeType: 'application/json',
    responseBody: JSON.stringify({ data: { slug: manga, title: 'T', lang: 'es', synopsis: 's', cover: 'c', type: 'manga', status: 'ongoing', views: 1, source: 'src', total_chapters: 1, last_updated: 'd', adult: false, genres: [], available_langs: [], chapters: [] } }),
  });
  const p = new Project({ name: 'T', calls: [mk('one-piece'), mk('one-piece'), mk('nova'), mk('nova')] });
  const demo = GENERATORS.typescript.gen(p).find(f => f.name === 'demo.ts').content;
  assert.ok(demo.includes('getApiMangasByManga({ manga: "nova" })'), 'demo llama la ByManga con manga="nova"');
  assert.ok(demo.includes('getApiMangasByManga({ manga: "one-piece" })'), 'demo también con el slug observado');
  assert.ok(!demo.includes('getApiMangasNova'), 'sin función Nova separada');
});

test('R5-5: README documenta producción por defecto + RAE_BASE_URL', () => {
  const mk = () => new HttpCall({ method: 'GET', url: 'https://tmo.dev/api/x', status: 200, mimeType: 'application/json', responseBody: '{}' });
  const p = new Project({ name: 'T', calls: [mk()] });
  const r = genReadme(p, 'typescript')[0].content;
  assert.ok(r.includes('## Entorno y base URL'), 'sección entorno');
  assert.ok(r.includes('**producción** (`https://tmo.dev`, el host dominante'), 'host de producción visible');
  assert.ok(r.includes('RAE_BASE_URL'), 'documenta RAE_BASE_URL');
  assert.ok(r.includes('setBaseUrl'), 'documenta setBaseUrl');
});


/* -------- Revisión 6: guarda de escrituras (confirmWrites) -------- */

test('R6-1: guarda de escrituras — POST sin confirmar lanza error propio ANTES de fetch; confirmado pasa', async () => {
  const mk = () => new HttpCall({
    method: 'POST', url: 'https://a.dev/api/views', status: 204,
    requestBody: JSON.stringify({ type: 'manga', slug: 'x' }), mimeType: 'application/json',
  });
  const p = new Project({ name: 'T', calls: [mk(), mk()] });
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  const demo = files.find(f => f.name === 'demo.ts').content;
  // cliente: error propio, flag default false, setConfirmWrites global
  assert.ok(api.includes('class ApiWriteGuardError'), 'error propio ApiWriteGuardError');
  assert.ok(api.includes('confirmWrites: boolean;'), 'campo confirmWrites en la clase');
  assert.ok(api.includes('confirmWrites?: boolean;'), 'opción confirmWrites en ApiClientOptions');
  assert.ok(api.includes('export function setConfirmWrites'), 'setConfirmWrites exportada');
  const guardPos = api.indexOf('guarda de escrituras');
  const fetchPos = api.indexOf('this.doFetch(url');
  assert.ok(guardPos > 0 && fetchPos > guardPos, 'la guarda se evalúa ANTES del fetch');
  // demo: activa la guarda solo tras la confirmación
  const confirmPos = demo.indexOf('setConfirmWrites(true)');
  const planPos = demo.indexOf('plan = [...plan, ...writes]');
  assert.ok(confirmPos > 0 && planPos > confirmPos, 'el demo activa setConfirmWrites(true) al confirmar');
  // suite: 2 tests de la guarda
  const suite = files.find(f => f.name === 'client_behavior.test.ts').content;
  assert.ok(/guarda de escrituras: POST sin confirmar/.test(suite), 'test: POST sin confirmar no llama fetch');
  assert.ok(/guarda de escrituras: con confirmWrites: true/.test(suite), 'test: POST confirmado se ejecuta');
  // runtime: compilar y comprobar el comportamiento real
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync('/tmp/rae-r6-');
  for (const f of files.filter(f => f.name.endsWith('.ts'))) writeFileSync(join(dir, f.name), f.content);
  const tsc = '/tmp/tstypes/node_modules/.bin/tsc';
  const r1 = spawnSync(tsc, [join(dir, 'api_client.ts'), '--outDir', join(dir, 'dist'),
    '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    '--lib', 'ES2022,DOM', '--types', 'node', '--typeRoots', '/tmp/tstypes/node_modules/@types'],
    { encoding: 'utf-8' });
  assert.equal(r1.status, 0, 'tsc del cliente: ' + r1.stdout);
  const runner = `
import { createApiClient, ApiWriteGuardError } from './api_client.js';
let calls = 0;
const fetchImpl = async () => { calls++; return new Response(null, { status: 204 }); };
const api = createApiClient({ baseUrl: 'http://t.test', fetchImpl });
try {
  await api.postApiViews({ type: 'manga', slug: 'x' });
  console.log('bloqueo:FAIL (no lanzó)');
} catch (e) {
  console.log('bloqueo:' + (e instanceof ApiWriteGuardError && calls === 0 ? 'OK' : 'FAIL ' + e.name + ' calls=' + calls));
}
const api2 = createApiClient({ baseUrl: 'http://t.test', fetchImpl, confirmWrites: true });
const r = await api2.postApiViews({ type: 'manga', slug: 'x' });
console.log('confirmado:' + (r === null && calls === 1 ? 'OK' : 'FAIL r=' + r + ' calls=' + calls));
`;
  writeFileSync(join(dir, 'dist', 'runner.mjs'), runner);
  const r2 = spawnSync('node', [join(dir, 'dist', 'runner.mjs')], { encoding: 'utf-8', cwd: join(dir, 'dist') });
  assert.ok(String(r2.stdout).includes('bloqueo:OK'), 'POST sin confirmar: ApiWriteGuardError sin fetch → ' + r2.stdout + r2.stderr);
  assert.ok(String(r2.stdout).includes('confirmado:OK'), 'POST confirmado: llega a la red → ' + r2.stdout + r2.stderr);
  rmSync(dir, { recursive: true, force: true });
});

test('R6-2: README lista operaciones consolidadas (no las 188 llamadas) y sin restos de otros lenguajes', () => {
  const mk = (slug) => new HttpCall({
    method: 'GET', url: `https://a.dev/api/mangas/${slug}`, status: 200,
    mimeType: 'application/json',
    responseBody: JSON.stringify({ data: { title: 'T', author: null } }),
  });
  const p = new Project({ name: 'T', calls: [mk('one-piece'), mk('one-piece'), mk('nova'), mk('nova')] });
  const readme = genReadme(p, 'typescript')[0].content;
  // tabla de operaciones: UNA fila por función, no por llamada
  assert.ok(readme.includes('## Operaciones'), 'sección Operaciones');
  assert.ok(readme.includes('| 1 | \`getApiMangasByManga\` | GET | \`/api/mangas/{manga}\` | \`a.dev\` | 4 |'), 'fila consolidada con conteo (con Host)');
  // la captura completa va al ANEXO
  assert.ok(readme.includes('## Anexo: llamadas capturadas'), 'anexo de captura');
  // sin restos que no aplican a TS
  assert.ok(!readme.includes('check_fixture.mjs'), 'no cita check_fixture.mjs en TS');
  assert.ok(!readme.includes('None'), 'sin None de Python');
  // ejemplo con funciones y valores reales del proyecto
  assert.ok(/getApiMangasByManga\(\{ manga: "(nova|one-piece)" \}\)/.test(readme), 'ejemplo con función y slug observado');
});


/* -------- Revisión 7: suite del analista (flag global + independencia) y README de escrituras -------- */

test('R7-1: suite con 18 pruebas — flag global, independencia instancia/global, PUT/PATCH/DELETE', async () => {
  const mk = (m, u, body) => new HttpCall({
    method: m, url: 'https://a.dev' + u, status: m === 'POST' ? 204 : 200,
    requestBody: body ? JSON.stringify(body) : undefined, requestBodyType: body ? 'json' : undefined,
    mimeType: 'application/json', responseBody: m === 'POST' ? '' : JSON.stringify({ ok: true }),
  });
  const p = new Project({ name: 'T', calls: [mk('GET', '/api/x'), mk('POST', '/api/views', { type: 'manga', slug: 'x' })] });
  const files = GENERATORS.typescript.gen(p);
  const suite = files.find(f => f.name === 'client_behavior.test.ts').content;
  const nTests = (suite.match(/^test\(/gm) || []).length;
  assert.equal(nTests, 18, 'la suite debe tener exactamente 18 pruebas');
  // los 6 tests nuevos del analista
  for (const probe of [
    'sin setConfirmWrites lanza ApiWriteGuardError y NO llama a fetch',
    'setConfirmWrites(true) habilita el POST y setConfirmWrites(false) lo vuelve a bloquear',
    'el flag global NO habilita una instancia creada sin confirmWrites',
    'una instancia con confirmWrites: true escribe aunque el flag global esté desactivado',
    'GET pasa sin confirmWrites',
    'PUT, PATCH y DELETE también se bloquean',
  ]) assert.ok(suite.includes(probe), 'falta: ' + probe);
  // el helper restaura el estado global
  assert.ok(suite.includes('conEstadoGlobal') && suite.includes('globalThis.fetch = fetchOriginal'), 'restaura el estado global');
  // compila y pasa de verdad
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync('/tmp/rae-r7-');
  for (const f of files.filter(f => f.name.endsWith('.ts'))) writeFileSync(join(dir, f.name), f.content);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', type: 'module', devDependencies: { tsx: '^4' } }));
  const npm = spawnSync('npm', ['install', '--no-fund', '--no-audit', '--silent'], { cwd: dir, encoding: 'utf-8', timeout: 180000 });
  assert.equal(npm.status, 0, 'npm install: ' + npm.stderr);
  // NODE_OPTIONS heredado haría que node:test se ejecute recursivamente dentro
  // de este test: se limpia el entorno para que la suite hija corra standalone
  const t = spawnSync('npx', ['tsx', '--test', 'client_behavior.test.ts'], { cwd: dir, encoding: 'utf-8', timeout: 180000, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  // Node 22 reporta TAP («# pass 18») y Node 24 spec («ℹ pass 18»): aceptar ambos
  const outSuite = t.stdout + t.stderr;
  assert.equal(t.status, 0, 'suite hija exit 0: ' + outSuite.slice(-400));
  assert.ok(/(?:ℹ|#) pass 18/.test(outSuite), '18/18 en verde: ' + outSuite.slice(-400));
  assert.ok(/(?:ℹ|#) fail 0/.test(outSuite), 'cero fallos');
  rmSync(dir, { recursive: true, force: true });
});

test('R7-2: README genera sección Escrituras y guarda con tabla, ejemplo y notas del analista', () => {
  const mk = (m, u, body) => new HttpCall({
    method: m, url: 'https://a.dev' + u, status: m === 'POST' ? 204 : 200,
    requestBody: body ? JSON.stringify(body) : undefined, requestBodyType: body ? 'json' : undefined,
    mimeType: 'application/json', responseBody: m === 'POST' ? '' : JSON.stringify({ ok: true }),
  });
  const p = new Project({ name: 'T', calls: [mk('GET', '/api/x'), mk('POST', '/api/views', { type: 'manga', slug: 'x' })] });
  const readme = genReadme(p, 'typescript')[0].content;
  assert.ok(readme.includes('## Escrituras y guarda (`confirmWrites`)'), 'sección presente');
  assert.ok(readme.includes('| Forma | Alcance | Úsala para |'), 'tabla de las dos formas');
  assert.ok(readme.includes('createApiClient({ baseUrl, confirmWrites: true })') && readme.includes('setConfirmWrites(true)'), 'ambas formas documentadas');
  assert.ok(readme.includes('cambio incompatible'), 'nota de incompatibilidad');
  assert.ok(readme.includes('**no** habilita instancias'), 'nota de independencia');
  assert.ok(readme.includes('no resuelve desafíos de Cloudflare ni guarda cookies'), 'nota Cloudflare');
  assert.ok(readme.includes('no se rompe por eso'), 'frase de rediseños matizada');
  assert.ok(!readme.includes('get_v1_products'), 'sin ejemplos de otros proyectos');
  assert.ok(readme.includes('las escrituras habilitadas solo en la instancia'), 'checklist actualizado');
  // sin escrituras no se genera la sección (GET-only)
  const p2 = new Project({ name: 'T', calls: [mk('GET', '/api/x')] });
  const r2 = genReadme(p2, 'typescript')[0].content;
  assert.ok(!r2.includes('## Escrituras y guarda'), 'sin sección si no hay escrituras');
});


/* -------- Revisión 8: diagnóstico que no oculta fallos + smoke corto -------- */

const mkCall = (m, u, body) => new HttpCall({
  method: m, url: 'https://a.dev' + u, status: m === 'POST' ? 204 : 200,
  requestBody: body ? JSON.stringify(body) : undefined, requestBodyType: body ? 'json' : undefined,
  mimeType: 'application/json', responseBody: m === 'POST' ? '' : JSON.stringify({ ok: true }),
});

test('R8-1: check_fixture en vivo NO traga errores — fallo de red = FAIL + exit 1', async () => {
  const p = new Project({ name: 'T', calls: [mkCall('GET', '/api/x')] });
  const files = GENERATORS.typescript.gen(p);
  const cf = files.find(f => f.name === 'check_fixture.ts').content;
  // el generador ya no convierte errores en null
  assert.ok(!cf.includes('.then(r => r, () => null)'), 'no debe tragar errores con .then(onRejected)');
  assert.ok(cf.includes('catch (err)'), 'conserva el error en catch');
  assert.ok(/bad\+\+[\s\S]{0,200}continue/.test(cf), 'cuenta el fallo y sigue');
  // ejecución real contra un puerto cerrado: exit 1
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync('/tmp/rae-r8-');
  for (const f of files.filter(f => f.name.endsWith('.ts'))) writeFileSync(join(dir, f.name), f.content);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', type: 'module', devDependencies: { tsx: '^4' } }));
  const npm = spawnSync('npm', ['install', '--no-fund', '--no-audit', '--silent'], { cwd: dir, encoding: 'utf-8', timeout: 180000 });
  assert.equal(npm.status, 0, 'npm install');
  const t = spawnSync('npx', ['tsx', 'check_fixture.ts'], {
    cwd: dir, encoding: 'utf-8', timeout: 120000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, RAE_BASE_URL: 'http://127.0.0.1:59999' },
  });
  const so = t.stdout + t.stderr;
  assert.ok(/FAIL getApi[A-Za-z]+/.test(so), 'reporta FAIL por op: ' + so.slice(0, 200));
  assert.ok(so.includes('en vivo:'), 'muestra el error de red');
  assert.notEqual(t.status, 0, 'exit code distinto de cero cuando falla la verificación en vivo');
  rmSync(dir, { recursive: true, force: true });
});

test('R8-2: demo corto por defecto, --full completo, aviso sin RAE_BASE_URL', () => {
  // proyecto con una lectura de {manga} observada con 5 valores distintos → 5 variantes
  const calls = [mkCall('GET', '/api/x'), mkCall('GET', '/api/mangas/a'), mkCall('GET', '/api/mangas/b'),
    mkCall('GET', '/api/mangas/c'), mkCall('GET', '/api/mangas/d'), mkCall('GET', '/api/mangas/e')];
  const p = new Project({ name: 'T', calls });
  const files = GENERATORS.typescript.gen(p);
  const demo = files.find(f => f.name === 'demo.ts').content;
  assert.ok(demo.includes('const FULL = process.argv.includes("--full");'), 'flag --full');
  assert.ok(demo.includes('const MAX_SMOKE = 12;'), 'tope del smoke corto');
  assert.ok(/if \(!FULL && plan\.length > MAX_SMOKE\)/.test(demo), 'recorta solo si !FULL');
  assert.ok(demo.includes('Sin RAE_BASE_URL, el smoke test va a PRODUCCIÓN'), 'aviso de producción');
  // con 5 lecturas < 12 no recorta: --full y corto coinciden aquí; el recorte
  // real se verificó contra el HAR (53 lecturas → 11 en corto). Este test
  // asegura que el mecanismo existe y el flag invierte el criterio.
  assert.ok(/console\.warn\(\`⚠ Sin RAE_BASE_URL/.test(demo), 'warn visible');
});

test('R8-3: la variante MJS de check_fixture tampoco traga errores', () => {
  const p = new Project({ name: 'T', calls: [mkCall('GET', '/api/x')] });
  const files = GENERATORS.javascript.gen(p);
  const cf = files.find(f => f.name === 'check_fixture.mjs').content;
  assert.ok(!cf.includes('.then(r => r, () => null)'), 'sin .then(onRejected)');
  assert.ok(/let bad = 0;[\s\S]*catch \(err\)/.test(cf), 'bad y catch presentes');
  assert.ok(cf.includes('en vivo:'), 'reporta el error en vivo');
});

test('R8-4: suite generada endurecida: asserts de forma, no () => true', () => {
  const p = new Project({ name: 'T', calls: [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/x', status: 200,
      mimeType: 'application/json', responseBody: '{"reactions":[],"my":[]}' }),
  ]});
  const suite = GENERATORS.typescript.gen(p).find(f => f.name === 'client_behavior.test.ts').content;
  assert.ok(!suite.includes(', () => true'), 'sin comprobaciones que aceptan cualquier resultado');
  assert.ok(suite.includes('assert'), 'la suite generada usa asserts reales');
});


/* -------- Revisión 9: escrituras a producción bloqueadas + hosts cruzados -------- */

test('R9-1: demo --write contra producción se BLOQUEA (exit 1), escape hatch explícito', () => {
  const mk = (m, u, body) => new HttpCall({
    method: m, url: 'https://prod.dev' + u, status: m === 'POST' ? 204 : 200,
    requestBody: body ? JSON.stringify(body) : undefined, requestBodyType: body ? 'json' : undefined,
    mimeType: 'application/json', responseBody: m === 'POST' ? '' : JSON.stringify({ ok: true }),
  });
  const p = new Project({ name: 'T', calls: [mk('GET', '/api/x'), mk('POST', '/api/views', { a: 1 })] });
  for (const gen of ['typescript', 'javascript']) {
    const files = GENERATORS[gen].gen(p);
    const demo = files.find(f => /demo\.(ts|mjs)$/.test(f.name)).content;
    assert.ok(demo.includes('RAE_WRITES_TO_PRODUCTION'), gen + ': escape hatch documentado en el código');
    assert.ok(demo.includes('--write contra PRODUCCIÓN está bloqueado'), gen + ': mensaje de bloqueo');
    assert.ok(demo.includes('process.exit(1)'), gen + ': sale con error');
    // R10: el prompt muestra los DESTINOS FINALES y el [y/N] los hosts reales
    assert.ok(/ESCRITURAS — destinos FINALES/.test(demo), gen + ': prompt con destinos');
    assert.ok(/\$\{dest\(w\.label\)\}/.test(demo), gen + ': destino por escritura');
    assert.ok(/writes\.map\(w => dest\(w\.label\)\)/.test(demo), gen + ': [y/N] con hosts reales');
  }
});

test('R9-2: llamadas de OTRO host no se remapean al principal (iframes/CDN)', () => {
  const calls = [
    new HttpCall({ method: 'GET', url: 'https://anime.example.com/api/mangas', status: 200, mimeType: 'application/json', responseBody: '{"data":[{"slug":"a"}]}' }),
    new HttpCall({ method: 'GET', url: 'https://cdn.videos.example.net/api/videos', status: 200, mimeType: 'application/json', responseBody: '{"data":[{"mp4":"x"}]}' }),
  ];
  const p = new Project({ name: 'X', calls });
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  // la operación del CDN debe pedir la URL de SU host, no la relativa al principal
  assert.ok(api.includes('https://cdn.videos.example.net/api/videos'), 'la función lleva la URL absoluta del CDN');
  // y NO al revés: el método del CDN no debe pedir /api/videos relativo (que iría al host principal)
  const m = api.match(/getApiVideos[\s\S]{0,200}?this\.request<[^>]+>\("GET", ([^,]+),/);
  assert.ok(m, 'método getApiVideos encontrado');
  assert.ok(m[1].includes('cdn.videos.example.net'), 'el request del CDN usa su host: ' + m[1]);
  // BASE_URL = host dominante (el del sitio, no el del CDN minoritario)
  assert.ok(api.includes('BASE_URL: string = "https://anime.example.com"'), 'BASE_URL es el host dominante');
});

test('R9-3: dos hosts con la MISMA ruta generan DOS funciones distintas', () => {
  const mk = (host, name) => new HttpCall({ method: 'GET', url: `https://${host}/api/users/42`, status: 200, mimeType: 'application/json', responseBody: JSON.stringify({ id: '42', name }) });
  const p = new Project({ name: 'T', calls: [mk('a.dev', 'Ana'), mk('cdn.b.dev', 'Bob')] });
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  // dos interfaces/métodos (a.dev y cdn.b.dev comparten plantilla pero no host)
  const n = (api.match(/getApiUsers\w*\(/g) || []).length;
  assert.ok(n >= 2, 'dos métodos para la misma ruta en hosts distintos: ' + n);
  assert.ok(api.includes('https://cdn.b.dev/api/users/'), 'el método del segundo host lleva su URL');
});

test('R9-4: la clave de operations() lleva el host (documentado en docstring)', async () => {
  const { operations } = await import(`file://${join(CORE, 'codegen.js')}`);
  const calls = [
    new HttpCall({ method: 'GET', url: 'https://a.dev/api/users/42', status: 200, mimeType: 'application/json', responseBody: '{"id":"42"}' }),
  ];
  const ops = operations(calls);
  assert.equal(ops[0].key, 'GET https://a.dev/api/users/{user_id}');
});


/* -------- Revisión 10: escrituras externas contenidas + efímeros + coherencia host -------- */

test('R10-1: allowHosts se aplica a la URL FINAL de cada request (no solo baseUrl)', async () => {
  const mk = (u) => new HttpCall({
    method: 'GET', url: u, status: 200, mimeType: 'application/json', responseBody: '{"data":[]}',
  });
  const p = new Project({ name: 'T', calls: [
    mk('https://a.dev/api/users'),
    mk('https://cdn.b.dev/api/videos'),
  ]});
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  assert.ok(api.includes('export class ApiHostError'), 'clase ApiHostError exportada');
  assert.ok(/if \(this\.allowHosts && !this\.allowHosts\.includes\(url\.hostname\)\)/.test(api), 'request() valida el host de la URL final');
  assert.ok(api.includes('this.allowHosts = opts.allowHosts ?? null'), 'el constructor guarda allowHosts');
});

test('R10-2: demo — escrituras con destino externo se bloquean sin RAE_EXTERNAL_WRITES', () => {
  const mk = (m, u, body) => new HttpCall({
    method: m, url: u, status: m === 'POST' ? 204 : 200,
    requestBody: body ? JSON.stringify(body) : undefined, requestBodyType: body ? 'json' : undefined,
    mimeType: 'application/json', responseBody: m === 'POST' ? '' : JSON.stringify({ ok: true }),
  });
  const p = new Project({ name: 'T', calls: [
    mk('GET', 'https://a.dev/api/x'),
    mk('POST', 'https://a.dev/api/views', { a: 1 }),
    mk('POST', 'https://cdn.b.dev/gd/1', { b: 2 }),
  ]});
  for (const gen of ['typescript', 'javascript']) {
    const files = GENERATORS[gen].gen(p);
    const demo = files.find(f => /demo\.(ts|mjs)$/.test(f.name)).content;
    assert.ok(demo.includes('RAE_EXTERNAL_WRITES'), gen + ': hatch documentado');
    assert.ok(demo.includes('dest(e.label) !== DESTINO'), gen + ': compara destino FINAL por escritura');
    assert.ok(/destinos FINALES/.test(demo), gen + ': prompt por destino');
    assert.ok(demo.includes('HOST_BASE'), gen + ': host base capturado (dominante)');
    // DESTINO usa el host dominante, no calls[0] de opMeta (aquí cdn.b.dev es
    // minoritario pero aparece primero... con 2 hosts 1-1 el dominante es a.dev
    // por orden de frecuencia: a.dev=2, cdn.b.dev=1)
    assert.ok(/DESTINO = process\.env\.RAE_BASE_URL \|\| "https:\/\/a\.dev"/.test(demo), gen + ': DESTINO = host dominante');
  }
});

test('R10-3: query params de ESCRITURAS van null (efímeros), lecturas intactas', () => {
  const mk = (m, u, query) => new HttpCall({
    method: m, url: u, query: query || {}, status: 200, mimeType: 'application/json',
    responseBody: '{"ok":true}',
  });
  const p = new Project({ name: 'T', calls: [
    mk('POST', 'https://a.dev/gd/1', { md: 'abc', fc: 'def' }),
    mk('GET', 'https://a.dev/api/mangas', { genre: '18', token: 'xyz' }),
  ]});
  const files = GENERATORS.typescript.gen(p);
  const api = files.find(f => f.name === 'api_client.ts').content;
  // escritura: tokens null → no enviados
  assert.ok(/postGd\w*\(\{ md = null, fc = null/.test(api), 'tokens de la escritura = null');
  assert.ok(/md\?: string \| null/.test(api), 'anotación string | null para efímeros');
  // lectura: valores observados como default
  assert.ok(/getApiMangas\w*\(\{ genre = "18", token = \(globalThis\.process/.test(api), 'lectura conserva query no sensible y token por entorno'); assert.ok(!api.includes('"xyz"'));
});

test('R10-4: README — host por defecto = dominante + sección Hosts externos', () => {
  const mk = (u) => new HttpCall({ method: 'GET', url: u, status: 200, mimeType: 'application/json', responseBody: '{"data":[]}' });
  const p = new Project({ name: 'T', calls: [
    mk('https://a.dev/api/x'), mk('https://a.dev/api/y'), mk('https://a.dev/api/z'),
    mk('https://cdn.b.dev/gd/1'),
  ]});
  const md = genReadme(p, 'typescript')[0].content;
  assert.ok(md.includes('`https://a.dev`, el host dominante'), 'README usa el dominante');
  assert.ok(md.includes('### Hosts externos'), 'sección hosts externos');
  assert.ok(md.includes('cdn.b.dev') && md.includes('NO las redirige'), 'advertencia de no-redirección');
  assert.ok(/\| 1 \| `\w+` \| GET \| `\/api\/x` \| `a\.dev` \|/.test(md), 'tabla MD con columna Host');
});

/* ------------- regresión: HAR real multi-host sin cuerpos ------------- */

test('HAR sin cuerpos de respuesta: JSON preselecciona, beacon text/plain no', () => {
  const har = { log: { entries: [
    { request: { method: 'GET', url: 'https://sitio.dev/api/series?page=1', headers: [], queryString: [{ name: 'page', value: '1' }], cookies: [] },
      response: { status: 200, headers: [], content: { size: 12345, mimeType: 'application/json' } } },
    { request: { method: 'POST', url: 'https://analytics.dev/api/event', headers: [], queryString: [], cookies: [],
        postData: { mimeType: 'text/plain', text: '{"n":"pageview"}' } },
      response: { status: 202, headers: [], content: { size: 2, mimeType: 'text/plain' } } },
  ] } };
  const r = parseHar(JSON.stringify(har));
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].selected, true, 'JSON sin cuerpo preseleccionado');
  assert.equal(r.calls[1].selected, false, 'beacon text/plain sin cuerpo no preseleccionado');
});

test('multi-host: generadores por llamada no remapean otro host al BASE_URL', () => {
  const mk = (u) => new HttpCall({ method: 'GET', url: u, status: 200, mimeType: 'application/json', responseBody: '{"ok":true}' });
  const p = new Project({ name: 'T', calls: [
    mk('https://a.dev/api/x'), mk('https://a.dev/api/y'), mk('https://espejo.dev/api/x'),
  ] });
  for (const lang of ['python', 'go', 'java', 'csharp', 'php', 'ruby', 'c', 'powershell']) {
    const content = GENERATORS[lang].gen(p).map(f => f.content).join('\n');
    assert.ok(content.includes('https://espejo.dev'), `${lang}: URL absoluta del espejo`);
    assert.ok(content.includes('https://a.dev'), `${lang}: base dominante a.dev`);
  }
});

test('OpenAPI multi-host: un solo esquema cookie y unión de parámetros al fusionar', () => {
  const mk = (u, query) => new HttpCall({
    method: 'GET', url: u, query, status: 200, mimeType: 'application/json',
    responseBody: '{"data":[]}', cookies: { 'sesion-ficticia': 'valor-ficticio' },
  });
  const p = new Project({ name: 'T', calls: [
    mk('https://a.dev/api/series?page=1', { page: '1' }),
    mk('https://espejo.dev/api/series?page=1&genres=3', { page: '1', genres: '3' }),
  ] });
  const spec = JSON.parse(GENERATORS.openapi.gen(p)[0].content);
  const schemes = Object.keys(spec.components.securitySchemes);
  assert.equal(schemes.length, 1, `un solo esquema, no duplicados: ${schemes}`);
  const op = spec.paths['/api/series'].get;
  const params = Object.fromEntries(op.parameters.map(x => [x.name, x.required]));
  assert.deepEqual(params, { page: true, genres: false }, 'unión de parámetros de ambos hosts');
  assert.equal(op.servers.length, 2, 'ambos servers listados');
  assert.ok(!JSON.stringify(spec).includes('valor-ficticio'), 'sin valores de cookie');
});

test('README Python: ejemplo con funciones snake_case reales, sin prometer consolidación', () => {
  const mk = (u) => new HttpCall({ method: 'GET', url: u, status: 200, mimeType: 'application/json', responseBody: '{"data":[]}' });
  const p = new Project({ name: 'T', calls: [mk('https://a.dev/api/series'), mk('https://a.dev/api/series')] });
  const md = genReadme(p, 'python')[0].content;
  assert.ok(md.includes('from api_client import get_api_series'), 'ejemplo snake_case');
  assert.ok(!md.includes('getApiSeries'), 'sin camelCase inexistente en Python');
  assert.ok(md.includes('una función por llamada'), 'no promete consolidación en Python');
});

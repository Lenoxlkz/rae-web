import { pascal } from './codegen.js';

// Plantillas de las herramientas de verificación que el generador TS añade
// al bundle: check_fixture.ts (contratos vs respuestas reales) y
// client_behavior.test.ts (comportamiento con fetch simulado, punto 1 del
// análisis de revisión 4). Se emiten con la lista real de operaciones.

/**
 * check_fixture.ts: valida una respuesta REAL (fixture JSON guardado o
 * petición en vivo) contra el SHAPE de cada operación y reporta además los
 * campos tipados unknown que llegaron CON valor — la señal de que conviene
 * recapturar el tráfico para estrechar el contrato.
 */
function genCheckFixtureTs(opMeta, host) {
  const cases = opMeta
    .filter(m => m.shape && m.shapeConst)
    .map(m => {
      // R9: la clave lleva el host; el verificador muestra el path SIN host
      // (la función del cliente ya apunta al host correcto por operación).
      const sp = m.key.indexOf(' ');
      let rest = m.key.slice(sp + 1);
      const hm = rest.match(/^(https?:\/\/[^\/]+)/);
      if (hm) rest = rest.slice(hm[1].length);
      return `  { fn: ${JSON.stringify(m.fn)}, method: ${JSON.stringify(m.key.split(' ')[0])}, path: ${JSON.stringify(rest)}, shape: ${m.shapeConst} }`;
    });
  return `/**
 * Verificación de contratos contra respuestas reales.
 *
 *   npx tsx check_fixture.ts                    # pide cada GET en vivo
 *   npx tsx check_fixture.ts fixtures/*.json    # valida fixtures guardados
 *
 * Un fixture es un JSON con { "fn": "getApiMangas", "body": {...} } o
 * directamente el cuerpo de la respuesta (se identifica por orden).
 * Sin red: guarda respuestas reales con curl durante una sesión en staging
 * y valídalas aquí antes de confiar en los tipos.
 *
 * Sale con exit 0 si todos los contratos cuadran; exit 1 si algún campo
 * REQUERIDO falta o tiene tipo incompatible, si un unknown llega con valor
 * (--strict-unknown), o si una verificación EN VIVO falla o no obtiene
 * respuesta: un fallo de red nunca se oculta como éxito.
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { validate, type Shape } from "./api_client.js";
import { ${opMeta.filter(m => m.shape).map(m => m.shapeConst).join(', ')} } from "./api_client.js";

const OPS = [
${cases.join(',\n')}
];

interface Report { fn: string; issues: string[]; unknownWithValue: string[] }

/** Recorre el shape y anota los campos tipados unknown que llegaron con valor. */
function unknownWithValue(body: unknown, shape: Shape, path: string, out: string[]): void {
  if (shape === null || shape === undefined) return;
  if (typeof shape !== "object" || Array.isArray(shape)) return;
  if ("__opt" in shape) {
    if (shape.__opt === null && body !== undefined && body !== null) out.push(\`\${path} (llegó \${typeof body}: \${JSON.stringify(body).slice(0, 60)})\`);
    else if (shape.__opt !== null) unknownWithValue(body, shape.__opt, path, out);
    return;
  }
  if ("__array" in shape) {
    if (Array.isArray(body) && shape.__array) body.forEach((item, i) => unknownWithValue(item, shape.__array!, \`\${path}[\${i}]\`, out));
    return;
  }
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    for (const [k, sub] of Object.entries(shape)) {
      if (k === "__empty_object") continue;
      if (k in body) unknownWithValue((body as Record<string, unknown>)[k], sub, \`\${path}.\${k}\`, out);
    }
  }
}

function checkOne(fn: string, body: unknown): Report {
  const op = OPS.find(o => o.fn === fn);
  const issues: string[] = [];
  const unknown: string[] = [];
  if (!op) return { fn, issues: [\`operación desconocida: \${fn}\`], unknownWithValue: [] };
  validate(body, op.shape, "$", issues);
  unknownWithValue(body, op.shape, "$", unknown);
  return { fn, issues, unknownWithValue: unknown };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const strictUnknown = args.includes("--strict-unknown");
  const files = args.filter(a => !a.startsWith("--"));
  const reports: Report[] = [];
  let bad = 0;

  if (files.length) {
    for (const f of files) {
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(f, "utf-8")); } catch (err) {
        console.error(\`FAIL \${f}: JSON ilegible (\${(err as Error).message})\`);
        process.exitCode = 1;
        continue;
      }
      const fn = parsed && typeof parsed === "object" && "fn" in parsed && typeof (parsed as { fn: unknown }).fn === "string"
        ? (parsed as { fn: string }).fn
        : OPS[reports.length % OPS.length].fn; // sin "fn": por orden
      const body = parsed && typeof parsed === "object" && "body" in parsed ? (parsed as { body: unknown }).body : parsed;
      reports.push(checkOne(fn, body));
    }
  } else {
    // en vivo: solo GET (nunca escrituras desde una herramienta de verificación)
    const reads = OPS.filter(o => o.method === "GET" || o.method === "HEAD");
    if (!reads.length) { console.log("sin operaciones de lectura para verificar"); return; }
    const { setBaseUrl, ${opMeta.filter(m => m.shape).map(m => m.fn).join(', ')} } = await import("./api_client.js");
    // apunta a staging/local sin tocar código, igual que el demo
    if (process.env.RAE_BASE_URL) setBaseUrl(process.env.RAE_BASE_URL);
    const call: Record<string, () => Promise<unknown>> = {
      ${opMeta.filter(m => m.shape).map(m => `${JSON.stringify(m.fn)}: () => ${m.fn}()`).join(',\n      ')}
    };
    for (const op of reads) {
      // R8: los errores de la petición NO se tragan: una verificación en vivo
      // fallida es un fallo del reporte (exit 1), no un WARN que sale en 0.
      let body: unknown;
      try {
        body = call[op.fn] ? await call[op.fn]() : undefined;
      } catch (err) {
        const msg = err instanceof Error ? \`\${err.name}: \${err.message}\` : String(err);
        console.log(\`FAIL \${op.fn}\`);
        console.log(\`     en vivo: \${msg}\`);
        bad++;
        continue;
      }
      if (body === null || body === undefined) {
        console.log(\`FAIL \${op.fn}\`);
        console.log(\`     en vivo: sin respuesta\`);
        bad++;
        continue;
      }
      reports.push(checkOne(op.fn, body));
    }
  }

  for (const r of reports) {
    if (r.issues.length) {
      bad++;
      console.log(\`FAIL \${r.fn}\`);
      for (const i of r.issues.slice(0, 5)) console.log(\`     \${i}\`);
    } else if (r.unknownWithValue.length) {
      if (strictUnknown) bad++;
      console.log(\`\${strictUnknown ? "FAIL" : "WARN"} \${r.fn}: \${r.unknownWithValue.length} campo(s) unknown con valor\`);
      for (const u of r.unknownWithValue.slice(0, 5)) console.log(\`     \${u}\`);
      if (!strictUnknown) console.log("     (recaptura el tráfico para tiparlos; --strict-unknown para tratarlo como error)");
    } else {
      console.log(\`OK   \${r.fn}\`);
    }
  }
  if (bad) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
`;
}

/**
 * client_behavior.test.ts: suite de comportamiento del transporte con fetch
 * simulado — cero red, corre con "npm test". Cubre lo que el typecheck no
 * puede ver (punto 1 del análisis): éxito JSON, cuerpo vacío, error HTTP,
 * timeout durante la LECTURA, cancelación del usuario, reintentos y valores
 * opcionales unknown presentes/ausentes/nulos.
 */
function genBehaviorTestTs(opMeta) {
  const sample = opMeta.find(m => m.shape && m.shapeConst);
  const shapeConst = sample ? sample.shapeConst : 'null';
  const sampleShape = sample ? JSON.stringify(sample.shape) : 'null';
  // operación de escritura para probar el flag global: la primera con cuerpo
  // (POST/PUT/PATCH/DELETE). Su primer arg observado sirve de llamada válida.
  const writeOp = opMeta.find(m => /^(POST|PUT|PATCH|DELETE) /.test(m.key));
  const writeFn = writeOp ? writeOp.fn : null;
  // muestra de llamada a la writeFn: defaults observados ({}) o con marcador
  // R9: camelize el nombre del param como hace el método generado (gd_id → gdId)
  const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  const writeCall = writeOp && writeOp.pp && writeOp.pp.length
    ? `{ ${camel(writeOp.pp[0].name)}: "test" }`
    : '{}';
  // ruta plantilla de la writeOp para el test del flag global
  // R9: la clave de operations() lleva el host; el guard error del cliente
  // usa "METHOD /path" (sin host), que es lo que this.request reporta.
  const _wk = writeOp ? writeOp.key : 'POST /api/x';
  const _wsp = _wk.indexOf(' ');
  const _wrest = _wk.slice(_wsp + 1);
  const _wm = _wrest.match(/^(https?:\/\/[^\/]+)/);
  const writeMethod = _wk.slice(0, _wsp);
  const writePathRaw = _wm ? _wrest.slice(_wm[1].length) : _wrest;
  return `/**
 * Suite de comportamiento del cliente generado — fetch simulado, sin red.
 *
 *   npm test        (tsx --test client_behavior.test.ts)
 *
 * Cubre: éxito JSON, cuerpo vacío (204), error HTTP tipado, timeout durante
 * la lectura del cuerpo, cancelación (AbortSignal), reintentos con backoff,
 * JSON malformado, los campos unknown presente/ausente/null y la guarda de
 * escrituras: POST sin confirmar no toca la red, confirmado sí, el flag
 * global setConfirmWrites() y su independencia de las instancias, y el
 * bloqueo de PUT/PATCH/DELETE.
 * Si un día se regenera el cliente con otro contrato, esta suite sigue
 * pasando: usa SHAPE reales importadas del propio cliente.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ApiClient, ApiError, ApiParseError, ApiTimeoutError, ApiValidationError, ApiWriteGuardError, createApiClient, setBaseUrl, setConfirmWrites,${writeFn ? ` ${writeFn},` : ''} validate, ${shapeConst}, type Shape } from "./api_client.js";

// respuesta válida según el contrato real de ${sample ? sample.fn : '—'}: sirve
// como canario de que el SHAPE exportado y el validador siguen casando.
const CANARY = ${sample ? JSON.stringify(canaryFromShape(sample.shape), null, 2) : 'null'};

function mkClient(fetchImpl: typeof fetch, opts: Record<string, unknown> = {}): ApiClient {
  return new ApiClient({ baseUrl: "http://api.test", fetchImpl, ...opts });
}
function okJson(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
}
const asFetch = (impl: (url: URL, init?: RequestInit) => Promise<Response>): typeof fetch =>
  ((input: RequestInfo | URL, init?: RequestInit) => impl(new URL(String(input)), init)) as unknown as typeof fetch;

test("éxito JSON: valida contra el SHAPE real y devuelve el cuerpo", async () => {
  if (CANARY === null) return;
  const api = mkClient(asFetch(async () => okJson(CANARY)) as typeof fetch);
  const out = await api.request("GET", "/api/x", ${shapeConst}, {});
  assert.deepEqual(JSON.parse(JSON.stringify(out)), CANARY);
});

test("cuerpo vacío 204 → null (sin intentar parsear)", async () => {
  const api = mkClient(asFetch(async () => new Response(null, { status: 204 })) as typeof fetch);
  const out = await api.request<null>("GET", "/api/x", ${shapeConst}, {});
  assert.equal(out, null);
});

test("error HTTP: ApiError con status, path y detalle truncado", async () => {
  const api = mkClient(asFetch(async () => new Response("nope", { status: 404, headers: { "x-request-id": "req-1" } })) as typeof fetch, { retries: 0 });
  await assert.rejects(
    api.request("GET", "/api/x", null, {}),
    (e: unknown) => e instanceof ApiError && e.status === 404 && /api\\/x/.test(e.path) && e.requestId === "req-1",
  );
});

test("timeout durante la LECTURA del cuerpo → ApiTimeoutError (no un hang)", async () => {
  const api = mkClient(asFetch(async () => new Response(
    new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"data":')); /* nunca cierra */ },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )) as typeof fetch, { timeoutMs: 250, retries: 0 });
  const t0 = Date.now();
  await assert.rejects(
    api.request("GET", "/api/x", null, {}),
    (e: unknown) => e instanceof ApiTimeoutError && Date.now() - t0 >= 200,
  );
});

test("cancelación del usuario: el error original se propaga sin reinterpretar", async () => {
  const ac = new AbortController();
  const api = mkClient(asFetch((_u, init) => new Promise<Response>((_res, rej) => {
    (init?.signal as AbortSignal).addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
  })) as typeof fetch, { timeoutMs: 5_000, retries: 0 });
  const p = api.request("GET", "/api/x", null, { signal: ac.signal });
  ac.abort();
  await assert.rejects(p, (e: unknown) => (e as Error).name === "AbortError");
});

test("reintentos: 502 → 200 en el 2.º intento con backoff (GET idempotente)", async () => {
  let calls = 0;
  const api = mkClient(asFetch(async () => {
    calls++;
    return calls === 1 ? new Response("bad gateway", { status: 502 }) : okJson(CANARY);
  }) as typeof fetch, { retries: 2 });
  const out = await api.request("GET", "/api/x", ${shapeConst}, {});
  assert.equal(calls, 2);
  assert.ok(out, "segundo intento con cuerpo válido");
});

test("sin reintentos en POST (no idempotente) aunque sea 502", async () => {
  let calls = 0;
  // confirmWrites: la guarda de escrituras bloquearía el POST antes de la red
  const api = mkClient(asFetch(async () => { calls++; return new Response("bad", { status: 502 }); }) as typeof fetch, { retries: 2, confirmWrites: true });
  await assert.rejects(api.request("POST", "/api/x", null, { method: "POST", body: "{}" }), (e: unknown) => (e as ApiError).status === 502);
  assert.equal(calls, 1);
});

test("JSON malformado con content-type json → ApiParseError", async () => {
  const api = mkClient(asFetch(async () => new Response("{no-es-json", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch, { retries: 0 });
  await assert.rejects(api.request("GET", "/api/x", ${shapeConst}, {}), (e: unknown) => e instanceof ApiParseError);
});

test("campos unknown: presente / ausente / null pasan; requerido ausente falla", async () => {
  const shape = ${sampleShape} as Shape;
  if (CANARY === null) return;
  // localiza la ruta del primer campo __opt:null (unknown) del contrato
  const findUnknownPath = (sh: Shape, prefix: string[] = []): string[] | null => {
    if (!sh || typeof sh !== "object" || Array.isArray(sh) || "__array" in sh || "__empty_object" in sh) return null;
    if ("__opt" in sh) return sh.__opt === null ? prefix : findUnknownPath(sh.__opt, prefix);
    for (const [k, sub] of Object.entries(sh)) {
      const hit = findUnknownPath(sub, [...prefix, k]);
      if (hit) return hit;
    }
    return null;
  };
  const path = findUnknownPath(shape);
  if (!path) return; // este contrato no tiene campos unknown: nada que probar aquí
  const get = (obj: unknown, p: string[]): unknown =>
    p.reduce<unknown>((acc, k) => (acc as Record<string, unknown> | undefined)?.[k], obj);
  const set = (obj: unknown, p: string[], v: unknown): unknown => {
    if (!p.length) return v;
    const [head, ...rest] = p;
    const src = (obj ?? {}) as Record<string, unknown>;
    return { ...src, [head]: set(src[head], rest, v) };
  };
  const canary = CANARY as unknown;
  for (const v of ["Fulano", null]) {
    const issues: string[] = [];
    validate(set(canary, path, v), shape, "$", issues);
    assert.deepEqual(issues, [], \`unknown=\${JSON.stringify(v)} en \${path.join(".")} debe validar\`);
  }
  const issuesAbsent: string[] = [];
  validate(canary, shape, "$", issuesAbsent); // ausente por construcción
  assert.deepEqual(issuesAbsent, [], "canario base valida");
});

test("requerido ausente → ApiValidationError (el validador sigue protegiendo)", async () => {
  if (CANARY === null) return;
  const shape = ${sampleShape} as Shape;
  const firstKey = Object.keys(shape as Record<string, unknown>)[0];
  const canary = { ...(CANARY as Record<string, unknown>) };
  delete canary[firstKey];
  const issues: string[] = [];
  validate(canary, shape, "$", issues);
  assert.ok(issues.length > 0, \`borrar \${firstKey} debe producir issues\`);
});

test("guarda de escrituras: POST sin confirmar lanza ApiWriteGuardError y NO llama a fetch", async () => {
  let calls = 0;
  const impl = asFetch(async () => { calls++; return okJson(CANARY ?? {}); }) as typeof fetch;
  const api = mkClient(impl); // sin confirmWrites: false por defecto
  await assert.rejects(
    api.request("POST", "/api/x", null, { body: "{}" }),
    (e: unknown) => e instanceof ApiWriteGuardError && /POST \\/api\\/x/.test(String((e as ApiWriteGuardError).operation)),
  );
  assert.equal(calls, 0, "la guarda se lanza ANTES de tocar la red: fetch no debe ejecutarse");
});

test("guarda de escrituras: con confirmWrites: true el POST se ejecuta", async () => {
  let calls = 0;
  const impl = asFetch(async () => { calls++; return new Response(null, { status: 204 }); }) as typeof fetch;
  const api = mkClient(impl, { confirmWrites: true });
  const out = await api.request<null>("POST", "/api/x", null, { body: "{}" });
  assert.equal(out, null);
  assert.equal(calls, 1, "con la confirmación activa el POST llega a la red");
});

// ---- guarda de escrituras: flag GLOBAL (funciones exportadas) e INSTANCIA ----
// Las funciones exportadas usan un cliente por defecto que captura globalThis.fetch
// al crearse; se fuerza su recreación con una baseUrl distinta en cada prueba y se
// restaura todo el estado global al terminar (el resto de la suite no se contamina).
let urlSeq = 0;
async function conEstadoGlobal(fn: (calls: { n: number }) => Promise<void>, respuesta: () => Response = () => new Response(null, { status: 204 })): Promise<void> {
  const fetchOriginal = globalThis.fetch;
  const calls = { n: 0 };
  globalThis.fetch = (async () => { calls.n++; return respuesta(); }) as unknown as typeof fetch;
  setBaseUrl(\`http://global-\${++urlSeq}.test\`);
  setConfirmWrites(false);
  try {
    await fn(calls);
  } finally {
    setConfirmWrites(false);
    globalThis.fetch = fetchOriginal;
  }
}

test("flag global: ${writeFn}() sin setConfirmWrites lanza ApiWriteGuardError y NO llama a fetch", async () => {
  await conEstadoGlobal(async (calls) => {
    await assert.rejects(() => ${writeFn}(${writeCall}), (e: unknown) => e instanceof ApiWriteGuardError);
    assert.equal(calls.n, 0, "la guarda actúa antes de la red");
  });
});

test("flag global: setConfirmWrites(true) habilita el POST y setConfirmWrites(false) lo vuelve a bloquear", async () => {
  await conEstadoGlobal(async (calls) => {
    setConfirmWrites(true);
    assert.equal(await ${writeFn}(${writeCall}), null);
    assert.equal(calls.n, 1, "confirmado: el POST llega a la red");
    setConfirmWrites(false);
    await assert.rejects(() => ${writeFn}(${writeCall}), ApiWriteGuardError);
    assert.equal(calls.n, 1, "desactivado de nuevo: no hay una segunda llamada");
  });
});

test("independencia: el flag global NO habilita una instancia creada sin confirmWrites", async () => {
  await conEstadoGlobal(async (calls) => {
    setConfirmWrites(true);
    const instancia = createApiClient({ baseUrl: "http://instancia.test" }); // sin confirmWrites
    await assert.rejects(() => instancia.request("POST", "/api/x", null, { body: "{}" }), ApiWriteGuardError);
    assert.equal(calls.n, 0, "la instancia sigue bloqueada aunque el global esté activo");
  });
});

test("independencia: una instancia con confirmWrites: true escribe aunque el flag global esté desactivado", async () => {
  await conEstadoGlobal(async (calls) => {
    // global desactivado (por defecto en conEstadoGlobal)
    const instancia = createApiClient({ baseUrl: "http://instancia.test", confirmWrites: true });
    assert.equal(await instancia.request<null>("POST", "/api/x", null, { body: "{}" }), null);
    assert.equal(calls.n, 1, "la instancia confirmada escribe");
    await assert.rejects(() => ${writeFn}(${writeCall}), ApiWriteGuardError); // y el global sigue bloqueado
    assert.equal(calls.n, 1, "el global no se habilitó por efecto de la instancia");
  });
});

test("la guarda no afecta a las lecturas: GET pasa sin confirmWrites (global ni instancia)", async () => {
  await conEstadoGlobal(async (calls) => {
    const instancia = createApiClient({ baseUrl: "http://instancia.test", fetchImpl: asFetch(async () => { calls.n++; return okJson({}); }) });
    await instancia.request("GET", "/api/x", null, {});
    assert.equal(calls.n, 1, "GET llega a la red sin confirmación");
  });
});

test("guarda: PUT, PATCH y DELETE también se bloquean antes de tocar la red", async () => {
  let calls = 0;
  const api = mkClient(asFetch(async () => { calls++; return okJson({}); }) as typeof fetch);
  for (const metodo of ["PUT", "PATCH", "DELETE"] as const) {
    await assert.rejects(() => api.request(metodo, "/api/x", null, { body: "{}" }), ApiWriteGuardError, \`\${metodo} debe bloquearse\`);
  }
  assert.equal(calls, 0);
});
`;
}

/**
 * Construye un cuerpo que satisface el shape (para el canario de la suite):
 * campos requeridos con valores plausibles, opcionales ausentes, unknown
 * ausentes, arrays con 1 elemento, __empty_object → {}.
 */
function canaryFromShape(shape, depth = 0) {
  if (shape === null || shape === undefined) return null;
  if (typeof shape === 'string') {
    if (shape === 'string') return 'canary';
    if (shape === 'number') return 1;
    if (shape === 'boolean') return true;
    return 'canary';
  }
  if (Array.isArray(shape)) return 'canary';
  if ('__array' in shape) {
    return shape.__array === null ? [] : [canaryFromShape(shape.__array, depth + 1)];
  }
  if ('__opt' in shape) return undefined; // ausente
  if ('__empty_object' in shape) return {};
  if (depth > 8) return {};
  const out = {};
  for (const [k, v] of Object.entries(shape)) out[k] = canaryFromShape(v, depth + 1);
  return out;
}

/**
 * check_fixture.mjs: misma herramienta que la versión TS, para el bundle
 * JavaScript (valida fixtures reales contra SHAPE + reporta unknown con
 * valor; en vivo solo GET). Corre directo con node, sin compilar.
 */
function genCheckFixtureMjs(opMeta) {
  const cases = opMeta
    .filter(m => m.shape)
    .map(m => `  { fn: ${JSON.stringify(m.fn)}, method: ${JSON.stringify(m.key.split(' ')[0])}, shape: SHAPE_${pascal(m.fn)} }`);
  return `/**
 * Verificación de contratos contra respuestas reales (versión JavaScript).
 *
 *   node check_fixture.mjs                    # pide cada GET en vivo
 *   node check_fixture.mjs fixtures/*.json    # valida fixtures guardados
 *
 * Sale con exit 0 si todos los contratos cuadran; exit 1 si un campo
 * REQUERIDO falta o tiene tipo incompatible (los unknown con valor son
 * WARN; --strict-unknown los convierte en error).
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { createApiClient, validate, ${opMeta.filter(m => m.shape).map(m => 'SHAPE_' + pascal(m.fn)).join(', ')} } from "./api_client.mjs";

const OPS = [
${cases.join(',\n')}
];

function unknownWithValue(body, shape, path, out) {
  if (shape === null || shape === undefined) return;
  if (typeof shape !== "object" || Array.isArray(shape)) return;
  if ("__opt" in shape) {
    if (shape.__opt === null && body !== undefined && body !== null) out.push(\`\${path} (llegó \${typeof body}: \${JSON.stringify(body).slice(0, 60)})\`);
    else if (shape.__opt !== null) unknownWithValue(body, shape.__opt, path, out);
    return;
  }
  if ("__array" in shape) {
    if (Array.isArray(body) && shape.__array) body.forEach((item, i) => unknownWithValue(item, shape.__array, \`\${path}[\${i}]\`, out));
    return;
  }
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    for (const [k, sub] of Object.entries(shape)) {
      if (k === "__empty_object") continue;
      if (k in body) unknownWithValue(body[k], sub, \`\${path}.\${k}\`, out);
    }
  }
}

function checkOne(fn, body) {
  const op = OPS.find(o => o.fn === fn);
  const issues = [];
  const unknown = [];
  if (!op) return { fn, issues: [\`operación desconocida: \${fn}\`], unknownWithValue: [] };
  validate(body, op.shape, "$", issues);
  unknownWithValue(body, op.shape, "$", unknown);
  return { fn, issues, unknownWithValue: unknown };
}

const args = process.argv.slice(2);
const strictUnknown = args.includes("--strict-unknown");
const files = args.filter(a => !a.startsWith("--"));
const reports = [];
let bad = 0;

if (files.length) {
  for (const f of files) {
    let parsed;
    try { parsed = JSON.parse(readFileSync(f, "utf-8")); } catch (err) {
      console.error(\`FAIL \${f}: JSON ilegible (\${err.message})\`);
      process.exitCode = 1;
      continue;
    }
    const fn = parsed && typeof parsed === "object" && typeof parsed.fn === "string"
      ? parsed.fn
      : OPS[reports.length % OPS.length].fn;
    const body = parsed && typeof parsed === "object" && "body" in parsed ? parsed.body : parsed;
    reports.push(checkOne(fn, body));
  }
} else {
  const reads = OPS.filter(o => o.method === "GET" || o.method === "HEAD");
  if (!reads.length) { console.log("sin operaciones de lectura para verificar"); process.exit(0); }
  const { setBaseUrl, ${opMeta.filter(m => m.shape).map(m => m.fn).join(', ')} } = await import("./api_client.mjs");
  // apunta a staging/local sin tocar código, igual que el demo
  if (process.env.RAE_BASE_URL) setBaseUrl(process.env.RAE_BASE_URL);
  const call = {
    ${opMeta.filter(m => m.shape).map(m => `${JSON.stringify(m.fn)}: () => ${m.fn}()`).join(',\n    ')}
  };
  for (const op of reads) {
    // R8: los errores de la petición NO se tragan: una verificación en vivo
    // fallida es un fallo del reporte (exit 1), no un WARN que sale en 0.
    let body;
    try {
      body = call[op.fn] ? await call[op.fn]() : undefined;
    } catch (err) {
      const msg = err instanceof Error ? \`\${err.name}: \${err.message}\` : String(err);
      console.log(\`FAIL \${op.fn}\`);
      console.log(\`     en vivo: \${msg}\`);
      bad++;
      continue;
    }
    if (body === null || body === undefined) {
      console.log(\`FAIL \${op.fn}\`);
      console.log(\`     en vivo: sin respuesta\`);
      bad++;
      continue;
    }
    reports.push(checkOne(op.fn, body));
  }
}

for (const r of reports) {
  if (r.issues.length) {
    bad++;
    console.log(\`FAIL \${r.fn}\`);
    for (const i of r.issues.slice(0, 5)) console.log(\`     \${i}\`);
  } else if (r.unknownWithValue.length) {
    if (strictUnknown) bad++;
    console.log(\`\${strictUnknown ? "FAIL" : "WARN"} \${r.fn}: \${r.unknownWithValue.length} campo(s) unknown con valor\`);
    for (const u of r.unknownWithValue.slice(0, 5)) console.log(\`     \${u}\`);
    if (!strictUnknown) console.log("     (recaptura el tráfico para tiparlos; --strict-unknown para tratarlo como error)");
  } else {
    console.log(\`OK   \${r.fn}\`);
  }
}
if (bad) process.exitCode = 1;
`;
}

export { genCheckFixtureTs, genBehaviorTestTs, genCheckFixtureMjs, canaryFromShape };

/**
 * rae-web · codegen.js
 * Generadores de clientes API deterministas (sin IA) a partir de las llamadas curadas.
 * Convenciones heredadas de reverse-api-engineer: credenciales incrustadas,
 * una función por endpoint, ejemplo ejecutable, README.
 *
 * Cada generador recibe un Project y devuelve archivos {name, language, content}.
 *
 * Contrato común de los clientes generados (preparados para producción):
 *  - Parámetros: los valores observados (query, segmentos variables de ruta y
 *    cuerpo plano) son valores POR DEFECTO de cada función en Python/JS/TS;
 *    se sobrescriben al llamar. Los demás lenguajes replican la llamada literal.
 *  - Respuestas sin cuerpo (204/205/304) se resuelven a None/null/undefined
 *    sin intentar leer el cuerpo.
 *  - Content-Type: application/json garantizado cuando el cuerpo es JSON.
 *  - Errores HTTP con estado, ruta afectada y cuerpo de la respuesta del servidor.
 *  - Nombres de función únicos (sufijo _2, _3… si colisionan).
 */
import { s, safeName } from './model.js';

/* ------------------------------------------------------------------ */
/* Utilidades compartidas                                             */
/* ------------------------------------------------------------------ */

/** Headers de la llamada sin los volátiles (los que cambian en cada petición). */
const VOLATILE_HEADERS = new Set(['cookie', 'set-cookie', 'content-length', 'host',
  'connection', 'accept-encoding', ':authority', ':method', ':path', ':scheme']);

/** Palabras reservadas en alguno de los lenguajes generados. */
const RESERVED_WORDS = new Set(['delete', 'export', 'import', 'function', 'class',
  'return', 'if', 'else', 'new', 'var', 'let', 'const', 'default', 'typeof', 'void',
  'in', 'of', 'for', 'while', 'switch', 'case', 'break', 'continue', 'throw', 'try',
  'catch', 'finally', 'do', 'with', 'this', 'super', 'extends', 'implements',
  'interface', 'enum', 'public', 'private', 'protected', 'static', 'package',
  'yield', 'await', 'async', 'true', 'false', 'null', 'undefined', 'def', 'lambda',
  'pass', 'none', 'not', 'and', 'or', 'is', 'global', 'nonlocal', 'assert', 'del',
  'elif', 'except', 'raise', 'end', 'require', 'select', 'from', 'where', 'eval',
  'arguments', 'debugger', 'instanceof', 'namespace', 'use', 'echo', 'empty',
  'isset', 'unset', 'list', 'array', 'print', 'include', 'request', 'json',
  'requests', 'quote', 'urlencode', 'payload', 'min', 'max']);

function stableHeaders(call) {
  const out = {};
  for (const [k, v] of Object.entries(call.headers || {})) {
    if (!VOLATILE_HEADERS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/** Headers estables + Content-Type garantizado cuando el cuerpo es JSON. */
function headersWithBodyType(call) {
  const hs = { ...stableHeaders(call) };
  const body = call.requestBody;
  const isJson = body && (call.requestBodyType === 'json' || tryParseJson(body) !== null);
  const hasCt = Object.keys(hs).some(k => k.toLowerCase() === 'content-type');
  if (isJson && !hasCt) hs['Content-Type'] = 'application/json';
  return hs;
}

/** Nombre base de función para un endpoint curado. */
function fnName(call) {
  let id = safeName(call.endpointName || call.defaultEndpointName);
  // quitar sufijos de segmentos variables: get_users_42 → get_users,
  // post_lang_es → post_lang (eslugs van como parámetro)
  const pp = pathParams(call);
  for (const p of pp) {
    const re = new RegExp(`_${escapeRe(p.value)}$`);
    id = id.replace(re, '');
  }
  id = id.replace(/_\d+$/, '');
  if (RESERVED_WORDS.has(id.toLowerCase())) id = 'fn_' + id;
  return id || 'call';
}

/** Nombres de función únicos para toda la lista (sufijo _2, _3… si colisionan). */
function fnNames(calls) {
  const used = new Set();
  const map = new Map();
  for (const c of calls) {
    const base = fnName(c);
    let name = base;
    let n = 2;
    while (used.has(name)) name = `${base}_${n++}`;
    used.add(name);
    map.set(c.id, name);
  }
  return map;
}

/** Nombres de argumento únicos y seguros para un conjunto de claves. */
function argMapper(keys) {
  const used = new Set();
  const map = new Map();
  for (const k of keys) {
    let a = safeName(k);
    if (RESERVED_WORDS.has(a.toLowerCase())) a = 'arg_' + a;
    let base = a;
    let n = 2;
    while (used.has(a)) a = `${base}_${n++}`;
    used.add(a);
    map.set(k, a);
  }
  return map;
}

/** camelCase / PascalCase a partir de snake_case. */
function camel(t) { return s(t).replace(/_+(.)/g, (_, c) => c.toUpperCase()); }
function pascal(t) { const c = camel(t); return c.charAt(0).toUpperCase() + c.slice(1); }

/** Llamada de ejemplo para el main(): prefiere un GET con respuesta JSON. */
function demoCall(calls) {
  return calls.find(c => c.method === 'GET' && (c.mimeType || '').includes('json')) ||
    calls.find(c => (c.mimeType || '').includes('json')) || calls[0];
}

/** Camino (path) de la URL. */
function urlPath(call) {
  try { return new URL(call.url).pathname; } catch { return call.path; }
}

/** Dominio. */
function urlHost(call) {
  try { return new URL(call.url).origin; } catch { return ''; }
}

/** Singular simple para nombrar parámetros de ruta (users → user). */
function singular(word) {
  if (word.length > 3 && /s$/.test(word) && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * Segmentos variables de ruta: los numéricos/UUID (userId) y los slugs de
 * texto que claramente son VALORES, no nombres de recurso. Se exponen como
 * parámetros con el valor observado por defecto.
 *
 * Un segmento es slug solo si:
 *  - tiene guiones (one-piece, mi-pagina-2) — señal fuerte de valor, o
 *  - sigue a lang/language/locale y parece código de idioma (es, en, pt-BR), o
 *  - sigue a un segmento "portador de valor" (genre, category, type, …).
 * Los nombres de recurso (products, users) NUNCA son slugs.
 */
const VALUE_BEARING = new Set(['genre', 'genres', 'lang', 'language', 'locale',
  'category', 'categories', 'cat', 'type', 'types', 'kind', 'status', 'sort',
  'order', 'tag', 'tags', 'country', 'region', 'city', 'state', 'author',
  'user', 'users', 'source', 'format', 'mode', 'list', 'group', 'topic']);

function pathParams(call) {
  try {
    const segs = new URL(call.url).pathname.split('/');
    const out = [];
    for (let i = 1; i < segs.length; i++) {
      const seg = decodeURIComponent(segs[i]);
      if (!seg) continue;
      const prev = (segs[i - 1] || '').toLowerCase();
      const isId = /^\d+$/.test(seg) ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg);
      // slug: con guiones (one-piece), o código de idioma, o valor tras genre/category/…
      const isSlug = !isId && i >= 2 && prev && (
        /^[a-z0-9]+(-[a-z0-9]+)+$/i.test(seg) ||                       // one-piece
        (/^(lang|language|locale)$/.test(prev) && /^[a-z]{2}(-[a-z]{2})?$/i.test(seg)) || // es, pt-BR
        (VALUE_BEARING.has(prev) && /^[a-z0-9][a-z0-9_-]*$/i.test(seg)) // genre/drama
      );
      if ((isId || isSlug) && prev) {
        const base = isId ? singular(prev) + '_id' : prev;
        out.push({ name: safeName(base), value: seg, idx: i, kind: isId ? 'id' : 'slug' });
      }
    }
    // un nombre de parámetro solo una vez (nos quedamos con el primero)
    const seen = new Set();
    return out.filter(p => (seen.has(p.name) ? false : seen.add(p.name)));
  } catch { return []; }
}

/** Headers esenciales (auth) para documentar. */
function authSummary(call) {
  const h = call.headers || {};
  const found = [];
  for (const [k, v] of Object.entries(h)) {
    if (/authorization|api-?key|token|csrf|xsrf/i.test(k)) found.push(`${k}: ${s(v).slice(0, 24)}…`);
  }
  const c = call.cookies || {};
  if (Object.keys(c).length) found.push(`cookies: ${Object.keys(c).join(', ')}`);
  return found;
}

/** Detecta tipos JSON (body como dict si es JSON). */
function tryParseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function escBs(t) { return s(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }

function escapeRe(t) { return s(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Query string literal (para lenguajes que replican la llamada tal cual). */
function qsLiteral(call) {
  const q = call.query || {};
  const keys = Object.keys(q);
  if (!keys.length) return '';
  return '?' + keys.map(k => `${encodeURIComponent(k)}=${encodeURIComponent(s(q[k]))}`).join('&');
}

/** ¿La llamada observó una respuesta sin cuerpo? */
function isNoBodyStatus(call) {
  return [204, 205, 304].includes(Number(call.status));
}

function pyStr(t) { return JSON.stringify(s(t)); }

function pyDict(v) {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return '[' + v.map(pyDict).join(', ') + ']';
  if (typeof v === 'object') {
    const items = Object.entries(v).map(([k, val]) => `${pyStr(k)}: ${pyDict(val)}`);
    return '{' + items.join(', ') + '}';
  }
  return pyStr(v);
}

/** Cuerpo JSON "plano" (solo valores primitivos) y con pocas claves → parámetros. */
function isFlatJson(v, maxKeys = 6) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length <= maxKeys &&
    Object.values(v).every(x => x === null || ['string', 'number', 'boolean'].includes(typeof x));
}

/** Resumen de parámetros de una llamada para el README. */
function paramSummary(call) {
  const parts = [];
  const qk = Object.keys(call.query || {});
  if (qk.length) parts.push(`query: ${qk.join(', ')}`);
  const pp = pathParams(call);
  if (pp.length) parts.push(`ruta: ${pp.map(p => p.name).join(', ')}`);
  if (call.requestBody) {
    parts.push(tryParseJson(call.requestBody) !== null ? 'cuerpo JSON' : 'cuerpo');
  }
  return parts.length ? parts.join(' · ') : '—';
}

/* ------------------------------------------------------------------ */
/* Generador Python                                                    */
/* ------------------------------------------------------------------ */

export function genPython(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const host = calls.length ? urlHost(calls[0]) : 'https://example.com';
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  const L = [];
  L.push('"""Cliente API generado con rae-web (modo manual).');
  L.push(` * Proyecto: ${project.name}`);
  L.push(` * Base: ${project.baseUrl || project.guessBaseUrl() || host}`);
  L.push(` * Endpoints: ${calls.length}`);
  L.push(' *');
  L.push(' * Cada función replica una llamada observada en el tráfico. Los valores');
  L.push(' * observados van como valores por defecto: pasa los tuyos al llamar.');
  L.push(' * Las respuestas sin cuerpo (204/205/304) devuelven None.');
  L.push('"""');
  L.push('');
  L.push('import json');
  L.push('from typing import Any, Optional');
  L.push('from urllib.parse import quote, urlencode');
  L.push('');
  L.push('import requests');
  L.push('');
  L.push('BASE_URL = ' + pyStr(host || 'https://example.com'));
  L.push('');
  L.push('SESSION = requests.Session()');
  if (withCookies) {
    L.push('SESSION.cookies.update({');
    for (const [k, v] of Object.entries(withCookies.cookies)) L.push(`    ${pyStr(k)}: ${pyStr(v)},`);
    L.push('})');
  }
  L.push('');
  for (const c of calls) {
    const fn = names.get(c.id);
    const pp = pathParams(c);
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    // argumentos: ruta (posicionales) + query/cuerpo (keyword-only)
    const args = pp.map(p => `${p.name}: str = ${pyStr(p.value)}`);
    const kw = [];
    if (qk.length) {
      const am = argMapper(qk);
      for (const k of qk) kw.push(`${am.get(k)}: str = ${pyStr(c.query[k])}`);
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      const am = argMapper(bk);
      for (const k of bk) kw.push(`${am.get(k)}: Any = ${pyDict(flatBody[k])}`);
    } else if (bodyJson !== null) {
      kw.push('payload: Optional[dict] = None');
    } else if (c.requestBody) {
      kw.push(`body: str = ${pyStr(c.requestBody)}`);
    }
    if (kw.length) args.push('*');
    L.push(`def ${fn}(${[...args, ...kw].join(', ')}) -> Any:`);
    L.push(`    """${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}.`);
    if (pp.length) {
      L.push('');
      for (const p of pp) L.push(`    ${p.name}: segmento de ruta (observado: ${p.value}).`);
    }
    L.push('    """');
    // URL: los segmentos variables van con quote(); la query con urlencode()
    const ppTemplate = pp.length
      ? urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `{quote(${prm.name}, safe='')}` : seg;
        }).join('/')
      : null;
    if (ppTemplate) L.push(`    path = f"${ppTemplate}"`);
    if (qk.length) {
      const am = argMapper(qk);
      L.push(`    query = urlencode({${qk.map(k => `${pyStr(k)}: ${am.get(k)}`).join(', ')}})`);
      if (ppTemplate) L.push('    url = f"{BASE_URL}{path}?{query}"');
      else L.push(`    url = f"{BASE_URL}${urlPath(c)}?{query}"`);
    } else if (ppTemplate) {
      L.push('    url = f"{BASE_URL}{path}"');
    } else {
      L.push(`    url = f"{BASE_URL}${urlPath(c)}"`);
    }
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      L.push('    headers = {');
      for (const [k, v] of Object.entries(hs)) L.push(`        ${pyStr(k)}: ${pyStr(s(v))},`);
      L.push('    }');
    } else {
      L.push('    headers = {}');
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      const am = argMapper(bk);
      L.push(`    payload = {${bk.map(k => `${pyStr(k)}: ${am.get(k)}`).join(', ')}}`);
      L.push(`    resp = SESSION.request(${pyStr(c.method)}, url, headers=headers, json=payload, timeout=30)`);
    } else if (bodyJson !== null) {
      L.push('    if payload is None:');
      L.push('        payload = ' + pyDict(bodyJson));
      L.push(`    resp = SESSION.request(${pyStr(c.method)}, url, headers=headers, json=payload, timeout=30)`);
    } else if (c.requestBody) {
      L.push(`    resp = SESSION.request(${pyStr(c.method)}, url, headers=headers, data=body, timeout=30)`);
    } else {
      L.push(`    resp = SESSION.request(${pyStr(c.method)}, url, headers=headers, timeout=30)`);
    }
    L.push('    if resp.status_code >= 400:');
    L.push('        raise RuntimeError(f"HTTP {resp.status_code} en {url}: {resp.text[:300]}")');
    L.push('    if resp.status_code == 204 or not resp.content:');
    L.push('        return None');
    L.push('    try:');
    L.push('        return resp.json()');
    L.push('    except ValueError:');
    L.push('        return resp.text');
    L.push('');
  }
  L.push('if __name__ == "__main__":');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`    data = ${names.get(demo.id)}()`);
    L.push('    print(json.dumps(data, ensure_ascii=False, indent=2)[:2000])');
  } else {
    L.push('    print("Sin endpoints seleccionados.")');
  }
  L.push('');
  return [{ name: 'api_client.py', language: 'python', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador JavaScript (Node 18+, fetch nativo)                       */
/* ------------------------------------------------------------------ */

export function genJavaScript(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const host = calls.length ? urlHost(calls[0]) : 'https://example.com';
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push(`// Endpoints: ${calls.length}`);
  L.push('//');
  L.push('// Cada función replica una llamada observada en el tráfico. Los valores');
  L.push('// observados van como valores por defecto: pasa los tuyos al llamar.');
  L.push('// Las respuestas sin cuerpo (204/205/304) devuelven null. Los errores');
  L.push('// HTTP incluyen estado, ruta y el cuerpo de la respuesta del servidor.');
  L.push('// La URL base es configurable con setBaseUrl().');
  L.push('');
  L.push(`export let BASE_URL = ${JSON.stringify(host || 'https://example.com')};`);
  L.push('');
  L.push('/** Cambia la URL base (p. ej. para apuntar a staging o a un proxy). */');
  L.push('export function setBaseUrl(url) {');
  L.push('  BASE_URL = url.replace(/\\/$/, "");');
  L.push('}');
  if (withCookies) {
    L.push(`const COOKIE = ${JSON.stringify(Object.entries(withCookies.cookies).map(([k, v]) => `${k}=${v}`).join('; '))};`);
  }
  L.push('');
  // helper central
  L.push('async function request(path, init = {}) {');
  L.push('  const resp = await fetch(BASE_URL + path, {');
  L.push('    ...init,');
  L.push('    headers: {');
  if (withCookies) L.push('      ...(COOKIE ? { Cookie: COOKIE } : {}),');
  L.push('      ...(init.headers || {}),');
  L.push('    },');
  L.push('  });');
  L.push('  // 304 no es "ok" para fetch pero SÍ es una respuesta sin cuerpo válida:');
  L.push('  // comprobarlo ANTES de lanzar el error');
  L.push('  if (resp.status === 304 || resp.status === 204 || resp.status === 205) return null;');
  L.push('  if (!resp.ok) {');
  L.push('    let detail = "";');
  L.push('    try { detail = await resp.text(); } catch {}');
  L.push('    throw new Error(`HTTP ${resp.status} en ${path}: ${detail.slice(0, 300)}`);');
  L.push('  }');
  L.push('  if (resp.headers.get("content-length") === "0") return null;');
  L.push('  const ct = resp.headers.get("content-type") || "";');
  L.push('  return ct.includes("json") ? await resp.json() : await resp.text();');
  L.push('}');
  L.push('');
  for (const c of calls) {
    const fn = camel(names.get(c.id));
    const pp = pathParams(c);
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    // un solo namespace de argumentos para query + ruta + cuerpo plano
    const allKeys = [...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])];
    const am = argMapper(allKeys);
    const ca = k => camel(am.get(k));
    // los valores del cuerpo conservan su tipo observado (qty = 2, no "2")
    const defaults = allKeys.map(k => {
      const isBodyKey = flatBody && k in flatBody;
      const raw = isBodyKey ? flatBody[k] : ((c.query || {})[k] ?? pp.find(p => p.name === k)?.value ?? '');
      return `${ca(k)} = ${JSON.stringify(isBodyKey ? raw : s(raw))}`;
    });
    if (!flatBody && bodyJson !== null) {
      defaults.push(`payload = ${JSON.stringify(bodyJson)}`);
    }
    L.push(`// ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`export async function ${fn}(${defaults.length ? `{ ${defaults.join(', ')} } = {}` : ''}) {`);
    if (qk.length) {
      L.push(`  const qs = new URLSearchParams({ ${qk.map(k => `${JSON.stringify(k)}: String(${ca(k)})`).join(', ')} }).toString();`);
    }
    const ppTemplate = pp.length
      ? urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `\${encodeURIComponent(String(${ca(prm.name)}))}` : seg;
        }).join('/')
      : null;
    if (ppTemplate && qk.length) {
      L.push(`  const path = \`${ppTemplate}\`;`);
      L.push('  return request(`${path}?${qs}`, {');
    } else if (qk.length) {
      L.push(`  return request(\`${urlPath(c)}?\${qs}\`, {`);
    } else if (ppTemplate) {
      L.push(`  return request(\`${ppTemplate}\`, {`);
    } else {
      L.push(`  return request(${JSON.stringify(urlPath(c))}, {`);
    }
    L.push(`    method: ${JSON.stringify(c.method)},`);
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      L.push('    headers: {');
      for (const [k, v] of Object.entries(hs)) L.push(`      ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
      L.push('    },');
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      L.push(`    body: JSON.stringify({ ${bk.map(k => `${JSON.stringify(k)}: ${ca(k)}`).join(', ')} }),`);
    } else if (bodyJson !== null) {
      L.push('    body: JSON.stringify(payload),');
    } else if (c.requestBody) {
      L.push(`    body: ${JSON.stringify(c.requestBody)},`);
    }
    L.push('  });');
    L.push('}');
    L.push('');
  }
  return [
    { name: 'api_client.mjs', language: 'javascript', content: L.join('\n') },
    { name: 'demo.mjs', language: 'javascript', content: genJsDemo(calls, names) },
  ];
}

/** Demo ejecutable JS: invoca TODOS los endpoints (prueba de integración). */
function genJsDemo(calls, names) {
  const L = [];
  L.push('// Demo de integración: llama a todos los endpoints del cliente generado.');
  L.push('// Ejecutar: node demo.mjs   (npm run demo si añades el script)');
  L.push(`import { ${calls.map(c => camel(names.get(c.id))).join(', ')} } from "./api_client.mjs";`);
  L.push('');
  L.push('async function main() {');
  L.push('  const endpoints = [');
  calls.forEach(c => {
    const fn = camel(names.get(c.id));
    const pp = pathParams(c);
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const am = argMapper([...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])]);
    const ca = k => camel(am.get(k));
    const parts = [];
    for (const k of qk) parts.push(`${ca(k)}: ${JSON.stringify(s(c.query[k]))}`);
    for (const p of pp) parts.push(`${ca(p.name)}: ${JSON.stringify(p.value)}`);
    if (flatBody) for (const k of Object.keys(flatBody)) parts.push(`${ca(k)}: ${JSON.stringify(flatBody[k])}`);
    const call = parts.length ? `${fn}({ ${parts.join(', ')} })` : `${fn}()`;
    L.push(`  ["${c.method} ${urlPath(c)}", () => ${call}],`);
  });
  L.push('  ];');
  L.push('  let ok = 0;');
  L.push('  let fail = 0;');
  L.push('  for (const [label, invoke] of endpoints) {');
  L.push('    try {');
  L.push('      const data = await invoke();');
  L.push('      const resumen = data === null ? "204/304 → null" : JSON.stringify(data).slice(0, 120);');
  L.push('      console.log(`OK   ${label} → ${resumen}`);');
  L.push('      ok++;');
  L.push('    } catch (e) {');
  L.push('      console.error(`FAIL ${label} → ${e.message.slice(0, 160)}`);');
  L.push('      fail++;');
  L.push('    }');
  L.push('  }');
  L.push('  console.log(`\\n${ok} OK, ${fail} FAIL de ${endpoints.length} endpoints`);');
  L.push('  if (fail > 0) throw new Error(`${fail} endpoint(s) fallaron`);');
  L.push('}');
  L.push('');
  L.push('main().catch((e) => {');
  L.push('  console.error("Error fatal del demo:", e);');
  L.push('  throw e;');
  L.push('});');
  L.push('');
  return L.join('\n');
}

/* ------------------------------------------------------------------ */
/* Generador TypeScript                                                */
/* ------------------------------------------------------------------ */

/**
 * Tipo TS para un valor JSON observado. Los null observados se amplían a
 * unknown: un null en la muestra no garantiza que el campo sea siempre null.
 */
function tsType(v, depth = 0) {
  if (v === null) return 'unknown';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (Array.isArray(v)) {
    if (!v.length) return 'unknown[]';
    const inner = tsType(v[0], depth + 1);
    const same = v.every(x => tsType(x, depth + 1) === inner);
    return same ? `${inner}[]` : `(${Array.from(new Set(v.map(x => tsType(x, depth + 1)))).join(' | ')})[]`;
  }
  if (typeof v === 'object') {
    if (depth > 6) return 'unknown';
    const entries = Object.entries(v).map(([k, val]) =>
      `${JSON.stringify(k)}: ${tsType(val, depth + 1)}`);
    return entries.length ? `{\n    ${entries.join(';\n    ')};\n  }` : 'Record<string, never>';
  }
  return 'unknown';
}

/**
 * Forma de validación runtime espejo de tsType: un valor anidado que describe
 * la estructura esperada, usada por validate() en el cliente generado.
 */
function shapeOf(v, depth = 0) {
  if (v === null) return null;
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (Array.isArray(v)) {
    const inner = v.length ? shapeOf(v[0], depth + 1) : null;
    return inner === null ? null : { __array: inner };
  }
  if (typeof v === 'object') {
    if (depth > 6) return null;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const sh = shapeOf(val, depth + 1);
      if (sh !== null) out[k] = sh;
    }
    return Object.keys(out).length ? out : null;
  }
  return null;
}

/** Nombre de tipo por endpoint: GetV1ProductsResponse. */
function tsTypeName(call, names) {
  const fn = names.get(call.id);
  return pascal(fn) + 'Response';
}

export function genTypeScript(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const host = calls.length ? urlHost(calls[0]) : 'https://example.com';
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  const L = [];
  L.push('/**');
  L.push(' * Cliente API generado con rae-web (modo manual).');
  L.push(` * Proyecto: ${project.name}`);
  L.push(` * Endpoints: ${calls.length}`);
  L.push(' *');
  L.push(' * Cada función replica una llamada observada en el tráfico. Los valores');
  L.push(' * observados van como valores por defecto: pasa los tuyos al llamar.');
  L.push(' * Las respuestas sin cuerpo (204/205/304) devuelven null. Los errores');
  L.push(' * HTTP (ApiError) incluyen estado, ruta y cuerpo de la respuesta.');
  L.push(' * Cada respuesta JSON se VALIDA en runtime contra la forma observada');
  L.push(' * (ApiValidationError si el servidor cambia el contrato).');
  L.push(' */');
  L.push('');
  // URL base configurable: importable para leerla, setBaseUrl() para cambiarla
  L.push(`export let BASE_URL: string = ${JSON.stringify(host || 'https://example.com')};`);
  L.push('');
  L.push('/** Cambia la URL base (p. ej. para apuntar a staging o a un proxy). */');
  L.push('export function setBaseUrl(url: string): void {');
  L.push('  BASE_URL = url.replace(/\\/$/, "");');
  L.push('}');
  if (withCookies) {
    L.push('');
    L.push(`const COOKIE: string = ${JSON.stringify(Object.entries(withCookies.cookies).map(([k, v]) => `${k}=${v}`).join('; '))};`);
  }
  L.push('');
  // errores
  L.push('/** Error HTTP: incluye estado, ruta y el cuerpo de la respuesta. */');
  L.push('export class ApiError extends Error {');
  L.push('  constructor(');
  L.push('    public readonly status: number,');
  L.push('    public readonly path: string,');
  L.push('    public readonly body: string,');
  L.push('  ) {');
  L.push('    super(`HTTP ${status} en ${path}${body ? `: ${body.slice(0, 300)}` : ""}`);');
  L.push('    this.name = "ApiError";');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La respuesta no tiene la forma observada cuando se capturó el tráfico. */');
  L.push('export class ApiValidationError extends Error {');
  L.push('  constructor(');
  L.push('    public readonly path: string,');
  L.push('    public readonly issues: string[],');
  L.push('  ) {');
  L.push('    super(`Respuesta de ${path} no coincide con el contrato observado: ${issues.join("; ")}`);');
  L.push('    this.name = "ApiValidationError";');
  L.push('  }');
  L.push('}');
  L.push('');
  // validador runtime de formas
  L.push('type Shape = null | "string" | "number" | "boolean" | { __array: Shape } | { [k: string]: Shape };');
  L.push('');
  L.push('/** Valida en runtime que la respuesta tenga la forma observada. */');
  L.push('function validate(value: unknown, shape: Shape, path: string, issues: string[]): void {');
  L.push('  if (shape === null || shape === undefined) return;');
  L.push('  if (typeof shape === "string") {');
  L.push('    if (typeof value !== shape) issues.push(`${path}: esperaba ${shape}, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if ("__array" in shape) {');
  L.push('    if (!Array.isArray(value)) {');
  L.push('      issues.push(`${path}: esperaba array, llegó ${value === null ? "null" : typeof value}`);');
  L.push('      return;');
  L.push('    }');
  L.push('    value.forEach((item, i) => validate(item, shape.__array, `${path}[${i}]`, issues));');
  L.push('    return;');
  L.push('  }');
  L.push('  if (typeof value !== "object" || value === null || Array.isArray(value)) {');
  L.push('    issues.push(`${path}: esperaba objeto, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  const obj = value as Record<string, unknown>;');
  L.push('  for (const key of Object.keys(shape)) {');
  L.push('    if (!(key in obj)) issues.push(`${path}.${key}: falta en la respuesta`);');
  L.push('    else validate(obj[key], (shape as Record<string, Shape>)[key], `${path}.${key}`, issues);');
  L.push('  }');
  L.push('}');
  L.push('');
  // helper central
  L.push('/** Petición central: 204/205/304 → null; ApiError con detalle; JSON validado. */');
  L.push('async function request<T>(path: string, shape: Shape, init: RequestInit = {}): Promise<T> {');
  L.push('  const resp = await fetch(BASE_URL + path, {');
  L.push('    ...init,');
  L.push('    headers: {');
  if (withCookies) L.push('      ...(COOKIE ? { Cookie: COOKIE } : {}),');
  L.push('      ...(init.headers as Record<string, string> | undefined),');
  L.push('    },');
  L.push('  });');
  L.push('  // 304 no es "ok" para fetch pero SÍ es una respuesta sin cuerpo válida:');
  L.push('  // comprobarlo ANTES de lanzar ApiError');
  L.push('  if (resp.status === 304 || resp.status === 204 || resp.status === 205) return null as T;');
  L.push('  if (!resp.ok) {');
  L.push('    let detail = "";');
  L.push('    try { detail = await resp.text(); } catch { /* cuerpo ilegible */ }');
  L.push('    throw new ApiError(resp.status, path, detail);');
  L.push('  }');
  L.push('  if (resp.headers.get("content-length") === "0") return null as T;');
  L.push('  const ct = resp.headers.get("content-type") ?? "";');
  L.push('  if (!ct.includes("json")) return await resp.text() as T;');
  L.push('  const data: unknown = await resp.json();');
  L.push('  const issues: string[] = [];');
  L.push('  validate(data, shape, "$", issues);');
  L.push('  if (issues.length) throw new ApiValidationError(path, issues.slice(0, 5));');
  L.push('  return data as T; // ya validado: la forma coincide con el contrato observado');
  L.push('}');
  L.push('');
  // tipos por endpoint inferidos de la respuesta observada
  const hasJsonResp = c => (c.mimeType || '').includes('json') && !isNoBodyStatus(c);
  const typedCalls = calls.filter(hasJsonResp);
  const shapeConsts = [];
  if (typedCalls.length) {
    L.push('/* Formas observadas (validación runtime) y tipos por endpoint. */');
    for (const c of typedCalls) {
      const parsed = tryParseJson(c.responseBody);
      const tn = tsTypeName(c, names);
      const shape = shapeOf(parsed !== null ? parsed : {});
      const constName = 'SHAPE_' + tn;
      shapeConsts.push([c.id, constName, shape]);
      L.push(`/** Forma observada de la respuesta de ${c.method} ${urlPath(c)}. */`);
      L.push(`const ${constName}: Shape = ${JSON.stringify(shape)};`);
      L.push('');
      L.push(`/** Respuesta observada de ${c.method} ${urlPath(c)} (null observado → unknown). */`);
      L.push(`export interface ${tn} ${tsType(parsed !== null ? parsed : {})};`);
      L.push('');
    }
  }
  // funciones
  for (const c of calls) {
    const fn = camel(names.get(c.id));
    const pp = pathParams(c);
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const hasType = hasJsonResp(c);
    const shapeName = shapeConsts.find(x => x[0] === c.id)?.[1];
    const retType = hasType ? tsTypeName(c, names) : (isNoBodyStatus(c) ? 'null' : 'string');
    const allKeys = [...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])];
    const am = argMapper(allKeys);
    const ca = k => camel(am.get(k));
    // destructuring con defaults y anotación completa: { limit = "5" }: { limit?: string } = {}
    // (los valores del cuerpo conservan su tipo observado: qty = 2, no "2")
    const defaults = [];
    const annots = [];
    for (const k of allKeys) {
      const isBodyKey = flatBody && k in flatBody;
      const raw = isBodyKey ? flatBody[k] : ((c.query || {})[k] ?? pp.find(p => p.name === k)?.value ?? '');
      defaults.push(`${ca(k)} = ${JSON.stringify(isBodyKey ? raw : s(raw))}`);
      annots.push(`${ca(k)}?: ${isBodyKey ? (raw === null ? 'null' : typeof raw) : 'string'}`);
    }
    if (!flatBody && bodyJson !== null) {
      // cuerpo JSON no plano: payload como objeto sobrescribible con el valor observado
      defaults.push(`payload = ${JSON.stringify(bodyJson)}`);
      annots.push('payload?: Record<string, unknown>');
    }
    L.push(`/** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    const sigStr = defaults.length ? `{ ${defaults.join(', ')} }: { ${annots.join('; ')} } = {}` : '';
    L.push(`export async function ${fn}(${sigStr}): Promise<${retType === 'null' ? 'null' : retType}> {`);
    if (qk.length) {
      L.push(`  const qs = new URLSearchParams({ ${qk.map(k => `${JSON.stringify(k)}: String(${ca(k)})`).join(', ')} }).toString();`);
    }
    const ppTemplate = pp.length
      ? urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `\${encodeURIComponent(String(${ca(prm.name)}))}` : seg;
        }).join('/')
      : null;
    const arg = shapeName ? shapeName : 'null';
    if (ppTemplate && qk.length) {
      L.push(`  const path = \`${ppTemplate}\`;`);
      L.push(`  return request<${retType}>(\`\${path}?\${qs}\`, ${arg}, {`);
    } else if (qk.length) {
      L.push(`  return request<${retType}>(\`${urlPath(c)}?\${qs}\`, ${arg}, {`);
    } else if (ppTemplate) {
      L.push(`  return request<${retType}>(\`${ppTemplate}\`, ${arg}, {`);
    } else {
      L.push(`  return request<${retType}>(${JSON.stringify(urlPath(c))}, ${arg}, {`);
    }
    L.push(`    method: ${JSON.stringify(c.method)},`);
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      L.push('    headers: {');
      for (const [k, v] of Object.entries(hs)) L.push(`      ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
      L.push('    } satisfies Record<string, string>,');
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      L.push(`    body: JSON.stringify({ ${bk.map(k => `${JSON.stringify(k)}: ${ca(k)}`).join(', ')} }),`);
    } else if (bodyJson !== null) {
      L.push('    body: JSON.stringify(payload),');
    } else if (c.requestBody) {
      L.push(`    body: ${JSON.stringify(c.requestBody)},`);
    }
    L.push('  });');
    L.push('}');
    L.push('');
  }
  return [
    { name: 'api_client.ts', language: 'typescript', content: L.join('\n') },
    {
      name: 'demo.ts', language: 'typescript', content: genTsDemo(calls, names),
    },
    {
      name: 'tsconfig.json', language: 'json', content: JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2022', 'DOM'],
          types: ['node'],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['api_client.ts', 'demo.ts'],
      }, null, 2),
    },
    {
      name: 'package.json', language: 'json', content: JSON.stringify({
        name: safeName(project.name).toLowerCase() || 'api-client',
        version: '1.0.0',
        type: 'module',
        scripts: {
          demo: 'tsx demo.ts',
          typecheck: 'tsc --noEmit',
        },
        devDependencies: { tsx: '^4', typescript: '^5', '@types/node': '^22' },
      }, null, 2),
    },
  ];
}

/** Demo ejecutable: invoca TODOS los endpoints y muestra el resultado. */
function genTsDemo(calls, names) {
  const L = [];
  L.push('/**');
  L.push(' * Demo de integración: llama a todos los endpoints del cliente generado');
  L.push(' * y valida las respuestas en runtime (forma observada). Ejecutar:');
  L.push(' *   npm install && npm run demo');
  L.push(' */');
  L.push('import {');
  L.push('  ApiError,');
  L.push('  ApiValidationError,');
  calls.forEach(c => L.push(`  ${camel(names.get(c.id))},`));
  L.push('} from "./api_client.js";');
  L.push('');
  L.push('async function main(): Promise<void> {');
  L.push(`  const endpoints: Array<[string, () => Promise<unknown>]> = [`);
  calls.forEach((c, i) => {
    const fn = camel(names.get(c.id));
    const pp = pathParams(c);
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const am = argMapper([...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])]);
    const ca = k => camel(am.get(k));
    // llamada con valores explícitos = los observados (prueba de integración real)
    const parts = [];
    for (const k of qk) parts.push(`${ca(k)}: ${JSON.stringify(s(c.query[k]))}`);
    for (const p of pp) parts.push(`${ca(p.name)}: ${JSON.stringify(p.value)}`);
    if (flatBody) for (const k of Object.keys(flatBody)) parts.push(`${ca(k)}: ${JSON.stringify(flatBody[k])}`);
    const call = parts.length ? `${fn}({ ${parts.join(', ')} })` : `${fn}()`;
    L.push(`  ["${c.method} ${urlPath(c)}", () => ${call}],`);
  });
  L.push('  ];');
  L.push('  let ok = 0;');
  L.push('  let fail = 0;');
  L.push('  for (const [label, invoke] of endpoints) {');
  L.push('    try {');
  L.push('      const data = await invoke();');
  L.push('      const resumen = data === null ? "204/304 → null" : JSON.stringify(data).slice(0, 120);');
  L.push('      console.log(`OK   ${label} → ${resumen}`);');
  L.push('      ok++;');
  L.push('    } catch (e) {');
  L.push('      if (e instanceof ApiError) {');
  L.push('        console.error(`FAIL ${label} → HTTP ${e.status}: ${e.body.slice(0, 120)}`);');
  L.push('      } else if (e instanceof ApiValidationError) {');
  L.push('        console.error(`FAIL ${label} → contrato: ${e.issues.slice(0, 2).join("; ")}`);');
  L.push('      } else {');
  L.push('        console.error(`FAIL ${label} → ${(e as Error).message}`);');
  L.push('      }');
  L.push('      fail++;');
  L.push('    }');
  L.push('  }');
  L.push('  console.log(`\\n${ok} OK, ${fail} FAIL de ${endpoints.length} endpoints`);');
  L.push('  if (fail > 0) throw new Error(`${fail} endpoint(s) fallaron`);');
  L.push('}');
  L.push('');
  L.push('main().catch((e) => {');
  L.push('  console.error("Error fatal del demo:", e);');
  L.push('  throw e;');
  L.push('});');
  L.push('');
  return L.join('\n');
}

/* ------------------------------------------------------------------ */
/* Generador Go                                                        */
/* ------------------------------------------------------------------ */

export function genGo(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const pkg = safeName(project.name).toLowerCase() || 'apiclient';
  const hasBody = calls.some(c => c.requestBody);
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('// Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('package main');
  L.push('');
  L.push('import (');
  L.push('\t"encoding/json"');
  L.push('\t"fmt"');
  L.push('\t"io"');
  L.push('\t"net/http"');
  if (hasBody) L.push('\t"strings"');
  L.push(')');
  L.push('');
  L.push(`const baseURL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  L.push('var client = &http.Client{}');
  L.push('');
  for (const c of calls) {
    const fn = pascal(names.get(c.id));
    L.push(`// ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`func ${fn}() (string, error) {`);
    const body = c.requestBody;
    const bodyArg = body ? `strings.NewReader(${JSON.stringify(body)})` : 'nil';
    L.push(`\treq, err := http.NewRequest(${JSON.stringify(c.method)}, baseURL+${JSON.stringify(urlPath(c) + qsLiteral(c))}, ${bodyArg})`);
    L.push('\tif err != nil {');
    L.push('\t\treturn "", err');
    L.push('\t}');
    const hs = headersWithBodyType(c);
    for (const [k, v] of Object.entries(hs)) {
      L.push(`\treq.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(s(v))})`);
    }
    L.push('\tresp, err := client.Do(req)');
    L.push('\tif err != nil {');
    L.push('\t\treturn "", err');
    L.push('\t}');
    L.push('\tdefer resp.Body.Close()');
    L.push('\tbody, err := io.ReadAll(resp.Body)');
    L.push('\tif err != nil {');
    L.push('\t\treturn "", err');
    L.push('\t}');
    L.push('\tif resp.StatusCode >= 400 {');
    L.push('\t\treturn "", fmt.Errorf("HTTP %d en %s: %s", resp.StatusCode, req.URL.Path, string(body[:min(len(body), 300)]))');
    L.push('\t}');
    L.push('\treturn string(body), nil');
    L.push('}');
    L.push('');
  }
  L.push('func main() {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`\tdata, err := ${pascal(names.get(demo.id))}()`);
    L.push('\tif err != nil {');
    L.push('\t\tpanic(err)');
    L.push('\t}');
    L.push('\tvar pretty any');
    L.push('\tif err := json.Unmarshal([]byte(data), &pretty); err == nil {');
    L.push('\t\tout, _ := json.MarshalIndent(pretty, "", "  ")');
    L.push('\t\tdata = string(out)');
    L.push('\t}');
    L.push('\tif len(data) > 2000 {');
    L.push('\t\tdata = data[:2000]');
    L.push('\t}');
    L.push('\tfmt.Println(data)');
  }
  L.push('}');
  L.push('');
  return [{ name: 'main.go', language: 'go', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador Java                                                      */
/* ------------------------------------------------------------------ */

export function genJava(project) {
  return genJavaFiles(project, project.selectedCalls);
}

function genJavaFiles(project, calls) {
  const names = fnNames(calls);
  const cls = 'ApiClient';
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('// Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('import java.net.URI;');
  L.push('import java.net.http.HttpClient;');
  L.push('import java.net.http.HttpRequest;');
  L.push('import java.net.http.HttpResponse;');
  L.push('import java.time.Duration;');
  L.push('');
  L.push(`public class ${cls} {`);
  L.push(`    private static final String BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  L.push('    private static final HttpClient HTTP = HttpClient.newBuilder()');
  L.push('            .connectTimeout(Duration.ofSeconds(30))');
  L.push('            .build();');
  L.push('');
  for (const c of calls) {
    const fn = camel(names.get(c.id));
    L.push(`    /** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`    public static String ${fn}() throws Exception {`);
    const hs = headersWithBodyType(c);
    L.push(`        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}))`);
    L.push('                .timeout(Duration.ofSeconds(30))');
    for (const [k, v] of Object.entries(hs)) {
      L.push(`                .header(${JSON.stringify(k)}, ${JSON.stringify(s(v))})`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`                .method(${JSON.stringify(c.method)}, HttpRequest.BodyPublishers.ofString(${JSON.stringify(body)}))`);
    } else {
      L.push(`                .method(${JSON.stringify(c.method)}, HttpRequest.BodyPublishers.noBody())`);
    }
    L.push('                ;');
    L.push('        HttpResponse<String> resp = HTTP.send(builder.build(), HttpResponse.BodyHandlers.ofString());');
    L.push('        if (resp.statusCode() >= 400) {');
    L.push('            throw new RuntimeException("HTTP " + resp.statusCode() + " en ' + escBs(urlPath(c)) + ': "');
    L.push('                + resp.body().substring(0, Math.min(300, resp.body().length())));');
    L.push('        }');
    L.push('        return resp.body();');
    L.push('    }');
    L.push('');
  }
  L.push('    public static void main(String[] args) throws Exception {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`        String data = ${camel(names.get(demo.id))}();`);
    L.push('        System.out.println(data.length() > 2000 ? data.substring(0, 2000) : data);');
  }
  L.push('    }');
  L.push('}');
  L.push('');
  return [{ name: 'ApiClient.java', language: 'java', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador C#                                                        */
/* ------------------------------------------------------------------ */

export function genCSharp(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('// Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('using System;');
  L.push('using System.Net.Http;');
  L.push('using System.Threading.Tasks;');
  L.push('');
  L.push('public class ApiClient');
  L.push('{');
  L.push(`    private const string BaseUrl = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  L.push('    private static readonly HttpClient Http = new HttpClient();');
  L.push('');
  for (const c of calls) {
    const fn = pascal(names.get(c.id));
    L.push(`    // ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`    public static async Task<string> ${fn}()`);
    L.push('    {');
    L.push('        using var req = new HttpRequestMessage(');
    L.push(`            new HttpMethod(${JSON.stringify(c.method)}),`);
    L.push(`            BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))});`);
    const hs = stableHeaders(c);
    for (const [k, v] of Object.entries(hs)) {
      L.push(`        req.Headers.TryAddWithoutValidation(${JSON.stringify(k)}, ${JSON.stringify(s(v))});`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`        req.Content = new StringContent(${JSON.stringify(body)}, System.Text.Encoding.UTF8, ${JSON.stringify(c.requestBodyType === 'json' ? 'application/json' : 'text/plain')});`);
    }
    L.push('        using var resp = await Http.SendAsync(req);');
    L.push('        if (!resp.IsSuccessStatusCode)');
    L.push('        {');
    L.push('            var err = await resp.Content.ReadAsStringAsync();');
    L.push('            throw new HttpRequestException($"HTTP {(int)resp.StatusCode} en ' + escBs(urlPath(c)) + ': {err?.Substring(0, Math.Min(300, err.Length))}");');
    L.push('        }');
    L.push('        return await resp.Content.ReadAsStringAsync();');
    L.push('    }');
    L.push('');
  }
  L.push('    public static async Task Main()');
  L.push('    {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`        var data = await ${pascal(names.get(demo.id))}();`);
    L.push('        Console.WriteLine(data.Length > 2000 ? data[..2000] : data);');
  }
  L.push('    }');
  L.push('}');
  L.push('');
  return [{ name: 'ApiClient.cs', language: 'csharp', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador PHP                                                       */
/* ------------------------------------------------------------------ */

export function genPHP(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('<?php');
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('// Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('');
  L.push(`$BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  L.push('');
  for (const c of calls) {
    const fn = names.get(c.id);
    L.push(`/** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`function ${fn}(string $baseUrl = '%%BASE%%'): string {`);
    L.push(`    $url = ($baseUrl === '%%BASE%%' ? $GLOBALS['BASE_URL'] : $baseUrl) . ${JSON.stringify(urlPath(c) + qsLiteral(c))};`);
    const hs = headersWithBodyType(c);
    L.push('    $headers = [');
    for (const [k, v] of Object.entries(hs)) L.push(`        ${JSON.stringify(k + ': ' + s(v))},`);
    L.push('    ];');
    const body = c.requestBody;
    L.push('    $opts = ["http" => [');
    L.push(`        "method" => ${JSON.stringify(c.method)},`);
    L.push('        "header" => implode("\\r\\n", $headers),');
    if (body) L.push(`        "content" => ${JSON.stringify(body)},`);
    L.push('        "ignore_errors" => true,');
    L.push('    ]];');
    L.push('    $ctx = stream_context_create($opts);');
    L.push('    $data = @file_get_contents($url, false, $ctx);');
    L.push('    if ($data === false) {');
    L.push('        throw new RuntimeException("Fallo la petición: ' + escBs(urlPath(c)) + '");');
    L.push('    }');
    L.push('    return $data;');
    L.push('}');
    L.push('');
  }
  L.push('// Ejemplo de uso');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`$data = ${names.get(demo.id)}();`);
    L.push('$json = json_decode($data, true);');
    L.push('if ($json !== null) {');
    L.push('    echo json_encode($json, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), PHP_EOL;');
    L.push('} else {');
    L.push('    echo substr($data, 0, 2000), PHP_EOL;');
    L.push('}');
  }
  L.push('');
  return [{ name: 'api_client.php', language: 'php', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador Ruby                                                      */
/* ------------------------------------------------------------------ */

export function genRuby(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('# Cliente API generado con rae-web (modo manual).');
  L.push(`# Proyecto: ${project.name}`);
  L.push('# Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('require "net/http"');
  L.push('require "json"');
  L.push('require "uri"');
  L.push('');
  L.push(`BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  for (const c of calls) {
    const fn = names.get(c.id);
    L.push(`# ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`def ${fn}`);
    L.push(`  uri = URI.join(BASE_URL + "/", ${JSON.stringify(urlPath(c) + qsLiteral(c))})`);
    const hs = headersWithBodyType(c);
    L.push(`  req = Net::HTTP::${rubyClassForMethod(c.method)}.new(uri)`);
    for (const [k, v] of Object.entries(hs)) {
      L.push(`  req[${JSON.stringify(k)}] = ${JSON.stringify(s(v))}`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`  req.body = ${JSON.stringify(body)}`);
    }
    L.push('  resp = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == "https") { |h| h.request(req) }');
    L.push('  if resp.code.to_i >= 400');
    L.push(`    raise "HTTP #{resp.code} en ${escBs(urlPath(c))}: #{(resp.body || "")[0, 300]}"`);
    L.push('  end');
    L.push('  body = resp.body || ""');
    L.push('  begin');
    L.push('    JSON.parse(body)');
    L.push('  rescue JSON::ParserError');
    L.push('    body');
    L.push('  end');
    L.push('end');
    L.push('');
  }
  L.push('if $PROGRAM_NAME == __FILE__');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`  data = ${names.get(demo.id)}`);
    L.push('  puts data.is_a?(String) ? data[0, 2000] : JSON.pretty_generate(data)[0, 2000]');
  }
  L.push('end');
  L.push('');
  return [{ name: 'api_client.rb', language: 'ruby', content: L.join('\n') }];
}

function rubyClassForMethod(m) {
  const map = { GET: 'Get', POST: 'Post', PUT: 'Put', DELETE: 'Delete', PATCH: 'Patch', HEAD: 'Head', OPTIONS: 'Options' };
  return map[m] || 'Get';
}

/* ------------------------------------------------------------------ */
/* Generador C (libcurl)                                               */
/* ------------------------------------------------------------------ */

export function genC(project) {
  return genCFiles(project, project.selectedCalls);
}

function genCFiles(project, calls) {
  const names = fnNames(calls);
  const L = [];
  L.push('/* Cliente API generado con rae-web (modo manual). */');
  L.push(`/* Proyecto: ${project.name} */`);
  L.push('/* Cada función replica una llamada observada (query y cuerpo literales). */');
  L.push('#include <stdio.h>');
  L.push('#include <stdlib.h>');
  L.push('#include <string.h>');
  L.push('#include <curl/curl.h>');
  L.push('');
  L.push(`#define BASE_URL ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  L.push('struct mem { char *data; size_t size; };');
  L.push('');
  L.push('static size_t cb(char *ptr, size_t size, size_t nmemb, void *ud) {');
  L.push('  struct mem *m = (struct mem *)ud;');
  L.push('  size_t total = size * nmemb;');
  L.push('  char *p = realloc(m->data, m->size + total + 1);');
  L.push('  if (!p) return 0;');
  L.push('  m->data = p;');
  L.push('  memcpy(m->data + m->size, ptr, total);');
  L.push('  m->size += total;');
  L.push('  m->data[m->size] = 0;');
  L.push('  return total;');
  L.push('}');
  L.push('');
  for (const c of calls) {
    const fn = 'api_' + names.get(c.id);
    L.push(`/* ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'} */`);
    L.push(`static char *${fn}(void) {`);
    L.push('  CURL *curl = curl_easy_init();');
    L.push('  if (!curl) return NULL;');
    L.push('  struct mem m = {0};');
    L.push('  m.data = malloc(1);');
    L.push('  m.data[0] = 0;');
    L.push(`  curl_easy_setopt(curl, CURLOPT_URL, BASE_URL "${escBs(urlPath(c) + qsLiteral(c))}");`);
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      L.push('  struct curl_slist *hs = NULL;');
      let first = true;
      for (const [k, v] of Object.entries(hs)) {
        if (first) { L.push(`  hs = curl_slist_append(NULL, "${escBs(k)}: ${escBs(v)}");`); first = false; }
        else L.push(`  hs = curl_slist_append(hs, "${escBs(k)}: ${escBs(v)}");`);
      }
      L.push('  curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hs);');
    }
    if (c.method !== 'GET') {
      L.push(`  curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, "${c.method}");`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`  curl_easy_setopt(curl, CURLOPT_POSTFIELDS, "${escBs(body)}");`);
    }
    L.push('  curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, cb);');
    L.push('  curl_easy_setopt(curl, CURLOPT_WRITEDATA, &m);');
    L.push('  curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);');
    L.push('  CURLcode rc = curl_easy_perform(curl);');
    L.push('  long code = 0;');
    L.push('  if (rc == CURLE_OK) curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &code);');
    L.push('  curl_easy_cleanup(curl);');
    L.push('  if (rc != CURLE_OK) {');
    L.push('    fprintf(stderr, "curl error: %s\\n", curl_easy_strerror(rc));');
    L.push('    free(m.data);');
    L.push('    return NULL;');
    L.push('  }');
    L.push('  if (code >= 400) {');
    L.push('    fprintf(stderr, "HTTP %ld: %.300s\\n", code, m.data ? m.data : "");');
    L.push('    free(m.data);');
    L.push('    return NULL;');
    L.push('  }');
    L.push('  return m.data;');
    L.push('}');
    L.push('');
  }
  L.push('int main(void) {');
  L.push('  curl_global_init(CURL_GLOBAL_ALL);');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`  char *data = api_${names.get(demo.id)}();`);
    L.push('  if (data) {');
    L.push('    if (strlen(data) > 2000) data[2000] = 0;');
    L.push('    printf("%s\\n", data);');
    L.push('    free(data);');
    L.push('  }');
  }
  L.push('  curl_global_cleanup();');
  L.push('  return 0;');
  L.push('}');
  L.push('');
  return [{ name: 'api_client.c', language: 'c', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador PowerShell                                                */
/* ------------------------------------------------------------------ */

export function genPowerShell(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('# Cliente API generado con rae-web (modo manual).');
  L.push(`# Proyecto: ${project.name}`);
  L.push('# Requiere PowerShell 7+ (pwsh).');
  L.push('');
  L.push(`$BaseUrl = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  for (const c of calls) {
    const fn = names.get(c.id);
    L.push(`# ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`function ${fn} {`);
    L.push('    [CmdletBinding()]');
    L.push('    param()');
    const hs = stableHeaders(c);
    L.push('    $headers = @{');
    if (Object.keys(hs).length) {
      for (const [k, v] of Object.entries(hs)) {
        L.push(`        ${JSON.stringify(k)} = ${JSON.stringify(s(v))}`);
      }
    }
    L.push('    }');
    const body = c.requestBody;
    L.push('    try {');
    if (body) {
      L.push(`        $resp = Invoke-RestMethod -Uri ($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))}) -Method ${c.method} -Headers $headers -Body ${JSON.stringify(body)} -ContentType ${JSON.stringify(c.requestBodyType === 'json' ? 'application/json' : 'text/plain')} -ErrorAction Stop`);
    } else {
      L.push(`        $resp = Invoke-RestMethod -Uri ($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))}) -Method ${c.method} -Headers $headers -ErrorAction Stop`);
    }
    L.push('    } catch {');
    L.push('        Write-Error $_.Exception.Message');
    L.push('        return $null');
    L.push('    }');
    L.push('    return $resp');
    L.push('}');
    L.push('');
  }
  L.push('# Ejemplo de uso');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`$data = ${names.get(demo.id)}`);
    L.push('$data | ConvertTo-Json -Depth 10');
  }
  L.push('');
  return [{ name: 'api_client.ps1', language: 'powershell', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* OpenAPI 3.0                                                         */
/* ------------------------------------------------------------------ */

export function genOpenApi(project) {
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const host = urlHost(calls[0]) || 'https://example.com';
  const spec = {
    openapi: '3.0.3',
    info: {
      title: project.name,
      description: `Cliente API derivado del tráfico capturado con rae-web (modo manual). Fuente: ${project.baseUrl || host}`,
      version: '1.0.0',
    },
    servers: [{ url: host }],
    paths: {},
  };
  for (const c of calls) {
    const p = urlPath(c) || '/';
    const method = c.method.toLowerCase();
    if (!['get', 'post', 'put', 'delete', 'patch', 'head', 'options'].includes(method)) continue;
    const item = spec.paths[p] || (spec.paths[p] = {});
    const op = item[method] || (item[method] = {});
    op.operationId = names.get(c.id);
    op.summary = c.endpointName || `${c.method} ${p}`;
    const params = [];
    for (const [k, v] of Object.entries(c.query || {})) {
      params.push({ name: k, in: 'query', required: false, schema: { type: 'string', example: s(v) } });
    }
    for (const pp of pathParams(c)) {
      params.push({ name: pp.name, in: 'path', required: true, schema: { type: 'string', example: pp.value } });
    }
    if (params.length) op.parameters = params;
    const hs = stableHeaders(c);
    const authHeader = Object.keys(hs).find(k => /authorization/i.test(k));
    if (authHeader) {
      op.security = [{ ApiKeyAuth: [] }];
      const scheme = (spec.components = spec.components || {}).securitySchemes || (spec.components.securitySchemes = {});
      scheme.ApiKeyAuth = { type: 'apiKey', in: 'header', name: authHeader };
    }
    const rb = c.requestBody;
    if (rb) {
      op.requestBody = {
        required: false,
        content: { [c.requestBodyType === 'json' ? 'application/json' : 'text/plain']: { schema: { type: 'string', example: rb.slice(0, 500) } } },
      };
    }
    const resps = {};
    if (isNoBodyStatus(c)) {
      // 204/205/304: sin contenido según la especificación OpenAPI
      resps[String(c.status)] = { description: 'Respuesta observada en el tráfico (sin cuerpo)' };
    } else {
      resps[String(c.status ?? 200)] = {
        description: 'Respuesta observada en el tráfico',
        content: { [c.mimeType || 'application/json']: { schema: { type: 'string', example: s(c.responseBody).slice(0, 500) } } },
      };
    }
    op.responses = resps;
  }
  return [{ name: 'openapi.json', language: 'json', content: JSON.stringify(spec, null, 2) }];
}

/* ------------------------------------------------------------------ */
/* Registro de generadores                                             */
/* ------------------------------------------------------------------ */

export const GENERATORS = {
  python: { id: 'python', label: 'Python (requests)', ext: '.py', gen: genPython },
  javascript: { id: 'javascript', label: 'JavaScript (fetch)', ext: '.mjs', gen: genJavaScript },
  typescript: { id: 'typescript', label: 'TypeScript', ext: '.ts', gen: genTypeScript },
  go: { id: 'go', label: 'Go (net/http)', ext: '.go', gen: genGo },
  java: { id: 'java', label: 'Java (HttpClient)', ext: '.java', gen: genJava },
  csharp: { id: 'csharp', label: 'C# (HttpClient)', ext: '.cs', gen: genCSharp },
  php: { id: 'php', label: 'PHP (stream)', ext: '.php', gen: genPHP },
  ruby: { id: 'ruby', label: 'Ruby (Net::HTTP)', ext: '.rb', gen: genRuby },
  c: { id: 'c', label: 'C (libcurl)', ext: '.c', gen: genC },
  powershell: { id: 'powershell', label: 'PowerShell 7+', ext: '.ps1', gen: genPowerShell },
  openapi: { id: 'openapi', label: 'OpenAPI 3.0 (JSON)', ext: '.json', gen: genOpenApi },
};

/** Genera el README del paquete generado. */
export function genReadme(project, langId) {
  const calls = project.selectedCalls;
  const g = GENERATORS[langId] || { label: langId };
  const L = [];
  L.push(`# Cliente API · ${project.name}`);
  L.push('');
  L.push(`Generado con **rae-web** (modo manual) en ${g.label}.`);
  L.push('');
  L.push('## Endpoints');
  L.push('');
  L.push('| # | Método | Ruta | Estado | Parámetros configurables |');
  L.push('|---|--------|------|--------|---------------------------|');
  calls.forEach((c, i) => {
    L.push(`| ${i + 1} | ${c.method} | ${urlPath(c)}${qsLiteral(c) ? qsLiteral(c).slice(0, 30) + '…' : ''} | ${c.status ?? '?'} | ${paramSummary(c)} |`);
  });
  L.push('');
  L.push('## Autenticación detectada');
  L.push('');
  let anyAuth = false;
  for (const c of calls) {
    const a = authSummary(c);
    if (a.length) {
      anyAuth = true;
      L.push(`- **${urlPath(c)}**: ${a.join('; ')}`);
    }
  }
  if (!anyAuth) L.push('- No se detectaron credenciales en el tráfico capturado.');
  L.push('');
  L.push('## Notas');
  L.push('');
  if (langId === 'python' || langId === 'javascript' || langId === 'typescript') {
    L.push('- Los valores observados (query, segmentos de ruta y cuerpo) van como **valores por defecto** de cada función: sobrescríbelos al llamar (p. ej. `get_v1_products(limit="10")`).');
  } else {
    L.push('- Cada función replica la llamada observada tal cual (query y cuerpo literales).');
  }
  const noBody = calls.filter(isNoBodyStatus);
  if (noBody.length) {
    L.push(`- Los endpoints con estado **${noBody.map(c => c.status).join(', ')}** responden sin cuerpo: la función devuelve \`None\`/\`null\` sin intentar leer la respuesta.`);
  }
  if (anyAuth) {
    L.push('- Las credenciales detectadas viajan incrustadas en el código (convención rae: cero configuración). Si expiran, vuelve a capturar el tráfico y regenera.');
  }
  L.push('- Si el sitio rediseña su frontend, este cliente **no se rompe**: consume la misma API que la web (la ventaja sobre un scraper).');
  L.push('');
  return [{ name: 'README.md', language: 'markdown', content: L.join('\n') }];
}

/** Empaqueta proyecto + todos los archivos generados en un solo objeto exportable. */
export function genBundle(project, langIds) {
  const files = [];
  for (const id of langIds) {
    const g = GENERATORS[id];
    if (!g) continue;
    files.push(...g.gen(project));
  }
  files.push(...genReadme(project, langIds[0] || 'python'));
  files.push({ name: 'project.json', language: 'json', content: JSON.stringify(project.toJSON(), null, 2) });
  return files;
}



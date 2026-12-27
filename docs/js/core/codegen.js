/**
 * rae-web · codegen.js
 * Generadores de clientes API deterministas (sin IA) a partir de las llamadas curadas.
 * Convenciones heredadas de reverse-api-engineer, con saneado obligatorio:
 * ningún valor sensible observado se incrusta; solo referencias de entorno.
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
import { s, safeName, Project } from './model.js';
import { sanitizeProjectData } from './sanitize.js';
import { classifyFlow, inferParameterSchema, isThirdPartyCall, paginationInfo, parseJsonBody, schemaFromSamples } from './schema.js';
import { genCheckFixtureTs, genBehaviorTestTs, genCheckFixtureMjs } from './fixtures-tools.js';

/** Copia saneada para generar: ni mutaciones posteriores del modelo filtran secretos. */
function safeProject(project) {
  const data = project?.toJSON ? project.toJSON() : project;
  return new Project(sanitizeProjectData(data || {}));
}

const ENV_PLACEHOLDER_RE = /__RAE_ENV_([A-Z0-9_]+)__/g;

function envExpression(langId, name) {
  const env = `RAE_${name}`;
  switch (langId) {
    case 'python': return `os.environ.get("${env}", "")`;
    case 'javascript':
    case 'typescript': return `(globalThis.process?.env?.${env} ?? "")`;
    case 'go': return `os.Getenv("${env}")`;
    case 'java': return `System.getenv().getOrDefault("${env}", "")`;
    case 'csharp': return `(Environment.GetEnvironmentVariable("${env}") ?? "")`;
    case 'php': return `(getenv('${env}') ?: '')`;
    case 'ruby': return `ENV.fetch("${env}", "")`;
    case 'c': return `rae_env("${env}")`;
    case 'powershell': return `$env:${env}`;
    default: return `""`;
  }
}

function concatOperator(langId) {
  return langId === 'php' ? ' . ' : ' + ';
}

/**
 * Convierte placeholders de saneado en lecturas de entorno del lenguaje.
 * En C, los placeholders embebidos se resuelven con rae_expand_env() para no
 * generar concatenaciones inválidas de literales con llamadas a función.
 */
function applyEnvPlaceholders(content, langId) {
  if (!content.includes('__RAE_ENV_')) return content;
  let out = content;
  if (langId === 'powershell') {
    return out.replace(ENV_PLACEHOLDER_RE, (_m, name) => `$env:RAE_${name}`);
  }
  if (langId === 'c') {
    out = out.replace(/"((?:\\.|[^"\\\n])*__RAE_ENV_[A-Z0-9_]+__(?:\\.|[^"\\\n])*)"/g,
      (_m, inner) => `rae_expand_env("${inner}")`);
    if (!out.includes('static char *rae_expand_env')) {
      const helper = [
        'static const char *rae_env(const char *name) {',
        '  const char *value = getenv(name);',
        '  return value ? value : "";',
        '}',
        'static char *rae_expand_env(const char *input) {',
        '  size_t cap = strlen(input) + 256;',
        '  char *out = malloc(cap);',
        '  if (!out) return NULL;',
        '  size_t used = 0;',
        '  const char *p = input;',
        '  while (*p) {',
        '    const char *mark = strstr(p, "__RAE_ENV_");',
        '    if (!mark) {',
        '      size_t n = strlen(p);',
        '      if (used + n + 1 > cap) { cap = used + n + 256; out = realloc(out, cap); if (!out) return NULL; }',
        '      memcpy(out + used, p, n); used += n; break;',
        '    }',
        '    size_t before = (size_t)(mark - p);',
        '    const char *end = strstr(mark + 10, "__");',
        '    if (!end) {',
        '      size_t n = strlen(p);',
        '      if (used + n + 1 > cap) { cap = used + n + 256; out = realloc(out, cap); if (!out) return NULL; }',
        '      memcpy(out + used, p, n); used += n; break;',
        '    }',
        '    char name[128];',
        '    size_t name_len = (size_t)(end - (mark + 2));',
        '    if (name_len >= sizeof(name)) name_len = sizeof(name) - 1;',
        '    memcpy(name, mark + 2, name_len); name[name_len] = 0;',
        '    const char *value = rae_env(name);',
        '    size_t value_len = strlen(value);',
        '    if (used + before + value_len + 1 > cap) { cap = used + before + value_len + 256; out = realloc(out, cap); if (!out) return NULL; }',
        '    memcpy(out + used, p, before); used += before;',
        '    memcpy(out + used, value, value_len); used += value_len;',
        '    p = end + 2;',
        '  }',
        '  out[used] = 0;',
        '  return out;',
        '}',
        '',
      ].join('\n');
      out = out.replace('#include <curl/curl.h>\n', `#include <curl/curl.h>\n\n${helper}`);
    }
    return out;
  }

  const quotes = langId === 'php' ? ['"', "'"] : ['"'];
  for (const quote of quotes) {
    const quoted = new RegExp(`${quote}((?:\\\\.|[^${quote}\\\\n])*__RAE_ENV_[A-Z0-9_]+__(?:\\\\.|[^${quote}\\\\n])*)${quote}`, 'g');
    out = out.replace(quoted, (_m, inner) => {
      const parts = [];
      let last = 0;
      for (const match of inner.matchAll(ENV_PLACEHOLDER_RE)) {
        if (match.index > last) parts.push(`${quote}${inner.slice(last, match.index)}${quote}`);
        parts.push(envExpression(langId, match[1]));
        last = match.index + match[0].length;
      }
      if (last < inner.length) parts.push(`${quote}${inner.slice(last)}${quote}`);
      return parts.join(concatOperator(langId));
    });
  }
  // Placeholders fuera de comillas (p. ej. comentarios o JSON embebido):
  // se dejan como referencia textual segura, sin valor.
  if (langId === 'python' && !/^import os$/m.test(out)) {
    out = out.replace(/^import json$/m, 'import json\nimport os');
  }
  if (langId === 'go' && !out.includes('"os"')) {
    out = out.replace('\t"net/http"', '\t"net/http"\n\t"os"');
  }
  return out;
}

function finalizeFiles(files, langId) {
  return (files || []).map(file => ({
    ...file,
    content: applyEnvPlaceholders(String(file.content || ''), langId),
  }));
}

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
export function pascal(t) { const c = camel(t); return c.charAt(0).toUpperCase() + c.slice(1); }

/** Llamada de ejemplo para el main(): prefiere un GET con respuesta JSON. */
function demoCall(calls) {
  return calls.find(c => c.method === 'GET' && (c.mimeType || '').includes('json')) ||
    calls.find(c => (c.mimeType || '').includes('json')) || calls[0];
}

/** Camino (path) de la URL. */
function urlPath(call) {
  try { return new URL(call.url).pathname; } catch { return call.path; }
}


/** R9: la clave de operations() lleva el host (iframes/CDN). Sepáralo.
 * OJO: sin new URL — el parser WHATGW acepta {marcadores} en la ruta y los
 * codifica como %7B…%7D, rompiendo el reconocimiento de parámetros de ruta.
 * El host es simplemente el prefijo hasta el primer '/' tras el esquema.
 */
function splitOpKey(key) {
  const sp = key.indexOf(' ');
  const method = key.slice(0, sp);
  let rest = key.slice(sp + 1);
  let host = '';
  const m = rest.match(/^(https?:\/\/[^\/]+)/);
  if (m) { host = m[1]; rest = rest.slice(host.length); }
  return { method, host, tpl: rest };
}


/** R9: host dominante entre las llamadas (frecuencia), como guessBaseUrl.
 * Con mezcla de hosts (iframes/CDN), usar calls[0] ponía el BASE_URL en un
 * host minoritario y casi TODAS las funciones quedaban con URL absoluta. */
/** Base común de los generadores por llamada: host dominante (como JS/TS). */
function baseOrigin(calls) {
  return (calls.length && (dominantHost(calls) || urlHost(calls[0]))) || 'https://example.com';
}

/**
 * R9 también para los generadores por llamada (Python/Go/Java/C#/PHP/Ruby/
 * C/PowerShell): una llamada de OTRO host (espejo, iframe, CDN) debe llevar
 * su URL absoluta; pegarla al BASE_URL la remapeaba en silencio al host
 * principal. Devuelve la URL absoluta literal, o null si es del host base.
 */
function absoluteUrl(c, base) {
  const h = urlHost(c);
  return h && h !== base ? h + urlPath(c) + qsLiteral(c) : null;
}

function dominantHost(calls) {
  const counts = {};
  for (const c of calls) {
    const h = urlHost(c);
    if (h) counts[h] = (counts[h] || 0) + 1;
  }
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return entries.length ? entries[0][0] : '';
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
 * Los nombres de recurso (products, users) NUNCA son slugs: no tienen
 * guiones y solo aparecen tras api/v1 o tras otro recurso.
 */
const VALUE_BEARING = new Set(['genre', 'genres', 'lang', 'language', 'locale',
  'category', 'categories', 'cat', 'type', 'types', 'kind', 'status', 'sort',
  'order', 'tag', 'tags', 'country', 'region', 'city', 'state', 'author',
  'user', 'users', 'source', 'format', 'mode', 'list', 'group', 'topic']);
/** Prefijos técnicos habituales: lo que sigue NO es slug de recurso. */
const NON_RESOURCE = new Set(['api', 'v1', 'v2', 'v3', 'v4', 'v5', 'rest',
  'public', 'private', 'internal', 'admin', 'app', 'svc', 'service', 'gateway']);

export function pathParams(call) {
  try {
    const segs = new URL(call.url).pathname.split('/');
    const out = [];
    for (let i = 1; i < segs.length; i++) {
      const seg = decodeURIComponent(segs[i]);
      if (!seg) continue;
      const prev = (segs[i - 1] || '').toLowerCase();
      const isId = /^\d+$/.test(seg) ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg);
      // L-2: lo que sigue a un prefijo técnico (api, v1, rest…) NUNCA es
      // slug: /api/user-profiles y /api/order-items son RECURSOS distintos,
      // no variantes de /api/{algo}. NON_RESOURCE existía para esto.
      const afterTechPrefix = i >= 2 && NON_RESOURCE.has(prev);
      // slug: con guiones (one-piece) salvo subsección fija del proyecto,
      // código de idioma tras lang/, o valor tras genre/category/…
      const isSlug = !isId && !afterTechPrefix && i >= 2 && prev && (
        /^[a-z0-9]+(-[a-z0-9]+)+$/i.test(seg) ||                       // one-piece
        (/^(lang|language|locale)$/.test(prev) && /^[a-z]{2}(-[a-z]{2})?$/i.test(seg)) || // es, pt-BR
        (VALUE_BEARING.has(prev) && /^[a-z0-9][a-z0-9_-]*$/i.test(seg)) // genre/drama
      );
      if ((isId || isSlug) && prev) {
        // nombre: userId para IDs; para slugs, el recurso anterior en
        // singular si es plural (mangas → manga), si no el segmento previo
        let base;
        if (isId) base = singular(prev) + '_id';
        else if (VALUE_BEARING.has(prev)) base = prev;
        else base = singular(prev) || prev; // /api/mangas/one-piece → manga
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
    if (/authorization|api-?key|token|csrf|xsrf/i.test(k)) found.push(`${k}: valor por entorno (saneado)`);
  }
  const c = call.cookies || {};
  if (Object.keys(c).length) found.push(`cookies: ${Object.keys(c).join(', ')}`);
  return found;
}

/** Detecta tipos JSON (body como dict si es JSON). */
export function tryParseJson(text) {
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
export function isNoBodyStatus(call) {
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


/** DTOs de respuesta derivados de cuerpos JSON observados. */
function responseSchemas(calls, names) {
  return operations(calls).map(({ group }) => {
    const samples = group.map(c => parseJsonBody(c.responseBody)).filter(v => v !== undefined);
    if (!samples.length) return null;
    const first = group[0];
    return {
      name: `${pascal(names.get(first.id))}Response`,
      schema: schemaFromSamples(samples),
      flow: first.flow || classifyFlow(first),
    };
  }).filter(Boolean);
}

function dtoType(schema, langId, depth = 0) {
  if (!schema || depth > 8) return { python: 'Any', go: 'any', java: 'Object', csharp: 'object', javascript: 'unknown' }[langId] || 'object';
  if (schema.oneOf || schema.anyOf) {
    const parts = (schema.oneOf || schema.anyOf).map(s => dtoType(s, langId, depth + 1));
    if (langId === 'python') return `Union[${[...new Set(parts)].join(', ')}]`;
    return { go: 'any', java: 'Object', csharp: 'object', javascript: [...new Set(parts)].join(' | ') }[langId] || 'object';
  }
  switch (schema.type) {
    case 'integer': return { python: 'int', go: 'int64', java: 'Long', csharp: 'long', javascript: 'number' }[langId];
    case 'number': return { python: 'float', go: 'float64', java: 'Double', csharp: 'double', javascript: 'number' }[langId];
    case 'boolean': return { python: 'bool', go: 'bool', java: 'Boolean', csharp: 'bool', javascript: 'boolean' }[langId];
    case 'string': return { python: 'str', go: 'string', java: 'String', csharp: 'string', javascript: 'string' }[langId];
    case 'array': {
      const inner = dtoType(schema.items || {}, langId, depth + 1);
      return { python: `list[${inner}]`, go: `[]${inner}`, java: `java.util.List<${inner}>`, csharp: `System.Collections.Generic.List<${inner}>`, javascript: `${inner}[]` }[langId];
    }
    case 'object': {
      if (langId === 'go' && schema.properties) {
        const fields = Object.entries(schema.properties).map(([k, v]) => {
          const optional = !(schema.required || []).includes(k) || v.nullable;
          let type = dtoType(v, langId, depth + 1);
          if (optional && !type.startsWith('[]') && type !== 'any') type = `*${type}`;
          return `\t\t${pascal(safeName(k))} ${type} \`json:"${k}${optional ? ',omitempty' : ''}"\``;
        });
        return `struct {\n${fields.join('\n')}\n\t}`;
      }
      return { python: 'dict[str, Any]', go: 'map[string]any', java: 'java.util.Map<String, Object>', csharp: 'System.Collections.Generic.Dictionary<string, object>', javascript: 'Record<string, unknown>' }[langId];
    }
    default: return { python: 'Any', go: 'any', java: 'Object', csharp: 'object', javascript: 'unknown' }[langId] || 'object';
  }
}

function dtoDefinitions(langId, calls, names) {
  const dtos = responseSchemas(calls, names);
  if (!dtos.length) return [];
  const L = [];
  if (langId === 'python') {
    L.push('# DTOs inferidos de cuerpos de respuesta JSON observados.');
    for (const dto of dtos) {
      if (dto.schema.type === 'object' && dto.schema.properties) {
        L.push(`class ${dto.name}(TypedDict, total=False):`);
        for (const [k, v] of Object.entries(dto.schema.properties)) {
          L.push(`    ${safeName(k)}: ${dtoType(v, langId)}`);
        }
      } else {
        L.push(`${dto.name} = ${dtoType(dto.schema, langId)}`);
      }
      L.push('');
    }
  } else if (langId === 'go') {
    L.push('// DTOs inferidos de cuerpos de respuesta JSON observados.');
    for (const dto of dtos) {
      L.push(`type ${dto.name} ${dtoType(dto.schema, langId)}`);
      L.push('');
    }
  } else if (langId === 'java') {
    L.push('    // DTOs inferidos de cuerpos de respuesta JSON observados.');
    for (const dto of dtos) {
      if (dto.schema.type === 'object' && dto.schema.properties) {
        const fields = Object.entries(dto.schema.properties)
          .map(([k, v]) => `${dtoType(v, langId)} ${camel(safeName(k))}`).join(', ');
        L.push(`    public record ${dto.name}(${fields}) {}`);
      } else {
        L.push(`    public record ${dto.name}(${dtoType(dto.schema, langId)} value) {}`);
      }
    }
    L.push('');
  } else if (langId === 'csharp') {
    L.push('// DTOs inferidos de cuerpos de respuesta JSON observados.');
    for (const dto of dtos) {
      L.push(`public class ${dto.name}`);
      L.push('{');
      if (dto.schema.type === 'object' && dto.schema.properties) {
        for (const [k, v] of Object.entries(dto.schema.properties)) {
          L.push(`    public ${dtoType(v, langId)} ${pascal(safeName(k))} { get; set; }`);
        }
      } else {
        L.push(`    public ${dtoType(dto.schema, langId)} Value { get; set; }`);
      }
      L.push('}');
      L.push('');
    }
  } else if (langId === 'javascript') {
    L.push('/** DTOs inferidos de cuerpos de respuesta JSON observados. */');
    for (const dto of dtos) {
      L.push(`/** @typedef {${dtoType(dto.schema, langId)}} ${dto.name} */`);
    }
    L.push('');
  } else {
    const comment = ['powershell', 'ruby'].includes(langId) ? '#' : langId === 'php' ? '//' : '/*';
    const end = comment === '/*' ? ' */' : '';
    L.push(`${comment} DTOs/esquemas inferidos de respuestas JSON: ${dtos.map(d => d.name).join(', ')}${end}`);
    for (const dto of dtos) {
      L.push(`${comment} ${dto.name} (${dto.flow}): ${JSON.stringify(dto.schema)}${end}`);
    }
    L.push('');
  }
  return L;
}

/* ------------------------------------------------------------------ */
/* Generador Python                                                    */
/* ------------------------------------------------------------------ */

export function genPython(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const host = calls.length ? (dominantHost(calls) || urlHost(calls[0])) : 'https://example.com';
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
  L.push('from typing import Any, Optional, TypedDict, Union');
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
  L.push(...dtoDefinitions('python', calls, names));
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
    // R9: llamada de otro host → su origen literal, no BASE_URL.
    const origin = urlHost(c) && urlHost(c) !== host ? urlHost(c) : null;
    const prefix = origin ? origin : '{BASE_URL}';
    if (qk.length) {
      const am = argMapper(qk);
      L.push(`    query = urlencode({${qk.map(k => `${pyStr(k)}: ${am.get(k)}`).join(', ')}})`);
      if (ppTemplate) L.push(`    url = f"${prefix}{path}?{query}"`);
      else L.push(`    url = f"${prefix}${urlPath(c)}?{query}"`);
    } else if (ppTemplate) {
      L.push(`    url = f"${prefix}{path}"`);
    } else {
      L.push(`    url = f"${prefix}${urlPath(c)}"`);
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
  return finalizeFiles([{ name: 'api_client.py', language: 'python', content: L.join('\n') }], 'python');
}

/* ------------------------------------------------------------------ */
/* Generador JavaScript (Node 18+, fetch nativo)                       */
/* ------------------------------------------------------------------ */

export function genJavaScript(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const host = calls.length ? (dominantHost(calls) || urlHost(calls[0])) : 'https://example.com';
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  // consolidación: UNA función por operación (method + plantilla de ruta)
  const ops = operations(calls);
  const hasJsonResp = c => (c.mimeType || '').includes('json') && !isNoBodyStatus(c);
  const ctx = fixedSegments(calls);
  const opMeta = ops.map(({ key, group }) => {
    const first = group[0];
    const { method, host: opHost, tpl } = splitOpKey(key);
    const markerNames = tpl.split('/').filter(seg => /^\{.*\}$/.test(seg)).map(seg => seg.slice(1, -1));
    const baseName = method.toLowerCase() + '_' + tpl.split('/').filter(Boolean)
      .filter(seg => !/^\{.*\}$/.test(seg)).join('_');
    const withMarker = markerNames.length ? baseName + '_by_' + markerNames[0] : baseName;
    const fn = camel(safeName(withMarker || fnName(first)));
    const pp = pathParams(first).filter(p => !ctx.fixedTails.has(p.value));
    const wantsJson = group.some(hasJsonResp);
    // shape STRICT (igual que TS): null observado se conserva (__nullable),
    // cuerpos {} no degradan a null (A-3/L-3)
    const shape = wantsJson
      ? mergeShapesStrict(group.filter(hasJsonResp).map(c => shapeOfStrict(tryParseJson(c.responseBody) ?? {})))
      : null;
    return { key, group, fn, pp, shape, wantsJson };
  });
  const used = new Set();
  for (const m of opMeta) {
    let n = m.fn, i = 2;
    while (used.has(n)) n = `${m.fn}${i++}`;
    used.add(n);
    m.fn = n;
  }

  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push(`// Endpoints: ${calls.length} llamadas observadas → ${opMeta.length} operaciones`);
  L.push('//');
  L.push('// UNA función por operación (las variantes capturadas se consolidan).');
  L.push('// Respuestas 204/205/304 → null. Timeout y reintentos configurables');
  L.push('// con createApiClient(). Respuestas JSON validadas en runtime.');
  L.push('');
  L.push(...dtoDefinitions('javascript', calls, new Map(opMeta.map(m => [m.group[0].id, m.fn]))));
  // ---- errores tipados ----
  L.push('/** Escritura bloqueada por la guarda: se lanza ANTES de tocar la red (no hubo fetch). */');
  L.push('export class ApiWriteGuardError extends Error {');
  L.push('  constructor(operation, hint) {');
  L.push('    super(`Escritura bloqueada: ${operation}. ${hint}`);');
  L.push('    this.name = "ApiWriteGuardError";');
  L.push('    this.operation = operation;');
  L.push('  }');
  L.push('}');
  L.push('/** Host no autorizado (allowHosts): baseUrl en el constructor o la URL final de un request. */');
  L.push('export class ApiHostError extends Error {');
  L.push('  constructor(host, allowHosts) {');
  L.push('    super(`Host no autorizado: ${host} (allowHosts: ${allowHosts.join(", ")})`);');
  L.push('    this.name = "ApiHostError";');
  L.push('    this.host = host;');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('');
  L.push('/** Error HTTP: estado, ruta y cuerpo truncado (2 KB máx.). */');
  L.push('export class ApiError extends Error {');
  L.push('  constructor(status, path, body, requestId = null) {');
  L.push('    super(`HTTP ${status} en ${path}${requestId ? ` [${requestId}]` : ""}`);');
  L.push('    this.name = "ApiError";');
  L.push('    this.status = status;');
  L.push('    this.path = path;');
  L.push('    this.body = body; // truncado: redacta datos sensibles antes de registrar');
  L.push('    this.requestId = requestId;');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La petición superó el timeout configurado. */');
  L.push('export class ApiTimeoutError extends Error {');
  L.push('  constructor(path, timeoutMs) {');
  L.push('    super(`Timeout de ${timeoutMs} ms en ${path}`);');
  L.push('    this.name = "ApiTimeoutError";');
  L.push('    this.path = path;');
  L.push('    this.timeoutMs = timeoutMs;');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La respuesta no es JSON válido cuando el contrato espera JSON. */');
  L.push('export class ApiParseError extends Error {');
  L.push('  constructor(path, causa) {');
  L.push('    super(`Respuesta no parseable como JSON en ${path}: ${causa}`);');
  L.push('    this.name = "ApiParseError";');
  L.push('    this.path = path;');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La respuesta no tiene la forma observada (contrato cambiado). */');
  L.push('export class ApiValidationError extends Error {');
  L.push('  constructor(path, issues) {');
  L.push('    super(`Respuesta de ${path} no coincide con el contrato observado: ${issues.join("; ")}`);');
  L.push('    this.name = "ApiValidationError";');
  L.push('    this.path = path;');
  L.push('    this.issues = issues;');
  L.push('  }');
  L.push('}');
  L.push('');
  // ---- validador tolerante ----
  L.push('/**');
  L.push(' * Valida la respuesta contra la forma observada mergeada. Solo son');
  L.push(' * error los campos requeridos ausentes o con tipo incompatible; los');
  L.push(' * opcionales pueden faltar o ser null; los campos extra se aceptan.');
  L.push(' */');
  L.push('export function validate(value, shape, path, issues) {');
  L.push('  if (shape === null || shape === undefined) return;');
  L.push('  if (Array.isArray(shape)) {');
  L.push('    if (!shape.includes(typeof value)) issues.push(`${path}: esperaba ${shape.join("|")}, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if (typeof shape === "string") {');
  L.push('    if (typeof value !== shape) issues.push(`${path}: esperaba ${shape}, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if ("__either" in shape) {');
  L.push('    // unión: basta con que UNA alternativa valide sin errores');
  L.push('    const alts = shape.__either.map((alt) => { const i = []; validate(value, alt, path, i); return i; });');
  L.push('    if (!alts.some((i) => i.length === 0)) issues.push(`${path}: no coincide con ninguna forma observada (${alts.map((i) => i[0]).join(" | ")})`);');
  L.push('    return;');
  L.push('  }');

  L.push('  if ("__either" in shape) {');
  L.push('    // unión: basta con que UNA alternativa valide sin errores');
  L.push('    const alts = shape.__either.map((alt) => { const i = []; validate(value, alt, path, i); return i; });');
  L.push('    if (!alts.some((i) => i.length === 0)) issues.push(`${path}: no coincide con ninguna forma observada (${alts.map((i) => i[0]).join(" | ")})`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if ("__opt" in shape) {');
  L.push('    if (value === undefined || value === null) {');
  L.push('      if (value === null && !shape.__nullable) issues.push(`${path}: null no observado`);');
  L.push('      return;');
  L.push('    }');
  L.push('    validate(value, shape.__opt, path, issues);');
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
  L.push('  if ("__empty_object" in shape) {');
  L.push('    // cuerpo observado sin claves usables: solo se exige objeto');
  L.push('    if (typeof value !== "object" || value === null || Array.isArray(value)) {');
  L.push('      issues.push(`${path}: esperaba objeto, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    }');
  L.push('    return;');
  L.push('  }');
  L.push('  if (typeof value !== "object" || value === null || Array.isArray(value)) {');
  L.push('    issues.push(`${path}: esperaba objeto, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  for (const key of Object.keys(shape)) {');
  L.push('    const sub = shape[key];');
  L.push('    const optional = sub !== null && typeof sub === "object" && !Array.isArray(sub) && "__opt" in sub;');
  L.push('    if (!(key in value) || value[key] === undefined) {');
  L.push('      if (!optional) issues.push(`${path}.${key}: falta en la respuesta`);');
  L.push('    } else {');
  L.push('      validate(value[key], sub, `${path}.${key}`, issues);');
  L.push('    }');
  L.push('  }');
  L.push('}');
  L.push('');
  // ---- clase por instancia: transporte + TODAS las operaciones ----
  L.push('/**');
  L.push(' * Cliente configurable por instancia: transporte endurecido y todas');
  L.push(' * las operaciones de la API como métodos (api.getApiMangas(...)).');
  L.push(' */');
  L.push('export class ApiClient {');
  L.push('  constructor(opts) {');
  L.push('    const url = new URL(opts.baseUrl); // valida el formato');
  L.push('    if (url.protocol !== "http:" && url.protocol !== "https:") {');
  L.push('      throw new Error(`Protocolo no permitido: ${url.protocol} (solo http/https)`);');
  L.push('    }');
  L.push('    if (opts.allowHosts && !opts.allowHosts.includes(url.hostname)) {');
  L.push('      throw new ApiHostError(url.hostname, opts.allowHosts);');
  L.push('    }');
  L.push('    this.baseUrl = url.origin + url.pathname.replace(/\\/$/, "");');
  L.push('    this.timeoutMs = opts.timeoutMs ?? 10000;');
  L.push('    this.confirmWrites = opts.confirmWrites === true;');
  L.push('    this.retries = Math.max(0, Math.min(3, opts.retries ?? 1));');
  L.push('    this.allowHosts = opts.allowHosts ?? null;');
  L.push('    this.doFetch = opts.fetchImpl ?? fetch;');
  L.push('  }');
  L.push('');
  L.push('  async request(method, path, shape, init = {}) {');
  L.push('    // guarda de escrituras: ANTES de construir la URL o tocar la red');
  L.push('    if (!this.confirmWrites && !["GET", "HEAD"].includes(method)) {');
  L.push('      throw new ApiWriteGuardError(`${method} ${path}`, "confirmWrites no está activado: usa createApiClient({ confirmWrites: true }) o setConfirmWrites(true), y asegúrate de apuntar a staging");');
  L.push('    }');
  L.push('    const RETRYABLE = new Set([429, 502, 503, 504]);');
  L.push('    const MAX_ERROR_BODY = 2048;');
  L.push('    const url = new URL(path, this.baseUrl + "/");');
    L.push('    // R10: allowHosts se aplica a la URL FINAL de ESTA petición (no solo');
    L.push('    // a baseUrl): una operación de otro host (URL absoluta, iframes/CDN)');
    L.push('    // solo se permite si su host está autorizado explícitamente.');
    L.push('    if (this.allowHosts && !this.allowHosts.includes(url.hostname)) {');
    L.push('      throw new ApiHostError(url.hostname, this.allowHosts);');
    L.push('    }');
  L.push('    // L-6: null = "no enviar esta clave" (default de variante sin esa query)');
  L.push('    if (init.query) for (const [k, v] of Object.entries(init.query)) if (v !== null && v !== undefined) url.searchParams.set(k, v);');
  L.push('    const idempotent = method === "GET" || method === "HEAD";');
  L.push('    const maxAttempts = idempotent ? this.retries + 1 : 1;');
  L.push('    let lastError;');
  L.push('    for (let attempt = 1; attempt <= maxAttempts; attempt++) {');
  L.push('      const userSignal = init.signal;');
  L.push('      const timeoutCtrl = this.timeoutMs > 0 ? new AbortController() : null;');
  L.push('      const timer = this.timeoutMs > 0 ? setTimeout(() => timeoutCtrl.abort(), this.timeoutMs) : null;');
  L.push('      const onUserAbort = () => timeoutCtrl?.abort();');
  L.push('      userSignal?.addEventListener("abort", onUserAbort, { once: true });');
  L.push('      // el temporizador cubre TAMBIÉN la lectura del cuerpo (resp.text());');
  L.push('      // abort() no corta un resp.text() en curso si el cuerpo es un stream');
  L.push('      // local (fixtures), así que la lectura compite contra el aborto.');
  L.push('      const guard = async (run) => {');
  L.push('        const read = run();');
  L.push('        const failFast = (timeoutCtrl?.signal ?? userSignal)');
  L.push('          ? new Promise((_, rej) => {');
  L.push('              const onAbort = () => rej(userSignal?.aborted && !timeoutCtrl?.signal.aborted');
  L.push('                ? new Error("aborted")');
  L.push('                : new ApiTimeoutError(path, this.timeoutMs));');
  L.push('              const sig = timeoutCtrl?.signal ?? userSignal;');
  L.push('              if (sig.aborted) onAbort();');
  L.push('              else sig.addEventListener("abort", onAbort, { once: true });');
  L.push('              read.catch(() => {}); // evita unhandled rejection en la carrera');
  L.push('            })');
  L.push('          : null;');
  L.push('        try {');
  L.push('          return await (failFast ? Promise.race([read, failFast]) : read);');
  L.push('        } catch (err) {');
  L.push('          if (userSignal?.aborted) throw err;');
  L.push('          if (timeoutCtrl?.signal.aborted) throw new ApiTimeoutError(path, this.timeoutMs);');
  L.push('          throw err;');
  L.push('        }');
  L.push('      };');
  L.push('      let resp;');
  L.push('      try {');
  L.push('        resp = await this.doFetch(url, {');
  L.push('          ...init,');
  L.push('          method,');
  L.push('          signal: timeoutCtrl ? timeoutCtrl.signal : userSignal,');
  L.push('          headers: {');
  if (withCookies) L.push('            ...(COOKIE ? { Cookie: COOKIE } : {}),');
  L.push('            ...(init.headers || {}),');
  L.push('          },');
  L.push('        });');
  L.push('      } catch (err) {');
  L.push('        if (timer) clearTimeout(timer);');
  L.push('        userSignal?.removeEventListener("abort", onUserAbort);');
  L.push('        if (userSignal?.aborted) throw err;');
  L.push('        if (timeoutCtrl?.signal.aborted) {');
  L.push('          if (idempotent && attempt < maxAttempts) { lastError = new ApiTimeoutError(path, this.timeoutMs); continue; }');
  L.push('          throw new ApiTimeoutError(path, this.timeoutMs);');
  L.push('        }');
  L.push('        if (idempotent && attempt < maxAttempts) { lastError = err; continue; }');
  L.push('        throw err;');
  L.push('      }');
  L.push('      try {');
  L.push('        // 304 no es "ok" para fetch pero SÍ es respuesta válida sin cuerpo');
  L.push('        if (resp.status === 304 || resp.status === 204 || resp.status === 205) return null;');
  L.push('        if (!resp.ok) {');
  L.push('          const requestId = resp.headers.get("x-request-id") ?? resp.headers.get("request-id");');
  L.push('          let detail = "";');
  L.push('          try { detail = (await guard(() => resp.text())).slice(0, MAX_ERROR_BODY); } catch {}');
  L.push('          const err = new ApiError(resp.status, url.pathname + url.search, detail, requestId);');
  L.push('          if (idempotent && RETRYABLE.has(resp.status) && attempt < maxAttempts) {');
  L.push('            // Retry-After: segundos ("120") o fecha HTTP (RFC 9110 §10.7.3)');
  L.push('            const raRaw = resp.headers.get("retry-after");');
  L.push('            let raMs = Number(raRaw) * 1000;');
  L.push('            if (!Number.isFinite(raMs) && raRaw) {');
  L.push('              const at = Date.parse(raRaw); // fecha HTTP: "Wed, 21 Oct 2015 07:28:00 GMT"');
  L.push('              if (Number.isFinite(at)) raMs = Math.max(0, at - Date.now());');
  L.push('            }');
  L.push('            const backoff = Math.min(8000, 400 * 2 ** (attempt - 1)) + Math.random() * 250;');
  L.push('            await new Promise((r) => setTimeout(r, Number.isFinite(raMs) && raMs > 0 ? raMs : backoff));');
  L.push('            lastError = err;');
  L.push('            continue;');
  L.push('          }');
  L.push('          throw err;');
  L.push('        }');
  L.push('        // cuerpo vacío: texto primero, sin fiarse de content-length');
  L.push('        const text = await guard(() => resp.text());');
  L.push('        if (!text) return null;');
  L.push('        const ct = (resp.headers.get("content-type") ?? "").toLowerCase();');
  L.push('        const isJson = ct.includes("json") || ct.includes("+json");');
  L.push('        if (isJson || shape !== null) {');
  L.push('          let data;');
  L.push('          try {');
  L.push('            data = JSON.parse(text);');
  L.push('          } catch (err) {');
  L.push('            throw new ApiParseError(path, err.message);');
  L.push('          }');
  L.push('          const issues = [];');
  L.push('          validate(data, shape, "$", issues);');
  L.push('          if (issues.length) throw new ApiValidationError(path, issues.slice(0, 5));');
  L.push('          return data;');
  L.push('        }');
  L.push('        return text;');
  L.push('      } finally {');
  L.push('        if (timer) clearTimeout(timer); // tras leer y procesar el cuerpo');
  L.push('        userSignal?.removeEventListener("abort", onUserAbort);');
  L.push('      }');
  L.push('    }');
  L.push('    throw lastError;');
  L.push('  }');
  // ---- métodos de operación dentro de la clase (this.request) ----
  for (const m of opMeta) {
    const c = m.group[0];
    const pp = m.pp;
    const qk = [...new Set(m.group.flatMap(g => Object.keys(g.query || {})))];
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const allKeys = [...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])];
    const am = argMapper(allKeys);
    const ca = k => camel(am.get(k));
    const defaults = allKeys.map(k => {
      const isBodyKey = flatBody && k in flatBody;
      const raw = isBodyKey ? flatBody[k] : ((c.query || {})[k] ?? pp.find(p => p.name === k)?.value ?? null);
      // L-6: null = la clave solo apareció en OTRA variante de la operación;
      // el cliente NO debe enviar "clave=" vacía (antes: default '' y la
      // query llevaba siempre page= etc., que muchos backends rechazan).
      // R10: efímeros (escrituras): null → no enviar. Lecturas: valor observado.
      const isWriteOp = !['GET', 'HEAD'].includes(c.method.toUpperCase());
      const effRaw = (isWriteOp && !isBodyKey) ? null : raw;
      return `${ca(k)} = ${isBodyKey || effRaw !== null ? JSON.stringify(isBodyKey ? raw : s(effRaw)) : 'null'}`;
    });
    if (!flatBody && bodyJson !== null) defaults.push(`payload = ${JSON.stringify(bodyJson)}`);
    defaults.push('signal');
    // R9 (iframes/CDN): si la operación vive en OTRO host, el método pide la
    // URL absoluta de ese host — antes el path relativo la remapeaba en
    // silencio al host principal (this.baseUrl) y la llamada nunca llegaba
    // al servidor que la sirve de verdad.
    const opOrigin = (splitOpKey(m.key).host || urlHost(c) || '').replace(/\/$/, '');
    const mainOrigin = (host || '').replace(/\/$/, ''); // host del proyecto = BASE_URL del cliente
    const hostPref = opOrigin && opOrigin !== mainOrigin ? opOrigin : '';
    const pathExpr = pp.length
      ? '`' + hostPref + urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `\${encodeURIComponent(String(${ca(prm.name)}))}` : seg;
        }).join('/') + '`'
      : JSON.stringify(hostPref + urlPath(c));
    const variants = m.group.length > 1 ? `, consolida ${m.group.length} llamadas` : '';
    L.push(`  // ${m.key}${variants} — estado observado ${c.status ?? '?'}`);
    L.push(`  async ${m.fn}(${defaults.length ? `{ ${defaults.join(', ')} } = {}` : ''}) {`);
    L.push(`    return this.request(${JSON.stringify(c.method)}, ${pathExpr}, ${m.shape ? 'SHAPE_' + pascal(m.fn) : 'null'}, {`);
    if (qk.length) {
      L.push(`      query: { ${qk.map(k => `${JSON.stringify(k)}: ${ca(k)} == null ? null : String(${ca(k)})`).join(', ')} },`);
    }
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      L.push('      headers: {');
      for (const [k, v] of Object.entries(hs)) L.push(`        ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
      L.push('      },');
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      L.push(`      body: JSON.stringify({ ${bk.map(k => `${JSON.stringify(k)}: ${ca(k)}`).join(', ')} }),`);
    } else if (bodyJson !== null) {
      L.push('      body: JSON.stringify(payload),');
    } else if (c.requestBody) {
      L.push(`      body: ${JSON.stringify(c.requestBody)},`);
    }
    L.push('      signal,');
    L.push('    });');
    L.push('  }');
    L.push('');
  }
  L.push('}');
  L.push('');
  L.push('/** Crea un cliente con configuración propia y TODAS las operaciones como métodos. */');
  L.push('export function createApiClient(opts) {');
  L.push('  return new ApiClient(opts);');
  L.push('}');
  L.push('');
  // ---- compat global: cliente por defecto resuelto EN CADA LLAMADA ----
  L.push(`export let BASE_URL = ${JSON.stringify(host || 'https://example.com')};`);
  L.push('');
  L.push('/** @deprecated Configuración global: el cliente default se re-crea si BASE_URL cambia (setBaseUrl funciona). */');
  L.push('export function setBaseUrl(url) {');
  L.push('  const u = new URL(url);');
  L.push('  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Protocolo no permitido: ${u.protocol}`);');
  L.push('  BASE_URL = u.toString().replace(/\\/$/, "");');
  L.push('}');
  if (withCookies) {
    L.push(`const COOKIE = ${JSON.stringify(Object.entries(withCookies.cookies).map(([k, v]) => `${k}=${v}`).join('; '))};`);
  }
  L.push('');
  L.push('// Cliente por defecto resuelto EN CADA LLAMADA: setBaseUrl() surte efecto');
  L.push('let cachedDefault = null;');
  L.push('let cachedDefaultUrl = null;');
  L.push('export let CONFIRM_WRITES = false;');
  L.push('');
  L.push('/** Activa/desactiva las escrituras para las funciones exportadas (mismo mecanismo que setBaseUrl). */');
  L.push('export function setConfirmWrites(on) {');
  L.push('  CONFIRM_WRITES = on === true;');
  L.push('}');
  L.push('');
  L.push('function defaultClient() {');
  L.push('  if (!cachedDefault || cachedDefaultUrl !== BASE_URL || cachedDefault.confirmWrites !== CONFIRM_WRITES) {');
  L.push('    cachedDefault = createApiClient({ baseUrl: BASE_URL, confirmWrites: CONFIRM_WRITES });');
  L.push('    cachedDefaultUrl = BASE_URL;');
  L.push('  }');
  L.push('  return cachedDefault;');
  L.push('}');
  L.push('');
  // ---- shapes ----
  for (const m of opMeta) {
    if (!m.shape) continue;
    L.push(`// Esquema mergeado de ${m.key}`);
    L.push(`export const SHAPE_${pascal(m.fn)} = ${JSON.stringify(m.shape)};`);
    L.push('');
  }
  // ---- una función por operación ----
  for (const m of opMeta) {
    const c = m.group[0];
    const pp = m.pp;
    const qk = [...new Set(m.group.flatMap(g => Object.keys(g.query || {})))];
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const allKeys = [...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])];
    const am = argMapper(allKeys);
    const ca = k => camel(am.get(k));
    const defaults = allKeys.map(k => {
      const isBodyKey = flatBody && k in flatBody;
      const raw = isBodyKey ? flatBody[k] : ((c.query || {})[k] ?? pp.find(p => p.name === k)?.value ?? null);
      // L-6: null = la clave solo apareció en OTRA variante de la operación;
      // el cliente NO debe enviar "clave=" vacía (antes: default '' y la
      // query llevaba siempre page= etc., que muchos backends rechazan).
      // R10: efímeros (escrituras): null → no enviar. Lecturas: valor observado.
      const isWriteOp = !['GET', 'HEAD'].includes(c.method.toUpperCase());
      const effRaw = (isWriteOp && !isBodyKey) ? null : raw;
      return `${ca(k)} = ${isBodyKey || effRaw !== null ? JSON.stringify(isBodyKey ? raw : s(effRaw)) : 'null'}`;
    });
    if (!flatBody && bodyJson !== null) defaults.push(`payload = ${JSON.stringify(bodyJson)}`);
    defaults.push('signal');
    const variants = m.group.length > 1 ? `, consolida ${m.group.length} llamadas` : '';
    L.push(`// ${m.key}${variants} — estado observado ${c.status ?? '?'}`);
    L.push(`export async function ${m.fn}(${defaults.length ? `{ ${defaults.join(', ')} } = {}` : ''}) {`);
    // R9 (iframes/CDN): si la operación vive en OTRO host, el método pide la
    // URL absoluta de ese host — antes el path relativo la remapeaba en
    // silencio al host principal (this.baseUrl) y la llamada nunca llegaba
    // al servidor que la sirve de verdad.
    const opOrigin = (splitOpKey(m.key).host || urlHost(c) || '').replace(/\/$/, '');
    const mainOrigin = (host || '').replace(/\/$/, ''); // host del proyecto = BASE_URL del cliente
    const hostPref = opOrigin && opOrigin !== mainOrigin ? opOrigin : '';
    const pathExpr = pp.length
      ? '`' + hostPref + urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `\${encodeURIComponent(String(${ca(prm.name)}))}` : seg;
        }).join('/') + '`'
      : JSON.stringify(hostPref + urlPath(c));
    L.push(`  return defaultClient().request(${JSON.stringify(c.method)}, ${pathExpr}, ${m.shape ? 'SHAPE_' + pascal(m.fn) : 'null'}, {`);
    if (qk.length) {
      L.push(`    query: { ${qk.map(k => `${JSON.stringify(k)}: ${ca(k)} == null ? null : String(${ca(k)})`).join(', ')} },`);
    }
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
    L.push('    signal,');
    L.push('  });');
    L.push('}');
    L.push('');
  }
  return finalizeFiles([
    { name: 'api_client.mjs', language: 'javascript', content: L.join('\n') },
    { name: 'demo.mjs', language: 'javascript', content: genJsDemo(opMeta, host) },
    // verificación de contratos (JS): fixtures reales o en vivo (solo GET)
    { name: 'check_fixture.mjs', language: 'javascript', content: genCheckFixtureMjs(opMeta) },
  ], 'javascript');
}

/** Demo seguro JS: solo lectura por defecto; --write para incluir los POST. */
function genJsDemo(opMeta, host) {
  const L = [];
  L.push('// Smoke test del cliente generado.');
  L.push('// Por defecto SOLO LECTURA (sin POST/PUT/DELETE). Usa --write para incluir escrituras.');
  L.push('import process from "node:process";');
  L.push(`import { setBaseUrl, setConfirmWrites, ${opMeta.map(m => m.fn).join(', ')} } from "./api_client.mjs";`);
  L.push('');
  L.push('const WRITE = process.argv.includes("--write");');
  L.push('// R8: smoke corto por defecto; --full recorre todas las lecturas observadas.');
  L.push('const FULL = process.argv.includes("--full");');
  L.push('const MAX_SMOKE = 12; // lecturas del smoke corto (equilibrio cobertura/tráfico)');
  L.push('// --yes solo con confirmación de entorno: evita mutar producción por accidente');
  L.push('const YES = process.argv.includes("--yes") && (process.env.RAE_CONFIRM_WRITES === "1" || process.env.RAE_CONFIRM_WRITES === "true");');
  L.push('if (process.argv.includes("--yes") && !YES) {');
  L.push('  console.error("--yes ignorado: exporta RAE_CONFIRM_WRITES=1 para omitir la confirmación (solo staging/CI).");');
  L.push('}');
  L.push('// RAE_BASE_URL: apunta el smoke test a staging/local sin tocar el código');
  L.push('if (process.env.RAE_BASE_URL) setBaseUrl(process.env.RAE_BASE_URL);');
  // R10: destino final. DESTINO usa el host DOMINANTE (igual que BASE_URL del
  // cliente y que el README), no calls[0] de opMeta: con mezcla de hosts, la
  // primera operación puede ser del dominio minoritario.
  const jsHost = host || 'https://example.com'; // R10: host dominante del proyecto
  // dest(): destino REAL de cada endpoint. Las operaciones de otro host (URL
  // absoluta) van a SU dominio aunque setBaseUrl(RAE_BASE_URL) apunte a
  // staging: el demo debe mostrar y proteger ese destino, no el base.
  L.push(`const DESTINO = process.env.RAE_BASE_URL || ${JSON.stringify(jsHost)};`);
  L.push(`const HOST_BASE = ${JSON.stringify(jsHost)}; // host dominante capturado`);
  L.push(`const dest = (label) => { const i = label.indexOf("http://") >= 0 ? label.indexOf("http://") : label.indexOf("https://"); if (i < 0) return DESTINO; const o = new URL(label.slice(i)).origin; return o === HOST_BASE ? DESTINO : o; };`);
  L.push(`const ES_PROD = DESTINO === ${JSON.stringify(jsHost)};`);
  L.push('const WRITES_TO_PROD = process.env.RAE_WRITES_TO_PRODUCTION === "1" || process.env.RAE_WRITES_TO_PRODUCTION === "true";');
  L.push('const EXTERNAL_OK = process.env.RAE_EXTERNAL_WRITES === "1" || process.env.RAE_EXTERNAL_WRITES === "true";');
  L.push('if (ES_PROD) {');
  L.push('  // R8: sin RAE_BASE_URL el smoke va al host de producción: avisar y no recorrer todo');
  L.push('  console.warn(`⚠ Sin RAE_BASE_URL, el smoke test va a PRODUCCIÓN (${DESTINO}, host dominante de la captura). Apunta a staging con RAE_BASE_URL si no es lo que quieres.`);');
  L.push('  // R9: --write contra producción se BLOQUEA (antes solo avisaba).');
  L.push('  if (WRITE && !WRITES_TO_PROD) {');
  L.push('    console.error("✖ --write contra PRODUCCIÓN está bloqueado. Las escrituras mutan datos reales.");');
  L.push('    console.error("   Apunta a staging (RAE_BASE_URL) o, si de verdad quieres escribir en producción,");');
  L.push('    console.error("   exporta RAE_WRITES_TO_PRODUCTION=1 para asumirlo explícitamente.");');
  L.push('    process.exit(1);');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('async function main() {');
  L.push('  const endpoints = [');
  for (const m of opMeta) {
    const c = m.group[0];
    const pp = m.pp;
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const am = argMapper([...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])]);
    const ca = k => camel(am.get(k));
    const parts = [];
    for (const k of qk) parts.push(`${ca(k)}: ${JSON.stringify(s(c.query[k]))}`);
    for (const p of pp) parts.push(`${ca(p.name)}: ${JSON.stringify(p.value)}`);
    if (flatBody) for (const k of Object.keys(flatBody)) parts.push(`${ca(k)}: ${JSON.stringify(flatBody[k])}`);
    const call = parts.length ? `${m.fn}({ ${parts.join(', ')} })` : `${m.fn}()`;
    const write = c.method !== 'GET' && c.method !== 'HEAD';
    L.push(`  { label: ${JSON.stringify(m.key)}, write: ${write}, fn: ${JSON.stringify(m.fn)}, invoke: () => ${call} },`);
  }
  L.push('  ];');
  L.push('    // R10: destino final. Escrituras cuyo destino ≠ base (host externo,');
  L.push('    // iframes/CDN) NO siguen a RAE_BASE_URL: aunque apuntes a staging, esa');
  L.push('    // escritura iría al dominio externo REAL. Sin autorización explícita,');
  L.push('    // aborta antes de pedir confirmación (y antes de listar nada).');
  L.push('    if (WRITE && !EXTERNAL_OK) {');
  L.push('      const externas = endpoints.filter(e => e.write && dest(e.label) !== DESTINO);');
  L.push('      if (externas.length) {');
  L.push('        console.error("✖ --write con destinos EXTERNOS sin autorizar:");');
  L.push('        for (const e of externas) console.error(`   ${e.label} → ${dest(e.label)}`);');
  L.push('        console.error("   Esas escrituras van a OTRO host aunque RAE_BASE_URL apunte a staging.");');
  L.push('        console.error("   Si de verdad quieres escribirlas, exporta RAE_EXTERNAL_WRITES=1 (además de la confirmación normal).");');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('    }');
  L.push('  const writes = endpoints.filter((e) => e.write);');
  L.push('  let plan = endpoints.filter((e) => !e.write);');
  L.push('  // R8: smoke corto por defecto: una lectura por operación, máx. MAX_SMOKE.');
  L.push('  // --full recorre todas las variantes observadas de cada operación.');
  L.push('  if (!FULL && plan.length > MAX_SMOKE) {');
  L.push('    const vistos = new Set();');
  L.push('    const corto = [];');
  L.push('    for (const e of plan) {');
  L.push('      const base = e.fn; // R8: una lectura por operación, no por variantes de ruta');
  L.push('      if (vistos.has(base)) continue;');
  L.push('      vistos.add(base);');
  L.push('      corto.push(e);');
  L.push('      if (corto.length >= MAX_SMOKE) break;');
  L.push('    }');
  L.push(`    console.log(\`Smoke corto: \${corto.length}/\${plan.length} lecturas (usa --full para las \${plan.length})\`);`);
  L.push('    plan = corto;');
  L.push('  }'); L.push('  if (!WRITE && writes.length > 0) {');
  L.push('    console.log(`Modo solo-lectura: ${writes.length} escrituras omitidas (--write para incluirlas)`);');
  L.push('  }');
  L.push('  if (WRITE && writes.length > 0) {');
  L.push('    console.log(`\n⚠  --write: estás a punto de ejecutar ESCRITURAS — destinos FINALES:`);');
  L.push('    for (const w of writes) console.log(`   ${w.label} → ${dest(w.label)}`);');
  L.push('    if (!YES) {');
  L.push('      if (!process.stdin.isTTY) {');
  L.push('        console.log(`\nSin TTY interactiva: usa RAE_CONFIRM_WRITES=1 --yes para confirmar escrituras contra ${DESTINO} (solo staging/CI).`);');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('      process.stdout.write(`\n¿Continuar? Estas operaciones mutan datos reales en ${[...new Set(writes.map(w => dest(w.label)))].join(", ")} [y/N] `);');
  L.push('      const answer = await new Promise((resolve) => {');
  L.push('        process.stdin.setEncoding("utf8");');
  L.push('        process.stdin.once("data", (d) => resolve(String(d).trim().toLowerCase()));');
  L.push('      });');
  L.push('      if (answer !== "y" && answer !== "yes") {');
  L.push('        console.log("Cancelado: no se ejecutó ninguna escritura.");');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('    }');
  L.push('    // escrituras confirmadas: activar la guarda del cliente (las');
  L.push('    // funciones exportadas rechazan POST/PUT/PATCH/DELETE sin esto)');
  L.push('    setConfirmWrites(true);');
  L.push('    plan = [...plan, ...writes];');
  L.push('  }');
  L.push('  let ok = 0;');
  L.push('  let fail = 0;');
  L.push('  const latencias = [];');
  L.push('  for (const { label, write, invoke } of plan) {');
  L.push('    const t0 = Date.now();');
  L.push('    try {');
  L.push('      const data = await invoke();');
  L.push('      const ms = Date.now() - t0;');
  L.push('      latencias.push(ms);');
  L.push('      const resumen = data === null ? "sin cuerpo (204/304) → null" : JSON.stringify(data).slice(0, 100);');
  L.push('      console.log(`OK   ${label} (${ms} ms)${write ? " [write]" : ""} → ${resumen}`);');
  L.push('      ok++;');
  L.push('    } catch (e) {');
  L.push('      const ms = Date.now() - t0;');
  L.push('      console.error(`FAIL ${label} (${ms} ms) → ${e.message.slice(0, 160)}`);');
  L.push('      fail++;');
  L.push('    }');
  L.push('    await new Promise((r) => setTimeout(r, 300)); // rate-limit amable');
  L.push('  }');
  L.push('  const p50 = latencias.length ? latencias.sort((a, b) => a - b)[Math.floor(latencias.length / 2)] : 0;');
  L.push('  const p95 = latencias.length ? latencias[Math.floor(latencias.length * 0.95)] : 0;');
  L.push('  console.log(`\n${ok} OK, ${fail} FAIL de ${plan.length} operaciones · p50 ${p50} ms, p95 ${p95} ms`);');
  L.push('  if (fail > 0) throw new Error(`${fail} operación(es) fallaron`);');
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

/* ---------- Consolidación de variantes (una función por operación) ---------- */

/**
 * Subsecciones CONSTANTES del proyecto. Criterio: un valor con guiones en
 * la posición i es subsección fija (read-chapters, list-stats, reviews…)
 * si se repite en esa posición ante ≥2 valores distintos de la posición
 * anterior (que por tanto es variable). Los slugs del recurso anterior no
 * se ven afectados porque cada slug aparece en una sola posición.
 * Se calcula una vez por proyecto.
 */
function fixedSegments(calls) {
  const byPath = calls.map(c => urlPath(c).split('/'));
  // prefijo (join de segmentos 1..i-1) → valores en posición i
  const atDepth = new Map(); // i → Map(valor → Set(prefijos))
  for (const segs of byPath) {
    for (let i = 1; i < segs.length; i++) {
      if (!atDepth.has(i)) atDepth.set(i, new Map());
      const m = atDepth.get(i);
      if (!m.has(segs[i])) m.set(segs[i], new Set());
      // prefijo parametrizado a groso modo: segmentos previos sin slugs seguros
      // usamos el prefijo tal cual; la agrupación por prefijo real no es
      // necesaria si comparamos por (posición, valor) global
      m.get(segs[i]).add(segs.slice(0, i).join('/'));
    }
  }
  const fixedTails = new Set();
  for (const [i, vals] of atDepth) {
    for (const [v, prefixes] of vals) {
      // el valor v aparece en la posición i tras ≥2 prefijos distintos →
      // es subsección que convive con una posición anterior variable
      if (prefixes.size >= 2 && /^[a-z0-9]+(-[a-z0-9]+)+$/i.test(v)) {
        fixedTails.add(v);
      }
    }
  }
  return { fixedTails };
}

/**
 * Plantilla de ruta de una llamada: los segmentos variables (IDs, slugs)
 * sustituidos por marcadores. /api/mangas/one-piece → /api/mangas/{mangas}.
 * Los segmentos que son subsección constante del proyecto (read-chapters,
 * list-stats tras un slug) NO se parametrizan.
 */
function routeTemplate(call, ctx) {
  const pp = pathParams(call);
  const segs = urlPath(call).split('/');
  const ppFiltered = ctx
    ? pp.filter(p => !ctx.fixedTails.has(p.value))
    : pp;
  return segs.map((seg, i) => {
    const prm = ppFiltered.find(p => p.idx === i);
    return prm ? `{${prm.name}}` : seg;
  }).join('/');
}

/**
 * Operación = method + plantilla de ruta. Las llamadas capturadas que
 * comparten operación (getApiMangas…getApiMangas21) se consolidan en UNA
 * función con la unión de parámetros y la forma de respuesta mergeada.
 */
export function operations(calls) {
  const ctx = fixedSegments(calls);
  const ops = new Map();
  for (const c of calls) {
    // R9 (iframes/hosts cruzados): la plantilla sola agrupaba como una misma
    // operación llamadas a DISTINTOS dominios (p. ej. /api/videos servido por
    // el sitio y por el CDN de los iframes); el cliente generado pedía todo
    // contra el host principal y la del CDN quedaba remapeada en silencio.
    // Ahora la clave lleva el host: getApiVideos (sitio) y getApiVideos del
    // CDN son operaciones distintas y cada función conserva su destino.
    const oh = urlHost(c) || '';
    const key = `${c.method} ${oh}${routeTemplate(c, ctx)}`;
    if (!ops.has(key)) ops.set(key, []);
    ops.get(key).push(c);
  }
  return mergeLiteralOps([...ops.entries()].map(([key, group]) => ({ key, group })), calls);
}

/**
 * Fusión de plantillas literal→parametrizada: /api/mangas/nova/reviews se
 * capturó como plantilla aparte porque "nova" calza como slug, pero es LA
 * MISMA operación que /api/mangas/{manga}/reviews con manga="nova".
 *
 * Reglas (conservadoras, para no fusionar rutas distintas por accidente):
 *  - la literal coincide con la parametrizada sustituyendo el valor del
 *    marcador en la misma posición;
 *  - ese valor NO aparece como valor del marcador en ninguna otra llamada
 *    de la parametrizada (si aparece, ya estaría consolidada ahí);
 *  - ambas formas de respuesta son compatibles: igual estructura o la
 *    literal es un subconjunto (más laxo: sus __opt son unknown/null).
 *  - la fusión solo aplica a GET/HEAD (lecturas): las escrituras contra
 *    rutas literales se conservan separadas.
 * Las formas se unen con mergeShapes, así un campo observado como array
 * en una y objeto en otra queda __either (p. ej. reactions).
 */
function mergeLiteralOps(entries, calls) {
  // plantillas con marcadores {x} y sus grupos
  // R9: las claves traen el host; para fusionar, comparar con el host aislado
  const param = entries.filter(e => /\{.+\}/.test(splitOpKey(e.key).tpl));
  const literal = entries.filter(e => !/\{.+\}/.test(splitOpKey(e.key).tpl));
  const used = new Set(); // entradas literales ya fusionadas
  const out = [...entries];
  for (const pl of param) {
    const { method, tpl } = splitOpKey(pl.key);
    if (method !== 'GET' && method !== 'HEAD') continue;
    const segs = tpl.split('/');
    // para cada literal del mismo método: ¿coincide sustituyendo el marcador?
    for (const li of literal) {
      if (used.has(li)) continue;
      const { method: lm, tpl: ltpl } = splitOpKey(li.key);
      if (lm !== method) continue;
      const lsegs = ltpl.split('/');
      if (lsegs.length !== segs.length) continue;
      const diffAt = [];
      for (let i = 0; i < segs.length; i++) {
        if (segs[i] === lsegs[i]) continue;
        if (/^\{.+\}$/.test(segs[i])) diffAt.push(i);
        else { diffAt.length = 0; break; } // difiere en algo que no es marcador
      }
      if (diffAt.length !== 1) continue; // 0 = misma plantilla; >1 = ambiguo
      const markerSeg = segs[diffAt[0]];
      const markerName = markerSeg.slice(1, -1);
      const literalValue = lsegs[diffAt[0]];
      // el valor literal no debe ser valor del marcador en las demás llamadas
      const isOtherValue = pl.group.some(c => {
        const pp = pathParams(c);
        return pp.some(p => p.name === markerName && p.value === literalValue);
      });
      if (isOtherValue) continue;
      // compatibilidad de formas (solo si ambas tienen respuesta JSON)
      const hasJson = c => (c.mimeType || '').includes('json') && !isNoBodyStatus(c);
      const pJson = pl.group.filter(hasJson);
      const lJson = li.group.filter(hasJson);
      if (pJson.length && lJson.length) {
        const ps = mergeShapesStrict(pJson.map(c => shapeOfStrict(tryParseJson(c.responseBody) ?? {})));
        const ls = mergeShapesStrict(lJson.map(c => shapeOfStrict(tryParseJson(c.responseBody) ?? {})));
        if (!shapesCompatible(ps, ls)) continue;
      }
      // fusionar: las llamadas de la literal pasan al grupo parametrizado
      used.add(li);
      pl.group.push(...li.group);
      const idx = out.indexOf(li);
      if (idx >= 0) out.splice(idx, 1);
    }
  }
  return out;
}

/** ¿Puede la forma A absorber la forma B sin romper el contrato? */
export function shapesCompatible(A, B) {
  if (A === null || A === undefined) return true; // sin contrato: nada que romper
  if (B === null || B === undefined) return true;
  const obj = sh => sh !== null && typeof sh === 'object' && !Array.isArray(sh);
  const prim = sh => typeof sh === 'string' || Array.isArray(sh);
  // uniones primero (pueden contener cualquier cosa)
  if (obj(A) && '__either' in A) return A.__either.some(x => shapesCompatible(x, B));
  if (obj(B) && '__either' in B) return B.__either.some(x => shapesCompatible(A, x));
  // opcionales: el interior decide; unknown (__opt:null) absorbe todo
  if (obj(A) && '__opt' in A) {
    if (obj(B) && '__opt' in B) return A.__opt === null || B.__opt === null ? true : shapesCompatible(A.__opt, B.__opt);
    return A.__opt === null ? true : shapesCompatible(A.__opt, B);
  }
  if (obj(B) && '__opt' in B) return B.__opt === null ? true : shapesCompatible(A, B.__opt);
  // primitivos y uniones de primitivos
  if (prim(A) && prim(B)) {
    if (typeof A === 'string' && typeof B === 'string') return A === B;
    const as = Array.isArray(A) ? A : [A];
    const bs = Array.isArray(B) ? B : [B];
    return bs.every(b => as.includes(b)) || as.every(a => bs.includes(a));
  }
  if (prim(A) !== prim(B)) return false; // primitivo vs estructura
  // estructuras
  if ('__array' in A || '__array' in B) {
    const aArr = '__array' in A, bArr = '__array' in B;
    if (aArr && bArr) return shapesCompatible(A.__array, B.__array);
    // array-de-unknown vs objeto: el merge los unirá como __either
    // ([array, objeto]) — caso real: reactions llega [] y {r3: 5}
    if (aArr && A.__array === null && obj(B)) return true;
    if (bArr && B.__array === null && obj(A)) return true;
    return false;
  }
  if ('__empty_object' in A || '__empty_object' in B) return true;
  if (typeof A !== 'object' || typeof B !== 'object') return false;
  for (const [k, v] of Object.entries(B)) {
    if (!(k in A)) continue; // campos extra: el validador los acepta
    if (!shapesCompatible(A[k], v)) return false;
  }
  return true;
}

/**
 * Une las formas observadas de todas las variantes de una operación:
 * una clave que está en TODAS las variantes con el mismo tipo primitivo es
 * REQUERIDA; si falta en alguna, tiene tipos distintos o fue null alguna
 * vez, queda OPCIONAL (__opt) / NULLABLE. Los arrays unen el shape del
 * elemento. Devuelve null si no hay nada que unir.
 */
function mergeShapes(shapes) {
  const valid = shapes.filter(sh => sh !== null && sh !== undefined);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const out = {};
  const keys = new Set(valid.flatMap(sh => Object.keys(sh)));
  for (const k of keys) {
    const present = valid.filter(sh => sh[k] !== undefined && sh[k] !== null);
    const anyNull = valid.some(sh => sh[k] === null);
    const always = present.length === valid.length;
    const parts = present.map(sh => sh[k]);
    if (!parts.length) {
      // FIX __opt:[]: la clave SOLO se observó como null (nunca con valor).
      // Antes caía en la rama "primitivos" ([] .every() es vacuamente true)
      // y emitía {__opt: []}: el validador del cliente leía ese arreglo
      // vacío como "ningún tipo aceptado" y cualquier valor presente
      // (author, volume…) disparaba ApiValidationError; además el tipo
      // derivado era la unión vacía "". Ahora: opcional nullable unknown.
      out[k] = { __opt: null, __nullable: true };
      continue;
    }
    if (parts.every(p => typeof p === 'string')) {
      // tipos primitivos: igual en todas → requerido; si difiere → unión opcional
      const types = [...new Set(parts)];
      if (types.length === 1) {
        out[k] = (always && !anyNull) ? types[0] : { __opt: types[0], __nullable: anyNull };
      } else {
        out[k] = { __opt: types, __nullable: anyNull };
      }
    } else if (parts.every(p => p && typeof p === 'object' && '__array' in p)) {
      // arrays: une el shape del elemento entre variantes
      const mergedElem = mergeShapes(parts.map(p => (p.__array && typeof p.__array === 'object') ? p.__array : null));
      const arr = mergedElem === null ? null : { __array: mergedElem };
      if (always && !anyNull) out[k] = arr ?? { __array: null };
      else out[k] = { __opt: arr, __nullable: anyNull };
    } else if (parts.every(p => p && typeof p === 'object' && !Array.isArray(p) && !('__array' in p) && !('__opt' in p))) {
      // objetos anidados: merge recursivo
      const merged = mergeShapes(parts);
      if (always && !anyNull) out[k] = merged;
      else out[k] = { __opt: merged, __nullable: anyNull };
    } else {
      // mixto (p. ej. array en una variante, objeto en otra): unión __either
      // con cada forma observada — antes se degradaba a unknown y perdía
      // información. Con UNA sola forma se conserva tal cual.
      const uniq = [];
      for (const p of parts) if (!uniq.some(q => JSON.stringify(q) === JSON.stringify(p))) uniq.push(p);
      out[k] = uniq.length === 1 ? uniq[0] : { __either: uniq };
    }
  }
  return out;
}

/**
 * Tipo TS DERIVADO del shape runtime (fuente única: el shape manda).
 * Soporta __opt (campo opcional), uniones [string, number] y __nullable.
 */
function typeFromShape(sh, depth = 0) {
  if (sh === null || sh === undefined) return 'unknown';
  if (typeof sh === 'string') return sh;
  if (Array.isArray(sh)) return sh.map(x => typeFromShape(x, depth + 1)).join(' | ');
  if ('__array' in sh) {
    const inner = typeFromShape(sh.__array, depth + 1);
    return inner === 'unknown' ? 'unknown[]' : `${inner}[]`;
  }
  if ('__either' in sh) {
    // unión observada: una de las alternativas (p. ej. [] | { r3: number })
    const parts = sh.__either.map(x => typeFromShape(x, depth + 1));
    if (parts.length === 1) return parts[0];
    // __empty_object → Record<string, unknown> para que la unión sea usable
    const norm = [...new Set(parts.map(x => x === 'Record<string, never>' ? 'Record<string, unknown>' : x))];
    return norm.join(' | ');
  }
  if ('__opt' in sh) {
    let base = typeFromShape(sh.__opt, depth + 1);
    if (sh.__nullable) base += ' | null';
    return base;
  }
  if (depth > 6) return 'unknown';
  const entries = Object.entries(sh).map(([k, v]) => {
    const opt = v && typeof v === 'object' && !Array.isArray(v) && ('__opt' in v || '__nullable' in v);
    const t = typeFromShape(v, depth + 1);
    return `${JSON.stringify(k)}${opt ? '?' : ''}: ${t}`;
  });
  return entries.length ? `{\n    ${entries.join(';\n    ')};\n  }` : 'Record<string, never>';
}


/* Utilidades de validación de esquemas para los generadores TS/JS. */

/** Marca una posición de esquema donde se observó un objeto sin claves. */
const EMPTY_OBJECT = '__empty_object';

/**
 * Como shapeOf pero devuelve {__empty_object} para objetos observados sin
 * claves usables y {__array: null} para arrays vacíos: así NUNCA devuelve
 * null para un valor que existe, y toda operación con respuesta JSON tiene
 * interfaz declarada (fix del bloqueante: 8 errores tsc con cuerpos {}).
 */
export function shapeOfStrict(v, depth = 0) {
  if (v === null) return null;
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (Array.isArray(v)) {
    if (depth > 6) return { __array: null };
    const inner = v.length ? shapeOfStrict(v[0], depth + 1) : null;
    return { __array: inner };
  }
  if (typeof v === 'object') {
    if (depth > 6) return { [EMPTY_OBJECT]: true };
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const sh = shapeOfStrict(val, depth + 1);
      out[k] = sh; // null (campo null observado) se conserva como clave
    }
    return Object.keys(out).length ? out : { [EMPTY_OBJECT]: true };
  }
  return null;
}

/**
 * Como mergeShapes pero sin degradar a null: los objetos vacíos y arrays
 * vacíos participan en el merge como {__empty_object} / {__array: null}.
 */
export function mergeShapesStrict(shapes) {
  const norm = shapes.map(sh => (sh && typeof sh === 'object' && !Array.isArray(sh) && EMPTY_OBJECT in sh) ? {} : sh);
  const merged = mergeShapes(norm);
  if (merged !== null && Object.keys(merged).length > 0) return merged;
  // sin claves usables ({} o null): si hubo observación, la forma mínima es
  // "objeto" (la operación SÍ tiene respuesta JSON → interface garantizada)
  const anyObj = shapes.some(sh => sh !== null && sh !== undefined);
  return anyObj ? { [EMPTY_OBJECT]: true } : null;
}

/**
 * Tipo TS para un shape de shapeOfStrict/mergeShapesStrict. Los objetos
 * vacíos se tipan como Record<string, unknown> (se observó un objeto, pero
 * sin estructura conocida) y los arrays sin elementos como unknown[].
 * Los campos "solo null observado" (__opt null + __nullable) se tipan
 * unknown: el tipo real nunca se pudo inferir.
 */
function typeFromShapeV2(sh, depth = 0) {
  if (sh === null || sh === undefined) return 'unknown';
  if (typeof sh === 'string') return sh;
  if (Array.isArray(sh)) return sh.map(x => typeFromShapeV2(x, depth + 1)).join(' | ');
  if (EMPTY_OBJECT in sh) return 'Record<string, unknown>';
  if ('__either' in sh) {
    // unión observada: una de las alternativas (p. ej. [] | { r3: number });
    // __empty_object → Record<string, unknown> para que la unión sea usable
    const parts = [...new Set(sh.__either.map(x => {
      const t = typeFromShapeV2(x, depth + 1);
      return t === 'Record<string, never>' ? 'Record<string, unknown>' : t;
    }))];
    return parts.length === 1 ? parts[0] : parts.join(' | ');
  }
  if ('__array' in sh) {
    const inner = typeFromShapeV2(sh.__array, depth + 1);
    return inner === 'unknown' ? 'unknown[]' : `${inner}[]`;
  }
  if ('__opt' in sh) {
    const base = typeFromShapeV2(sh.__opt, depth + 1);
    // unknown ya cubierte null (y la unión vacía del viejo __opt:[] desapareció)
    if (base === 'unknown') return 'unknown';
    return sh.__nullable ? `${base} | null` : base;
  }
  if (depth > 6) return 'unknown';
  const entries = Object.entries(sh).map(([k, v]) => {
    const opt = v && typeof v === 'object' && !Array.isArray(v) && ('__opt' in v || '__nullable' in v);
    const t = typeFromShapeV2(v, depth + 1);
    return `${JSON.stringify(k)}${opt ? '?' : ''}: ${t}`;
  });
  return entries.length ? `{\n    ${entries.join(';\n    ')};\n  }` : 'Record<string, unknown>';
}

export function genTypeScript(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const host = calls.length ? (dominantHost(calls) || urlHost(calls[0])) : 'https://example.com';
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  // consolidación: UNA función por operación (method + plantilla de ruta)
  const ops = operations(calls);
  const hasJsonResp = c => (c.mimeType || '').includes('json') && !isNoBodyStatus(c);

  const ctx = fixedSegments(calls);
  const opMeta = ops.map(({ key, group }) => {
    const first = group[0];
    const { method, host: opHost, tpl } = splitOpKey(key);
    const markerNames = tpl.split('/').filter(seg => /^\{.*\}$/.test(seg)).map(seg => seg.slice(1, -1));
    const baseName = method.toLowerCase() + '_' + tpl.split('/').filter(Boolean)
      .filter(seg => !/^\{.*\}$/.test(seg)).join('_');
    const withMarker = markerNames.length ? baseName + '_by_' + markerNames[0] : baseName;
    const fn = camel(safeName(withMarker || fnName(first)));
    const pp = pathParams(first).filter(p => !ctx.fixedTails.has(p.value));
    const wantsJson = group.some(hasJsonResp);
    // shape STRICT: toda operación con respuesta JSON tiene esquema e interfaz
    // (fix del bloqueante: cuerpos {} o [] ya no producen tipos inexistentes)
    const shape = wantsJson
      ? mergeShapesStrict(group.filter(hasJsonResp).map(c => shapeOfStrict(tryParseJson(c.responseBody) ?? {})))
      : null;
    // R9: retType solo puede prometer un tipo que se va a EMITIR. Un cuerpo
    // vacío (status 0 sin respuesta, {}) deja shape falsy: prometer la
    // interface daría TS2304 (método que referencia un tipo inexistente).
    const retType = (wantsJson && shape) ? pascal(fn) + 'Response' : (group.some(isNoBodyStatus) ? 'null' : 'string');
    return { key, group, fn, pp, shape, wantsJson, retType };
  });
  const used = new Set();
  for (const m of opMeta) {
    let n = m.fn, i = 2;
    while (used.has(n)) n = `${m.fn}${i++}`;
    used.add(n);
    m.fn = n;
    m.typeName = pascal(n) + 'Response';
    m.shapeConst = m.shape ? 'SHAPE_' + m.typeName : null;
  }

  // los cuerpos de cada operación se generan UNA vez y se usan tanto en los
  // métodos de ApiClient (this.request) como en las funciones exportadas
  // (defaultClient().request): imposible que diverjan.
  const opBodies = opMeta.map(m => {
    const c = m.group[0];
    const pp = m.pp;
    const qk = [...new Set(m.group.flatMap(g => Object.keys(g.query || {})))];
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const allKeys = [...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])];
    const am = argMapper(allKeys);
    const ca = k => camel(am.get(k));
    const defaults = [];
    const annots = [];
    for (const k of allKeys) {
      const isBodyKey = flatBody && k in flatBody;
      // L-6: null = clave solo vista en otra variante → no enviar "clave="
      const raw = isBodyKey ? flatBody[k] : ((c.query || {})[k] ?? pp.find(p => p.name === k)?.value ?? null);
      // R10: efímeros. En ESCRITURAS (POST/PUT/PATCH/DELETE), los query params
      // observados (tokens opacos de la captura: caducan y delatan el entorno)
      // van como null → el cliente no los envía. El valor real se pasa al
      // llamar. En LECTURAS se conservan: suelen ser parte del contrato URL.
      const isWriteOp = !['GET', 'HEAD'].includes(c.method.toUpperCase());
      const effRaw = (isWriteOp && !isBodyKey) ? null : raw;
      defaults.push(`${ca(k)} = ${isBodyKey || effRaw !== null ? JSON.stringify(isBodyKey ? raw : s(effRaw)) : 'null'}`);
      // FIX typecheck: default null (clave solo vista en otra variante) exige
      // que el tipo acepte null; antes "order?: string" + "order = null"
      // fallaba en tsc --strict (TS2322) en método Y función exportada.
      // R10: efímeros — el default null exige string | null en la anotación
      const argType = isBodyKey ? (raw === null ? 'null' : typeof raw) : (effRaw === null ? 'string | null' : 'string');
      annots.push(`${ca(k)}?: ${argType}`);
    }
    if (!flatBody && bodyJson !== null) {
      defaults.push(`payload = ${JSON.stringify(bodyJson)}`);
      annots.push('payload?: Record<string, unknown>');
    }
    defaults.push('signal');
    annots.push('signal?: AbortSignal');
    // R9 (iframes/CDN): si la operación vive en OTRO host, el método pide la
    // URL absoluta de ese host — antes el path relativo la remapeaba en
    // silencio al host principal (this.baseUrl) y la llamada nunca llegaba
    // al servidor que la sirve de verdad.
    const opOrigin = (splitOpKey(m.key).host || urlHost(c) || '').replace(/\/$/, '');
    const mainOrigin = (host || '').replace(/\/$/, ''); // host del proyecto = BASE_URL del cliente
    const hostPref = opOrigin && opOrigin !== mainOrigin ? opOrigin : '';
    const pathExpr = pp.length
      ? '`' + hostPref + urlPath(c).split('/').map((seg, i) => {
          const prm = pp.find(p => p.idx === i);
          return prm ? `\${encodeURIComponent(String(${ca(prm.name)}))}` : seg;
        }).join('/') + '`'
      : JSON.stringify(hostPref + urlPath(c));
    // R9: si shapeConst es null (esquema no emitido), el método NO puede
    // referenciar typeName: TS2304. Promete null/string según retType.
    const retTs = (m.retType === 'null' || !m.shapeConst) ? (m.retType === 'string' ? 'string' : 'null') : m.typeName;
    const lines = [];
    lines.push(`  return this.request<${retTs}>(${JSON.stringify(c.method)}, ${pathExpr}, ${m.shapeConst || 'null'}, {`);
    if (qk.length) lines.push(`    query: { ${qk.map(k => `${JSON.stringify(k)}: ${ca(k)} == null ? null : String(${ca(k)})`).join(', ')} },`);
    const hs = headersWithBodyType(c);
    if (Object.keys(hs).length) {
      lines.push('    headers: {');
      for (const [k, v] of Object.entries(hs)) lines.push(`      ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
      lines.push('    } satisfies Record<string, string>,');
    }
    if (flatBody) {
      const bk = Object.keys(flatBody);
      lines.push(`    body: JSON.stringify({ ${bk.map(k => `${JSON.stringify(k)}: ${ca(k)}`).join(', ')} }),`);
    } else if (bodyJson !== null) {
      lines.push('    body: JSON.stringify(payload),');
    } else if (c.requestBody) {
      lines.push(`    body: ${JSON.stringify(c.requestBody)},`);
    }
    lines.push('    signal,');
    lines.push('  });');
    const sig = defaults.length ? `{ ${defaults.join(', ')} }: { ${annots.join('; ')} } = {}` : '';
    return { m, c, retTs, sig, lines };
  });

  const L = [];
  L.push('/**');
  L.push(' * Cliente API generado con rae-web (modo manual).');
  L.push(` * Proyecto: ${project.name}`);
  L.push(` * Endpoints: ${calls.length} llamadas observadas → ${opMeta.length} operaciones`);
  L.push(' *');
  L.push(' * UNA función por operación: las llamadas que comparten método y ruta');
  L.push(' * se consolidan con la unión de sus parámetros (los valores observados');
  L.push(' * van como defecto). Respuestas 204/205/304 → null. Errores tipados:');
  L.push(' * ApiError (HTTP), ApiTimeoutError, ApiParseError, ApiValidationError.');
  L.push(' * Cada respuesta JSON se valida en runtime contra la forma observada');
  L.push(' * (los campos que no estaban en todas las capturas son opcionales).');
  L.push(' *');
  L.push(' * Uso recomendado (una instancia por app/tenant):');
  L.push(' *   const api = createApiClient({ baseUrl: "https://…" });');
  L.push(' *   const list = await api.getApiMangas({ order: "new" });');
  L.push(' * Las funciones exportadas (getApiMangas…) usan el cliente global');
  L.push(' * configurable con setBaseUrl(), mantenido por compatibilidad.');
  L.push(' */');
  L.push('');
  if (withCookies) {
    L.push(`const COOKIE: string = ${JSON.stringify(Object.entries(withCookies.cookies).map(([k, v]) => `${k}=${v}`).join('; '))};`);
    L.push('');
  }
  // ---- opciones ----
  L.push('/** Configuración del cliente (una instancia por app/tenant). */');
  L.push('export interface ApiClientOptions {');
  L.push('  /** URL base absoluta (http/https). Se valida al crear la instancia. */');
  L.push('  baseUrl: string;');
  L.push('  /** Confirmar escrituras: sin true, todo POST/PUT/PATCH/DELETE lanza ApiWriteGuardError ANTES de tocar la red (def. false). */');
  L.push('  confirmWrites?: boolean;');
  L.push('  /** Timeout por petición en ms, incluida la LECTURA del cuerpo (def. 10000). 0 lo desactiva. */');
  L.push('  timeoutMs?: number;');
  L.push('  /** Reintentos máximos para GET/HEAD ante 429/502/503/504 (0–3, def. 1). */');
  L.push('  retries?: number;');
  L.push('  /** fetch inyectable (tests, proxies, undici). */');
  L.push('  fetchImpl?: typeof fetch;');
  L.push('  /** Si se define, solo se aceptan estos hosts en baseUrl (allowlist). */');
  L.push('  allowHosts?: string[];');
  L.push('}');
  L.push('');
  // ---- errores ----
  L.push('/** Escritura bloqueada por la guarda: se lanza ANTES de tocar la red (no hubo fetch). */');
  L.push('export class ApiWriteGuardError extends Error {');
  L.push('  constructor(');
  L.push('    public readonly operation: string,');
  L.push('    hint: string,');
  L.push('  ) {');
  L.push('    super(`Escritura bloqueada: ${operation}. ${hint}`);');
  L.push('    this.name = "ApiWriteGuardError";');
  L.push('  }');
  L.push('}');
  L.push('/** Host no autorizado (allowHosts): baseUrl en el constructor o la URL final de un request. */');
  L.push('export class ApiHostError extends Error {');
  L.push('  constructor(');
  L.push('    public readonly host: string,');
  L.push('    allowHosts: string[],');
  L.push('  ) {');
  L.push('    super(`Host no autorizado: ${host} (allowHosts: ${allowHosts.join(", ")})`);');
  L.push('    this.name = "ApiHostError";');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('');
  L.push('/** Error HTTP: estado, ruta y cuerpo truncado (2 KB máx.). */');
  L.push('export class ApiError extends Error {');
  L.push('  constructor(');
  L.push('    public readonly status: number,');
  L.push('    public readonly path: string,');
  L.push('    /** Cuerpo truncado a 2 KB. Redacta datos sensibles antes de registrar. */');
  L.push('    public readonly body: string,');
  L.push('    /** Id de correlación si el servidor envió x-request-id / request-id. */');
  L.push('    public readonly requestId: string | null = null,');
  L.push('  ) {');
  L.push('    super(`HTTP ${status} en ${path}${requestId ? ` [${requestId}]` : ""}`); // sin cuerpo: evita filtrar datos en logs');
  L.push('    this.name = "ApiError";');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La petición (o la lectura de su cuerpo) superó el timeout configurado. */');
  L.push('export class ApiTimeoutError extends Error {');
  L.push('  constructor(public readonly path: string, public readonly timeoutMs: number) {');
  L.push('    super(`Timeout de ${timeoutMs} ms en ${path}`);');
  L.push('    this.name = "ApiTimeoutError";');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La respuesta no es JSON válido cuando el contrato espera JSON. */');
  L.push('export class ApiParseError extends Error {');
  L.push('  constructor(public readonly path: string, public readonly causa: string) {');
  L.push('    super(`Respuesta no parseable como JSON en ${path}: ${causa}`);');
  L.push('    this.name = "ApiParseError";');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('/** La respuesta no tiene la forma observada (contrato cambiado). */');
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
  // ---- esquemas ----
  L.push('/** Esquema de forma: {__array} = array, {__opt} = opcional, {__empty_object} = objeto sin claves observadas, {__either} = unión (basta que una alternativa valide). */');
  L.push('export type Shape = null | "string" | "number" | "boolean" | string[]');
  L.push('  | { __array: Shape } | { __opt: Shape; __nullable?: boolean }');
  L.push('  | { __empty_object: true } | { __either: Shape[] } | { [k: string]: Shape };');
  L.push('');
  L.push('/**');
  L.push(' * Valida la respuesta contra la forma observada mergeada. Tolerante por');
  L.push(' * diseño: solo son error los campos REQUERIDOS ausentes o con tipo');
  L.push(' incompatible; los opcionales (? en el tipo) pueden faltar o ser null;');
  L.push(' * los campos extra del servidor se aceptan (evolución compatible).');
  L.push(' * Exportada para check_fixture.ts y la suite de comportamiento.');
  L.push(' */');
  L.push('export function validate(value: unknown, shape: Shape, path: string, issues: string[]): void {');
  L.push('  if (shape === null || shape === undefined) return;');
  L.push('  if (Array.isArray(shape)) {');
  L.push('    if (!shape.includes(typeof value as never)) issues.push(`${path}: esperaba ${shape.join("|")}, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if (typeof shape === "string") {');
  L.push('    if (typeof value !== shape) issues.push(`${path}: esperaba ${shape}, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if ("__either" in shape) {');
  L.push('    // unión: basta con que UNA alternativa valide sin errores');
  L.push('    const alts = (shape as { __either: Shape[] }).__either.map((alt: Shape) => { const i: string[] = []; validate(value, alt, path, i); return i; });');
  L.push('    if (!alts.some((i: string[]) => i.length === 0)) issues.push(`${path}: no coincide con ninguna forma observada (${alts.map((i: string[]) => i[0]).join(" | ")})`);');
  L.push('    return;');
  L.push('  }');
  L.push('  if ("__opt" in shape) {');
  L.push('    if (value === undefined || value === null) {');
  L.push('      if (value === null && !shape.__nullable) issues.push(`${path}: null no observado`);');
  L.push('      return;');
  L.push('    }');
  L.push('    validate(value, shape.__opt, path, issues);');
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
  L.push('  if ("__empty_object" in shape) {');
  L.push('    // cuerpo observado sin claves usables: solo se exige objeto');
  L.push('    if (typeof value !== "object" || value === null || Array.isArray(value)) {');
  L.push('      issues.push(`${path}: esperaba objeto, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    }');
  L.push('    return;');
  L.push('  }');
  L.push('  if (typeof value !== "object" || value === null || Array.isArray(value)) {');
  L.push('    issues.push(`${path}: esperaba objeto, llegó ${value === null ? "null" : typeof value}`);');
  L.push('    return;');
  L.push('  }');
  L.push('  const obj = value as Record<string, unknown>;');
  L.push('  for (const key of Object.keys(shape)) {');
  L.push('    const sub = (shape as Record<string, Shape>)[key];');
  L.push('    const optional = sub !== null && typeof sub === "object" && !Array.isArray(sub) && "__opt" in sub;');
  L.push('    if (!(key in obj) || obj[key] === undefined) {');
  L.push('      if (!optional) issues.push(`${path}.${key}: falta en la respuesta`); // opcional: puede faltar');
  L.push('    } else {');
  L.push('      validate(obj[key], sub, `${path}.${key}`, issues);');
  L.push('    }');
  L.push('  }');
  L.push('}');
  L.push('');
  // ---- clase por instancia: transporte + operaciones tipadas ----
  L.push('/**');
  L.push(' * Cliente configurado por instancia: transporte endurecido (timeout');
  L.push(' * que cubre también la lectura del cuerpo, reintentos idempotentes,');
  L.push(' * errores tipados) y TODAS las operaciones de la API como métodos.');
  L.push(' */');
  L.push('export class ApiClient {');
  L.push('  readonly baseUrl: string;');
  L.push('  /** Confirmación de escrituras: false por defecto; los POST/PUT/PATCH/DELETE lanzan antes de tocar la red. */');
  L.push('  confirmWrites: boolean;');
  L.push('  private readonly timeoutMs: number;');
  L.push('  private readonly retries: number;');
  L.push('  private readonly doFetch: typeof fetch;');
  L.push('  private readonly allowHosts: string[] | null;');
  L.push('');
  L.push('  constructor(opts: ApiClientOptions) {');
  L.push('    const url = new URL(opts.baseUrl); // valida el formato');
  L.push('    if (url.protocol !== "http:" && url.protocol !== "https:") {');
  L.push('      throw new Error(`Protocolo no permitido: ${url.protocol} (solo http/https)`);');
  L.push('    }');
  L.push('    if (opts.allowHosts && !opts.allowHosts.includes(url.hostname)) {');
  L.push('      throw new ApiHostError(url.hostname, opts.allowHosts);');
  L.push('    }');
  L.push('    this.baseUrl = url.origin + url.pathname.replace(/\\/$/, "");');
  L.push('    this.timeoutMs = opts.timeoutMs ?? 10_000;');
  L.push('    this.confirmWrites = opts.confirmWrites === true;');
  L.push('    this.retries = Math.max(0, Math.min(3, opts.retries ?? 1));');
  L.push('    this.doFetch = opts.fetchImpl ?? fetch;');
    L.push('    this.allowHosts = opts.allowHosts ?? null;');
  L.push('  }');
  L.push('');
  L.push('  /** Transporte central: timeout (incluida la lectura del cuerpo), reintentos idempotentes, errores tipados. */');
  L.push('  async request<T>(');
  L.push('    method: string,');
  L.push('    path: string,');
  L.push('    shape: Shape,');
  L.push('    init: RequestInit & { query?: Record<string, string | null> } = {},');
  L.push('  ): Promise<T> {');
  L.push('    // guarda de escrituras: ANTES de construir la URL o tocar la red');
  L.push('    if (!this.confirmWrites && !["GET", "HEAD"].includes(method)) {');
  L.push('      throw new ApiWriteGuardError(`${method} ${path}`, "confirmWrites no está activado: usa createApiClient({ confirmWrites: true }) o setConfirmWrites(true), y asegúrate de apuntar a staging");');
  L.push('    }');
  L.push('    const url = new URL(path, this.baseUrl + "/");');
    L.push('    // R10: allowHosts se aplica a la URL FINAL de ESTA petición (no solo');
    L.push('    // a baseUrl): una operación de otro host (URL absoluta, iframes/CDN)');
    L.push('    // solo se permite si su host está autorizado explícitamente.');
    L.push('    if (this.allowHosts && !this.allowHosts.includes(url.hostname)) {');
    L.push('      throw new ApiHostError(url.hostname, this.allowHosts);');
    L.push('    }');
  L.push('    // L-6: null = "no enviar esta clave" (default de variante sin esa query)');
  L.push('    if (init.query) for (const [k, v] of Object.entries(init.query)) if (v !== null && v !== undefined) url.searchParams.set(k, v);');
  L.push('    const idempotent = method === "GET" || method === "HEAD";');
  L.push('    const maxAttempts = idempotent ? this.retries + 1 : 1;');
  L.push('    const RETRYABLE = new Set([429, 502, 503, 504]);');
  L.push('    const MAX_ERROR_BODY = 2048;');
  L.push('    let lastError: unknown;');
  L.push('    for (let attempt = 1; attempt <= maxAttempts; attempt++) {');
  L.push('      const userSignal = init.signal as AbortSignal | undefined;');
  L.push('      const timeoutCtrl = this.timeoutMs > 0 ? new AbortController() : null;');
  L.push('      const timer = this.timeoutMs > 0');
  L.push('        ? setTimeout(() => timeoutCtrl!.abort(), this.timeoutMs)');
  L.push('        : null;');
  L.push('      const onUserAbort = () => timeoutCtrl?.abort();');
  L.push('      userSignal?.addEventListener("abort", onUserAbort, { once: true });');
  L.push('      // NOTA: el temporizador NO se limpia al llegar las cabeceras:');
  L.push('      // cubre también resp.text()/JSON.parse para que un cuerpo que se');
  L.push('      // atasca a mitad de envío caiga en ApiTimeoutError igualmente.');
  L.push('      // OJO: abort() no interrumpe por sí solo un resp.text() ya en curso');
  L.push('      // cuando el cuerpo es un stream local (fetch real sí corta el socket,');
  L.push('      // pero un Response construido/fixture no está conectado al signal),');
  L.push('      // así que se compite la lectura contra el aborto con Promise.race.');
  L.push('      const guard = async <R>(run: () => Promise<R>): Promise<R> => {');
  L.push('        const read = run();');
  L.push('        const failFast = (timeoutCtrl?.signal ?? userSignal)');
  L.push('          ? new Promise<never>((_, rej) => {');
  L.push('              const onAbort = () => rej(userSignal?.aborted && !timeoutCtrl?.signal.aborted');
  L.push('                ? new DOMException("aborted", "AbortError")');
  L.push('                : new ApiTimeoutError(path, this.timeoutMs));');
  L.push('              const sig = timeoutCtrl?.signal ?? userSignal!;');
  L.push('              if (sig.aborted) onAbort();');
  L.push('              else sig.addEventListener("abort", onAbort, { once: true });');
  L.push('              read.catch(() => {}); // evita unhandled rejection en la carrera');
  L.push('            })');
  L.push('          : null;');
  L.push('        try {');
  L.push('          return await (failFast ? Promise.race([read, failFast]) : read);');
  L.push('        } catch (err) {');
  L.push('          if (userSignal?.aborted) throw err; // cancelación del usuario: no reinterpretar');
  L.push('          if (timeoutCtrl?.signal.aborted) throw new ApiTimeoutError(path, this.timeoutMs);');
  L.push('          throw err;');
  L.push('        }');
  L.push('      };');
  L.push('      let resp: Response;');
  L.push('      try {');
  L.push('        resp = await this.doFetch(url, {');
  L.push('          ...init,');
  L.push('          method,');
  L.push('          signal: timeoutCtrl ? timeoutCtrl.signal : userSignal,');
  L.push('          headers: {');
  if (withCookies) L.push('            ...(COOKIE ? { Cookie: COOKIE } : {}),');
  L.push('            ...(init.headers as Record<string, string> | undefined),');
  L.push('          },');
  L.push('        });');
  L.push('      } catch (err) {');
  L.push('        if (timer) clearTimeout(timer);');
  L.push('        userSignal?.removeEventListener("abort", onUserAbort);');
  L.push('        if (userSignal?.aborted) throw err;');
  L.push('        if (timeoutCtrl?.signal.aborted) {');
  L.push('          if (idempotent && attempt < maxAttempts) { lastError = new ApiTimeoutError(path, this.timeoutMs); continue; }');
  L.push('          throw new ApiTimeoutError(path, this.timeoutMs);');
  L.push('        }');
  L.push('        if (idempotent && attempt < maxAttempts) { lastError = err; continue; }');
  L.push('        throw err;');
  L.push('      }');
  L.push('      try {');
  L.push('        // 304 no es "ok" para fetch pero SÍ es respuesta válida sin cuerpo');
  L.push('        if (resp.status === 304 || resp.status === 204 || resp.status === 205) return null as T;');
  L.push('        if (!resp.ok) {');
  L.push('          const requestId = resp.headers.get("x-request-id") ?? resp.headers.get("request-id");');
  L.push('          let detail = "";');
  L.push('          try { detail = (await guard(() => resp.text())).slice(0, MAX_ERROR_BODY); } catch { /* ilegible */ }');
  L.push('          const err = new ApiError(resp.status, url.pathname + url.search, detail, requestId);');
  L.push('          if (idempotent && RETRYABLE.has(resp.status) && attempt < maxAttempts) {');
  L.push('            // Retry-After: segundos ("120") o fecha HTTP (RFC 9110 §10.7.3)');
  L.push('            const raRaw = resp.headers.get("retry-after");');
  L.push('            let raMs = Number(raRaw) * 1000;');
  L.push('            if (!Number.isFinite(raMs) && raRaw) {');
  L.push('              const at = Date.parse(raRaw); // fecha HTTP: "Wed, 21 Oct 2015 07:28:00 GMT"');
  L.push('              if (Number.isFinite(at)) raMs = Math.max(0, at - Date.now());');
  L.push('            }');
  L.push('            const backoff = Math.min(8000, 400 * 2 ** (attempt - 1)) + Math.random() * 250;');
  L.push('            await new Promise((r) => setTimeout(r, Number.isFinite(raMs) && raMs > 0 ? raMs : backoff));');
  L.push('            lastError = err;');
  L.push('            continue;');
  L.push('          }');
  L.push('          throw err;');
  L.push('        }');
  L.push('        // cuerpo vacío: texto primero, sin fiarse de content-length');
  L.push('        const text = await guard(() => resp.text());');
  L.push('        if (!text) return null as T;');
  L.push('        const ct = (resp.headers.get("content-type") ?? "").toLowerCase();');
  L.push('        const isJson = ct.includes("json") || ct.includes("+json");');
  L.push('        if (isJson || shape !== null) {');
  L.push('          let data: unknown;');
  L.push('          try {');
  L.push('            data = JSON.parse(text);');
  L.push('          } catch (err) {');
  L.push('            throw new ApiParseError(path, (err as Error).message);');
  L.push('          }');
  L.push('          const issues: string[] = [];');
  L.push('          validate(data, shape, "$", issues);');
  L.push('          if (issues.length) throw new ApiValidationError(path, issues.slice(0, 5));');
  L.push('          return data as T; // forma validada contra el esquema mergeado');
  L.push('        }');
  L.push('        return text as unknown as T;');
  L.push('      } finally {');
  L.push('        if (timer) clearTimeout(timer); // tras leer y procesar el cuerpo');
  L.push('        userSignal?.removeEventListener("abort", onUserAbort);');
  L.push('      }');
  L.push('    }');
  L.push('    throw lastError;');
  L.push('  }');
  L.push('');
  // métodos de operación (dentro de la clase)
  for (const { m, c, retTs, sig, lines } of opBodies) {
    const variants = m.group.length > 1 ? `, consolidando ${m.group.length} llamadas observadas` : '';
    L.push(`  /** ${m.key}${variants} — estado observado ${c.status ?? '?'}. */`);
    L.push(`  ${m.fn}(${sig}): Promise<${retTs}> {`);
    for (const l of lines) L.push(l);
    L.push('  }');
    L.push('');
  }
  L.push('}');
  L.push('');
  // ---- factory ----
  L.push('/** Crea un cliente con configuración propia y TODAS las operaciones como métodos. */');
  L.push('export function createApiClient(opts: ApiClientOptions): ApiClient {');
  L.push('  return new ApiClient(opts);');
  L.push('}');
  L.push('');
  // ---- compat global: cliente por defecto resuelto EN CADA LLAMADA ----
  L.push(`export let BASE_URL: string = ${JSON.stringify(host || 'https://example.com')};`);
  L.push('');
  L.push('/**');
  L.push(' * @deprecated Configuración global mantenida por compatibilidad: las');
  L.push(' * funciones exportadas usan un cliente que relee BASE_URL en cada');
  L.push(' * llamada (setBaseUrl surte efecto inmediato). Para varios clientes,');
  L.push(' * tests en paralelo o configuración inmutable usa createApiClient().');
  L.push(' */');
  L.push('export function setBaseUrl(url: string): void {');
  L.push('  const u = new URL(url);');
  L.push('  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Protocolo no permitido: ${u.protocol}`);');
  L.push('  BASE_URL = u.toString().replace(/\\/$/, "");');
  L.push('}');
  L.push('');
  L.push('// El cliente por defecto se resuelve EN CADA LLAMADA: setBaseUrl() y');
  L.push('// setConfirmWrites() siguen funcionando para las funciones exportadas');
  L.push('// (no se congelan al importar).');
  L.push('let cachedDefault: ApiClient | null = null;');
  L.push('let cachedDefaultUrl: string | null = null;');
  L.push('export let CONFIRM_WRITES = false;');
  L.push('');
  L.push('/** Activa/desactiva las escrituras para las funciones exportadas (mismo mecanismo que setBaseUrl). */');
  L.push('export function setConfirmWrites(on: boolean): void {');
  L.push('  CONFIRM_WRITES = on === true;');
  L.push('}');
  L.push('');
  L.push('function defaultClient(): ApiClient {');
  L.push('  if (!cachedDefault || cachedDefaultUrl !== BASE_URL || cachedDefault.confirmWrites !== CONFIRM_WRITES) {');
  L.push('    cachedDefault = createApiClient({ baseUrl: BASE_URL, confirmWrites: CONFIRM_WRITES });');
  L.push('    cachedDefaultUrl = BASE_URL;');
  L.push('  }');
  L.push('  return cachedDefault;');
  L.push('}');
  L.push('');
  // ---- esquemas + interfaces: SIEMPRE que hay respuesta JSON ----
  if (opMeta.some(m => m.shape)) {
    L.push('/* Esquemas runtime (validación) y tipos derivados de ellos. */');
    for (const m of opMeta) {
      if (!m.shape) continue;
      L.push(`/** Esquema mergeado de ${m.key} (todas las variantes capturadas). */`);
      L.push(`export const ${m.shapeConst}: Shape = ${JSON.stringify(m.shape)};`);
      L.push('');
      L.push(`/** Respuesta de ${m.key}. Campos opcionales: no aparecían en todas las capturas. */`);
      const tsTypeStr = typeFromShapeV2(m.shape);
      if (/^Record<|^unknown/.test(tsTypeStr)) {
        L.push(`export type ${m.typeName} = ${tsTypeStr};`);
      } else {
        L.push(`export interface ${m.typeName} ${tsTypeStr};`);
      }
      L.push('');
    }
  }
  // ---- funciones exportadas (delegan en el cliente por defecto) ----
  for (const { m, c, retTs, sig, lines } of opBodies) {
    const variants = m.group.length > 1 ? `, consolidando ${m.group.length} llamadas observadas` : '';
    L.push(`/** ${m.key}${variants} — estado observado ${c.status ?? '?'}. */`);
    L.push(`export async function ${m.fn}(${sig}): Promise<${retTs}> {`);
    for (const l of lines) L.push(l.replace('this.request', 'defaultClient().request'));
    L.push('}');
    L.push('');
  }
  return finalizeFiles([
    { name: 'api_client.ts', language: 'typescript', content: L.join('\n') },
    { name: 'demo.ts', language: 'typescript', content: genTsDemo(opMeta, host) },
    // verificación de contratos: fixtures reales o en vivo (solo GET)
    { name: 'check_fixture.ts', language: 'typescript', content: genCheckFixtureTs(opMeta, host) },
    // comportamiento del transporte con fetch simulado (cero red)
    { name: 'client_behavior.test.ts', language: 'typescript', content: genBehaviorTestTs(opMeta) },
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
        include: ['api_client.ts', 'demo.ts', 'check_fixture.ts', 'client_behavior.test.ts'],
      }, null, 2),
    },
    {
      name: 'package.json', language: 'json', content: JSON.stringify({
        name: safeName(project.name).toLowerCase() || 'api-client',
        version: '1.0.0',
        type: 'module',
        scripts: {
          demo: 'tsx demo.ts',
          'demo:write': 'tsx demo.ts --write',
          typecheck: 'tsc --noEmit',
          // suite de comportamiento vía tsx: sin conflicto tsc-archivo-vs-tsconfig
          // (TS5112 en TS 6) ni flags de entorno; typecheck aparte con npm run typecheck
          test: 'tsx --test client_behavior.test.ts',
          'check:fixtures': 'tsx check_fixture.ts',
        },
        devDependencies: { tsx: '^4', typescript: '^5', '@types/node': '^22' },
      }, null, 2),
    },
  ], 'typescript');
}

/** Demo seguro: solo lectura por defecto; --write con confirmación explícita. */
function genTsDemo(opMeta, host) {
  // R8: total de entradas de LECTURA que el loop de abajo emitiría (una por
  // valor observado del primer marcador de ruta), para el docstring, el aviso
  // de producción y el mensaje del smoke corto.
  let nTotalReads = 0;
  for (const m of opMeta) {
    const c = m.group[0];
    if (!['GET', 'HEAD'].includes(c.method)) continue;
    let variants = 1;
    if (m.pp.length) {
      const seen = new Set();
      const markerIdx = m.pp[0].idx;
      for (const g of m.group) {
        const seg = urlPath(g).split('/')[markerIdx];
        const val = seg ? decodeURIComponent(seg) : null;
        if (val && !seen.has(val)) seen.add(val);
      }
      variants = seen.size || 1;
    }
    nTotalReads += variants;
  }
  const L = [];
  L.push('/**');
  L.push(' * Smoke test del cliente generado.');
  L.push(' *');
  L.push(' * Por defecto SOLO LECTURA: no ejecuta operaciones de escritura (POST/');
  L.push(' * PUT/DELETE/PATCH), para poder lanzarlo contra cualquier entorno sin');
  L.push(' * efectos secundarios.');
  L.push(' *');
  L.push(' *   npm run demo            → corto por defecto (máx. 12 lecturas de');
  L.push(' *                            ' + nTotalReads + '); --full recorre todas');
  L.push(' *   npm run demo:write      → incluye escrituras, PIDE CONFIRMACIÓN');
  L.push(' *                            interactiva con el listado y la URL destino;');
  L.push(' *                            usa staging: los POST usan los valores');
  L.push(' *                            observados en el tráfico y pueden mutar datos');
  L.push(' *                            reales o disparar reportes/métricas.');
  L.push(' *   --yes                   → omite la confirmación; SOLO con');
  L.push(' *                            RAE_CONFIRM_WRITES=1 (staging/CI)');
  L.push(' */');
  const fns = opMeta.map(m => m.fn);
  L.push('import process from "node:process";');
  L.push('import {');
  L.push('  ApiError,');
  L.push('  ApiParseError,');
  L.push('  ApiTimeoutError,');
  L.push('  ApiValidationError,');
  L.push('  setBaseUrl,');
  L.push('  setConfirmWrites,');
  L.push(`  ${fns.join(', ')},`);
  L.push('} from "./api_client.js";');
  L.push('');
  L.push('const WRITE = process.argv.includes("--write");');
  L.push('// R8: smoke corto por defecto. --full recorre TODAS las ' + nTotalReads + ' lecturas observadas.');
  L.push('const FULL = process.argv.includes("--full");');
  L.push('const MAX_SMOKE = 12; // lecturas del smoke corto (equilibrio cobertura/tráfico)');
  L.push('// --yes solo con confirmación de entorno: evita mutar producción por accidente');
  L.push('const YES = process.argv.includes("--yes") && (process.env.RAE_CONFIRM_WRITES === "1" || process.env.RAE_CONFIRM_WRITES === "true");');
  L.push('if (process.argv.includes("--yes") && !YES) {');
  L.push('  console.error("--yes ignorado: exporta RAE_CONFIRM_WRITES=1 para omitir la confirmación (solo staging/CI).");');
  L.push('}');
  L.push('// RAE_BASE_URL: apunta el smoke test a staging/local sin tocar el código');
  L.push('if (process.env.RAE_BASE_URL) setBaseUrl(process.env.RAE_BASE_URL);');
  // R10: destino final (host dominante + dest por endpoint), igual que JS.
  L.push(`const DESTINO = process.env.RAE_BASE_URL || ${JSON.stringify(host)};`);
  L.push(`const HOST_BASE: string = ${JSON.stringify(host)}; // host dominante capturado`);
  L.push('const dest = (label: string): string => { const i = label.indexOf("http://") >= 0 ? label.indexOf("http://") : label.indexOf("https://"); if (i < 0) return DESTINO; const o = new URL(label.slice(i)).origin; return o === HOST_BASE ? DESTINO : o; };');
  L.push(`const ES_PROD = DESTINO === ${JSON.stringify(host)};`);
  L.push('const WRITES_TO_PROD = process.env.RAE_WRITES_TO_PRODUCTION === "1" || process.env.RAE_WRITES_TO_PRODUCTION === "true";');
  L.push('const EXTERNAL_OK = process.env.RAE_EXTERNAL_WRITES === "1" || process.env.RAE_EXTERNAL_WRITES === "true";');
  L.push('if (ES_PROD) {');
  L.push('  // R8: sin RAE_BASE_URL el smoke va al host de producción: avisar y no recorrer todo');
  L.push(`  console.warn(\`⚠ Sin RAE_BASE_URL, el smoke test va a PRODUCCIÓN (\${DESTINO}, host dominante de la captura) con \${FULL ? ${JSON.stringify(String(nTotalReads))} + ' lecturas (full)' : '12 lecturas'}. Apunta a staging con RAE_BASE_URL si no es lo que quieres.\`);`);
  L.push('  // R9: --write contra producción se BLOQUEA (antes solo avisaba).');
  L.push('  // Escape hatch explícito para quien de verdad lo quiera.');
  L.push('  if (WRITE && !WRITES_TO_PROD) {');
  L.push('    console.error("✖ --write contra PRODUCCIÓN está bloqueado. Las escrituras mutan datos reales.");');
  L.push('    console.error("   Apunta a staging (RAE_BASE_URL) o, si de verdad quieres escribir en producción,");');
  L.push('    console.error("   exporta RAE_WRITES_TO_PRODUCTION=1 para asumirlo explícitamente.");');
  L.push('    process.exit(1);');
  L.push('  }');
  L.push('}');
  L.push('');
  L.push('async function main(): Promise<void> {');
  L.push('  const endpoints: Array<{ method: string; label: string; write: boolean; fn: string; invoke: () => Promise<unknown> }> = [');
  for (const m of opMeta) {
    const c = m.group[0];
    const pp = m.pp;
    const qk = Object.keys(c.query || {});
    const bodyJson = c.requestBody ? tryParseJson(c.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const am = argMapper([...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])]);
    const ca = k => camel(am.get(k));
    const parts = [];
    for (const k of qk) parts.push(`${ca(k)}: ${JSON.stringify(s(c.query[k]))}`);
    if (flatBody) for (const k of Object.keys(flatBody)) parts.push(`${ca(k)}: ${JSON.stringify(flatBody[k])}`);
    const write = !['GET', 'HEAD'].includes(c.method);
    // fusión literal→paramétrica: cada valor observado del primer marcador
    // de ruta genera SU entrada en el smoke test (p. ej. {manga} por un lado
    // y "nova" por otro), para cubrir todas las variantes capturadas.
    // OJO: el valor se extrae por POSICIÓN de segmento (como routeTemplate),
    // no con pathParams: "nova" no calza como slug (sin guiones) y las
    // llamadas fusionadas desde plantillas literales no lo traerían.
    const markerVals = [];
    if (pp.length) {
      const seen = new Set();
      const markerIdx = pp[0].idx;
      for (const g of m.group) {
        const seg = urlPath(g).split('/')[markerIdx];
        const val = seg ? decodeURIComponent(seg) : null;
        if (val && !seen.has(val)) { seen.add(val); markerVals.push(val); }
      }
    }
    const variants = markerVals.length ? markerVals : [null];
    for (const val of variants) {
      const vparts = [...parts];
      if (pp.length) vparts.push(`${ca(pp[0].name)}: ${JSON.stringify(val)}`);
      for (const p of pp.slice(1)) vparts.push(`${ca(p.name)}: ${JSON.stringify(p.value)}`);
      const call = vparts.length ? `${m.fn}({ ${vparts.join(', ')} })` : `${m.fn}()`;
      const label = pp.length && val ? `${m.key.replace(`{${pp[0].name}}`, String(val))}` : m.key;
      L.push(`    { method: ${JSON.stringify(c.method)}, label: ${JSON.stringify(label)}, write: ${write}, fn: ${JSON.stringify(m.fn)}, invoke: () => ${call} },`);
    }
  }
  L.push('  ];');
  L.push('    // R10: destino final. Escrituras cuyo destino ≠ base (host externo,');
  L.push('    // iframes/CDN) NO siguen a RAE_BASE_URL: aunque apuntes a staging, esa');
  L.push('    // escritura iría al dominio externo REAL. Sin autorización explícita,');
  L.push('    // aborta antes de pedir confirmación (y antes de listar nada).');
  L.push('    if (WRITE && !EXTERNAL_OK) {');
  L.push('      const externas = endpoints.filter(e => e.write && dest(e.label) !== DESTINO);');
  L.push('      if (externas.length) {');
  L.push('        console.error("✖ --write con destinos EXTERNOS sin autorizar:");');
  L.push('        for (const e of externas) console.error(`   ${e.label} → ${dest(e.label)}`);');
  L.push('        console.error("   Esas escrituras van a OTRO host aunque RAE_BASE_URL apunte a staging.");');
  L.push('        console.error("   Si de verdad quieres escribirlas, exporta RAE_EXTERNAL_WRITES=1 (además de la confirmación normal).");');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('    }');
  L.push('  const writes = endpoints.filter((e) => e.write);');
  L.push('  let plan = endpoints.filter((e) => !e.write);');
  L.push('  // R8: smoke corto por defecto: una lectura por operación, máx. MAX_SMOKE.');
  L.push('  // --full recorre todas las variantes observadas de cada operación.');
  L.push('  if (!FULL && plan.length > MAX_SMOKE) {');
  L.push('    const vistos = new Set<string>();');
  L.push('    const corto: typeof plan = [];');
  L.push('    for (const e of plan) {');
  L.push('      const base = e.fn; // R8: una lectura por operación, no por variantes de ruta');
  L.push('      if (vistos.has(base)) continue;');
  L.push('      vistos.add(base);');
  L.push('      corto.push(e);');
  L.push('      if (corto.length >= MAX_SMOKE) break;');
  L.push('    }');
  L.push(`    console.log(\`Smoke corto: \${corto.length}/\${plan.length} lecturas (usa --full para las \${plan.length})\`);`);
  L.push('    plan = corto;');
  L.push('  }');
  L.push('  if (!WRITE && writes.length > 0) {');
  L.push('    console.log(`Modo solo-lectura: ${writes.length} operación(es) de escritura omitidas (usa --write para incluirlas)`);');
  L.push('  }');
  L.push('  if (WRITE && writes.length > 0) {');
  L.push('    // las escrituras se muestran ANTES de ejecutar: método, ruta y destino');
  L.push('    console.log(`\n⚠  --write: estás a punto de ejecutar ESCRITURAS — destinos FINALES:`);');
  L.push('    for (const w of writes) console.log(`   ${w.label} → ${dest(w.label)}`);');
  L.push('    if (!YES) {');
  L.push('      if (!process.stdin.isTTY) {');
  L.push('        console.log(`\nSin TTY interactiva: usa RAE_CONFIRM_WRITES=1 --yes para confirmar escrituras contra ${DESTINO} (solo staging/CI).`);');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('      process.stdout.write(`\n¿Continuar? Estas operaciones mutan datos reales en ${[...new Set(writes.map(w => dest(w.label)))].join(", ")} [y/N] `);');
  L.push('      const answer = await new Promise<string>((resolve) => {');
  L.push('        process.stdin.setEncoding("utf8");');
  L.push('        process.stdin.once("data", (d) => resolve(String(d).trim().toLowerCase()));');
  L.push('      });');
  L.push('      if (answer !== "y" && answer !== "yes") {');
  L.push('        console.log("Cancelado: no se ejecutó ninguna escritura.");');
  L.push('        process.exit(1);');
  L.push('      }');
  L.push('    }');
  L.push('    // escrituras confirmadas: activar la guarda del cliente (las');
  L.push('    // funciones exportadas rechazan POST/PUT/PATCH/DELETE sin esto)');
  L.push('    setConfirmWrites(true);');
  L.push('    plan = [...plan, ...writes];');
  L.push('  }');
  L.push('  let ok = 0;');
  L.push('  let fail = 0;');
  L.push('  const latencias: number[] = [];');
  L.push('  for (const { label, write, invoke } of plan) {');
  L.push('    const t0 = Date.now();');
  L.push('    try {');
  L.push('      const data = await invoke();');
  L.push('      const ms = Date.now() - t0;');
  L.push('      latencias.push(ms);');
  L.push('      const resumen = data === null ? "sin cuerpo (204/304) → null" : JSON.stringify(data).slice(0, 100);');
  L.push('      console.log(`OK   ${label} (${ms} ms)${write ? " [write]" : ""} → ${resumen}`);');
  L.push('      ok++;');
  L.push('    } catch (e) {');
  L.push('      const ms = Date.now() - t0;');
  L.push('      if (e instanceof ApiError) {');
  L.push('        console.error(`FAIL ${label} (${ms} ms) → HTTP ${e.status}${e.requestId ? ` [${e.requestId}]` : ""}`);');
  L.push('      } else if (e instanceof ApiValidationError) {');
  L.push('        console.error(`FAIL ${label} (${ms} ms) → contrato: ${e.issues.slice(0, 2).join("; ")}`);');
  L.push('      } else if (e instanceof ApiParseError || e instanceof ApiTimeoutError) {');
  L.push('        console.error(`FAIL ${label} (${ms} ms) → ${e.message}`);');
  L.push('      } else {');
  L.push('        console.error(`FAIL ${label} (${ms} ms) → ${(e as Error).message}`);');
  L.push('      }');
  L.push('      fail++;');
  L.push('    }');
  L.push('    await new Promise((r) => setTimeout(r, 300)); // rate-limit amable');
  L.push('  }');
  L.push('  const p50 = latencias.length ? latencias.sort((a, b) => a - b)[Math.floor(latencias.length / 2)] : 0;');
  L.push('  const p95 = latencias.length ? latencias[Math.floor(latencias.length * 0.95)] : 0;');
  L.push('  console.log(`\\n${ok} OK, ${fail} FAIL de ${plan.length} operaciones · latencia p50 ${p50} ms, p95 ${p95} ms`);');
  L.push('  if (fail > 0) throw new Error(`${fail} operación(es) fallaron`);');
  L.push('}');
  L.push('');
  L.push('main().catch((e) => {');
  L.push('  console.error("Error fatal del demo:", e);');
  L.push('  process.exitCode = 1;');
  L.push('});');
  L.push('');
  return L.join('\n');
}
/* ------------------------------------------------------------------ */

export function genGo(project) {
  project = safeProject(project);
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
  const base = baseOrigin(calls);
  L.push(`const baseURL = ${JSON.stringify(base)}`);
  L.push('');
  L.push('var client = &http.Client{}');
  L.push('');
  L.push(...dtoDefinitions('go', calls, names));
  for (const c of calls) {
    const fn = pascal(names.get(c.id));
    L.push(`// ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`func ${fn}() (string, error) {`);
    const body = c.requestBody;
    const bodyArg = body ? `strings.NewReader(${JSON.stringify(body)})` : 'nil';
    const abs = absoluteUrl(c, base);
    L.push(`\treq, err := http.NewRequest(${JSON.stringify(c.method)}, ${abs ? JSON.stringify(abs) : `baseURL+${JSON.stringify(urlPath(c) + qsLiteral(c))}`}, ${bodyArg})`);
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
  return finalizeFiles([{ name: 'main.go', language: 'go', content: L.join('\n') }], 'go');
}

/* ------------------------------------------------------------------ */
/* Generador Java                                                      */
/* ------------------------------------------------------------------ */

export function genJava(project) {
  project = safeProject(project);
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
  const base = baseOrigin(calls);
  L.push(`    private static final String BASE_URL = ${JSON.stringify(base)};`);
  L.push('    private static final HttpClient HTTP = HttpClient.newBuilder()');
  L.push('            .connectTimeout(Duration.ofSeconds(30))');
  L.push('            .build();');
  L.push('');
  L.push(...dtoDefinitions('java', calls, names));
  for (const c of calls) {
    const fn = camel(names.get(c.id));
    L.push(`    /** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`    public static String ${fn}() throws Exception {`);
    const hs = headersWithBodyType(c);
    const abs = absoluteUrl(c, base);
    L.push(`        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(${abs ? JSON.stringify(abs) : `BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}`}))`);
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
  return finalizeFiles([{ name: 'ApiClient.java', language: 'java', content: L.join('\n') }], 'java');
}

/* ------------------------------------------------------------------ */
/* Generador C#                                                        */
/* ------------------------------------------------------------------ */

export function genCSharp(project) {
  project = safeProject(project);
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
  const base = baseOrigin(calls);
  L.push(`    private const string BaseUrl = ${JSON.stringify(base)};`);
  L.push('    private static readonly HttpClient Http = new HttpClient();');
  L.push('');
  // DTOs al final del archivo, fuera de ApiClient.

  for (const c of calls) {
    const fn = pascal(names.get(c.id));
    L.push(`    // ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`    public static async Task<string> ${fn}()`);
    L.push('    {');
    L.push('        using var req = new HttpRequestMessage(');
    L.push(`            new HttpMethod(${JSON.stringify(c.method)}),`);
    const abs = absoluteUrl(c, base);
    L.push(`            ${abs ? JSON.stringify(abs) : `BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))}`});`);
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
  L.push(...dtoDefinitions('csharp', calls, names));
  return finalizeFiles([{ name: 'ApiClient.cs', language: 'csharp', content: L.join('\n') }], 'csharp');
}

/* ------------------------------------------------------------------ */
/* Generador PHP                                                       */
/* ------------------------------------------------------------------ */

export function genPHP(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('<?php');
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('// Cada función replica una llamada observada (query y cuerpo literales).');
  L.push('');
  const base = baseOrigin(calls);
  L.push(`$BASE_URL = ${JSON.stringify(base)};`);
  L.push('');
  L.push(...dtoDefinitions('php', calls, names));
  for (const c of calls) {
    const fn = names.get(c.id);
    L.push(`/** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`function ${fn}(string $baseUrl = '%%BASE%%'): string {`);
    const abs = absoluteUrl(c, base);
    L.push(abs
      ? `    $url = ${JSON.stringify(abs)}; // otro host: URL absoluta (R9)`
      : `    $url = ($baseUrl === '%%BASE%%' ? $GLOBALS['BASE_URL'] : $baseUrl) . ${JSON.stringify(urlPath(c) + qsLiteral(c))};`);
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
  return finalizeFiles([{ name: 'api_client.php', language: 'php', content: L.join('\n') }], 'php');
}

/* ------------------------------------------------------------------ */
/* Generador Ruby                                                      */
/* ------------------------------------------------------------------ */

export function genRuby(project) {
  project = safeProject(project);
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
  const base = baseOrigin(calls);
  L.push(`BASE_URL = ${JSON.stringify(base)}`);
  L.push('');
  L.push(...dtoDefinitions('ruby', calls, names));
  for (const c of calls) {
    const fn = names.get(c.id);
    L.push(`# ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`def ${fn}`);
    const abs = absoluteUrl(c, base);
    L.push(`  uri = URI.join(BASE_URL + "/", ${JSON.stringify(abs || (urlPath(c) + qsLiteral(c)))})`);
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
  return finalizeFiles([{ name: 'api_client.rb', language: 'ruby', content: L.join('\n') }], 'ruby');
}

function rubyClassForMethod(m) {
  const map = { GET: 'Get', POST: 'Post', PUT: 'Put', DELETE: 'Delete', PATCH: 'Patch', HEAD: 'Head', OPTIONS: 'Options' };
  return map[m] || 'Get';
}

/* ------------------------------------------------------------------ */
/* Generador C (libcurl)                                               */
/* ------------------------------------------------------------------ */

export function genC(project) {
  project = safeProject(project);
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
  const base = baseOrigin(calls);
  L.push(`#define BASE_URL ${JSON.stringify(base)}`);
  L.push('');
  L.push(...dtoDefinitions('c', calls, names));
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
  L.push('static char *rae_join(const char *a, const char *b) {');
  L.push('  size_t n = strlen(a) + strlen(b) + 1;');
  L.push('  char *out = malloc(n);');
  L.push('  if (!out) return NULL;');
  L.push('  snprintf(out, n, "%s%s", a, b);');
  L.push('  return out;');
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
    const otherOrigin = urlHost(c) && urlHost(c) !== base ? urlHost(c) : null;
    L.push(`  curl_easy_setopt(curl, CURLOPT_URL, rae_join(${otherOrigin ? JSON.stringify(otherOrigin) : 'BASE_URL'}, "${escBs(urlPath(c) + qsLiteral(c))}"));`);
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
  return finalizeFiles([{ name: 'api_client.c', language: 'c', content: L.join('\n') }], 'c');
}

/* ------------------------------------------------------------------ */
/* Generador PowerShell                                                */
/* ------------------------------------------------------------------ */

export function genPowerShell(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const names = fnNames(calls);
  const L = [];
  L.push('# Cliente API generado con rae-web (modo manual).');
  L.push(`# Proyecto: ${project.name}`);
  L.push('# Requiere PowerShell 7+ (pwsh).');
  L.push('');
  const base = baseOrigin(calls);
  L.push(`$BaseUrl = ${JSON.stringify(base)}`);
  L.push('');
  L.push(...dtoDefinitions('powershell', calls, names));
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
      const abs = absoluteUrl(c, base);
      const uri = abs ? JSON.stringify(abs) : `($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))})`;
      L.push(`        $resp = Invoke-RestMethod -Uri ${uri} -Method ${c.method} -Headers $headers -Body ${JSON.stringify(body)} -ContentType ${JSON.stringify(c.requestBodyType === 'json' ? 'application/json' : 'text/plain')} -ErrorAction Stop`);
    } else {
      const abs = absoluteUrl(c, base);
      const uri = abs ? JSON.stringify(abs) : `($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))})`;
      L.push(`        $resp = Invoke-RestMethod -Uri ${uri} -Method ${c.method} -Headers $headers -ErrorAction Stop`);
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
  return finalizeFiles([{ name: 'api_client.ps1', language: 'powershell', content: L.join('\n') }], 'powershell');
}

/* ------------------------------------------------------------------ */
/* OpenAPI 3.0                                                         */
/* ------------------------------------------------------------------ */

export function genOpenApi(project) {
  project = safeProject(project);
  const calls = project.selectedCalls;
  const primaryHost = dominantHost(calls) || 'https://example.com';
  let primaryHostname = '';
  try { primaryHostname = new URL(primaryHost).host; } catch { /* ejemplo */ }

  const spec = {
    openapi: '3.0.3',
    info: {
      title: project.name,
      description: 'Contrato API derivado del tráfico capturado con rae-web. ' +
        'Los valores sensibles observados fueron saneados: la autenticación se declara por nombre, sin valores.',
      version: '1.0.0',
    },
    servers: [],
    paths: {},
    components: {
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            message: { type: 'string' },
            code: { type: 'string' },
            status: { type: 'integer' },
          },
          additionalProperties: true,
        },
      },
      securitySchemes: {},
    },
  };

  const hosts = [...new Set(calls.map(c => urlHost(c)).filter(Boolean))].sort();
  spec.servers = (hosts.length ? hosts : [primaryHost]).map(url => ({ url }));

  const usedOperationIds = new Set();
  const usedSchemaNames = new Set(['Error']);
  const usedSecurityNames = new Set();
  const securitySchemeCache = new Map(); // (in+nombre) -> schemeName: una sola vez en components
  const uniqueName = (base, used) => {
    let name = safeName(base || 'operation');
    let candidate = name;
    let n = 2;
    while (used.has(candidate)) candidate = `${name}_${n++}`;
    used.add(candidate);
    return candidate;
  };
  const schemaRef = (base, schema) => {
    if (!schema || !Object.keys(schema).length) return { type: 'object', additionalProperties: true };
    const name = uniqueName(pascal(base), usedSchemaNames);
    spec.components.schemas[name] = schema;
    return { $ref: `#/components/schemas/${name}` };
  };
  const contentTypeOf = (call, fallback = 'application/json') => {
    const raw = String(call.mimeType || '').split(';')[0].trim().toLowerCase();
    return raw || fallback;
  };
  const bodySchema = (samples, base) => {
    const parsed = samples.map(parseJsonBody).filter(v => v !== undefined);
    if (parsed.length) return schemaRef(base, schemaFromSamples(parsed));
    return { type: 'string' };
  };

  // Una operación por método + host + plantilla, igual que JS/TS. El host
  // va como server de la operación para no fusionar espejos/terceros.
  for (const { key, group } of operations(calls)) {
    const { method: rawMethod, host, tpl } = splitOpKey(key);
    const method = rawMethod.toLowerCase();
    if (!['get', 'post', 'put', 'delete', 'patch', 'head', 'options'].includes(method)) continue;
    const template = tpl || '/';
    const first = group[0];
    const flow = first.flow || classifyFlow(first);
    const thirdParty = group.some(c => isThirdPartyCall(c, primaryHostname));
    const resource = template.split('/').filter(Boolean)
      .filter(seg => !/^\{.+\}$/.test(seg))
      .filter(seg => !['api', 'v1', 'v2', 'v3', 'v4', 'v5', 'rest'].includes(seg.toLowerCase()))
      .slice(-2).join('_') || 'root';
    const semanticBase = flow !== 'general'
      ? `${method}_${flow}_${resource}`
      : `${method}_${resource}`;
    const operationId = uniqueName(first.endpointName || semanticBase, usedOperationIds);

    const item = spec.paths[template] || (spec.paths[template] = {});
    // OpenAPI no permite dos operaciones iguales en el mismo path aunque
    // cambie el server; si otro host repite ruta+método se fusiona (abajo,
    // tras construir la operación) y se listan ambos servers.
    const existing = item[method];

    const op = {
      operationId,
      summary: first.endpointName || `${rawMethod} ${template}`,
      tags: [flow, ...(thirdParty ? ['terceros'] : [])],
      'x-rae-flow': flow,
      'x-rae-third-party': thirdParty,
      servers: [{ url: host || primaryHost }],
      'x-rae-hosts': [host || primaryHost],
      parameters: [],
      responses: {},
    };

    const markerNames = template.split('/').filter(seg => /^\{.+\}$/.test(seg))
      .map(seg => seg.slice(1, -1));
    for (const name of markerNames) {
      const values = group.flatMap(c => pathParams(c).filter(p => p.name === name).map(p => p.value));
      op.parameters.push({
        name, in: 'path', required: true,
        schema: inferParameterSchema(values),
      });
    }
    const queryKeys = [...new Set(group.flatMap(c => Object.keys(c.query || {})))].sort();
    for (const name of queryKeys) {
      const values = group.map(c => c.query?.[name]).filter(v => v !== undefined);
      const sensitive = /token|secret|password|api[-_]?key|session|csrf|xsrf|sso|code/i.test(name);
      op.parameters.push({
        name, in: 'query',
        required: group.every(c => name in (c.query || {})),
        schema: sensitive ? { type: 'string' } : inferParameterSchema(values),
        ...(sensitive ? { description: 'Valor sensible: se suministra por entorno, nunca se incrusta.' } : {}),
      });
    }
    const pagination = paginationInfo(group);
    if (pagination) op['x-rae-pagination'] = pagination;
    if (!op.parameters.length) delete op.parameters;

    // Seguridad: solo nombres de cabecera/cookie, jamás valores.
    const security = [];
    const headerNames = [...new Set(group.flatMap(c => Object.keys(c.headers || {})))];
    for (const name of headerNames) {
      if (/^authorization$/i.test(name)) {
        spec.components.securitySchemes.BearerAuth = { type: 'http', scheme: 'bearer' };
        security.push({ BearerAuth: [] });
      } else if (/api[-_]?key|token|csrf|xsrf/i.test(name)) {
        const cacheKey = `header:${name.toLowerCase()}`;
        if (!securitySchemeCache.has(cacheKey)) {
          const schemeName = uniqueName(`${pascal(name)}Auth`, usedSecurityNames);
          spec.components.securitySchemes[schemeName] = { type: 'apiKey', in: 'header', name };
          securitySchemeCache.set(cacheKey, schemeName);
        }
        security.push({ [securitySchemeCache.get(cacheKey)]: [] });
      }
    }
    const cookieNames = [...new Set(group.flatMap(c => Object.keys(c.cookies || {})))];
    for (const name of cookieNames) {
      const cacheKey = `cookie:${name.toLowerCase()}`;
      if (!securitySchemeCache.has(cacheKey)) {
        const schemeName = uniqueName(`${pascal(name)}Cookie`, usedSecurityNames);
        spec.components.securitySchemes[schemeName] = { type: 'apiKey', in: 'cookie', name };
        securitySchemeCache.set(cacheKey, schemeName);
      }
      security.push({ [securitySchemeCache.get(cacheKey)]: [] });
    }
    if (security.length) op.security = security;

    const requestSamples = group.map(c => c.requestBody).filter(Boolean);
    if (requestSamples.length) {
      const isJson = group.some(c => c.requestBodyType === 'json' || parseJsonBody(c.requestBody) !== undefined);
      const isForm = group.some(c => c.requestBodyType === 'form');
      const media = isJson ? 'application/json'
        : isForm ? 'application/x-www-form-urlencoded' : 'text/plain';
      let schema;
      if (isJson) schema = bodySchema(requestSamples, `${operationId}Request`);
      else if (isForm) {
        const fields = {};
        for (const sample of requestSamples) {
          for (const [k, v] of new URLSearchParams(sample)) {
            (fields[k] ||= []).push(v);
          }
        }
        schema = schemaRef(`${operationId}Request`, {
          type: 'object',
          properties: Object.fromEntries(Object.entries(fields).map(([k, vals]) => [k,
            /token|secret|password|api[-_]?key|session|csrf|xsrf|sso|code|email/i.test(k)
              ? { type: 'string' } : inferParameterSchema(vals)])),
          additionalProperties: true,
        });
      } else schema = { type: 'string' };
      op.requestBody = { required: false, content: { [media]: { schema } } };
    }

    const byStatus = new Map();
    for (const call of group) {
      const status = String(call.status ?? 200);
      if (!byStatus.has(status)) byStatus.set(status, []);
      byStatus.get(status).push(call);
    }
    for (const [status, statusCalls] of [...byStatus.entries()].sort()) {
      if (statusCalls.every(isNoBodyStatus)) {
        op.responses[status] = { description: 'Respuesta sin cuerpo' };
        continue;
      }
      const media = contentTypeOf(statusCalls[0]);
      const samples = statusCalls.map(c => c.responseBody).filter(Boolean);
      const schema = media.includes('json')
        ? bodySchema(samples, `${operationId}Response${status}`)
        : { type: 'string' };
      op.responses[status] = {
        description: Number(status) >= 400 ? 'Error observado' : 'Respuesta observada',
        content: { [media]: { schema } },
      };
    }
    if (!Object.keys(op.responses).some(s => Number(s) >= 400)) {
      op.responses.default = {
        description: 'Error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      };
    }
    if (existing) {
      // Fusión multi-host: unión de servers/hosts/parámetros/respuestas/
      // seguridad. Un parámetro que solo aparece en un host deja de ser
      // required; las respuestas nuevas por estado se añaden.
      existing.servers = [...new Map([...(existing.servers || []), ...(op.servers || [])]
        .map(s => [s.url, s])).values()];
      existing['x-rae-hosts'] = [...new Set([...(existing['x-rae-hosts'] || []),
        ...(op['x-rae-hosts'] || [host || primaryHost])])];
      const byParam = new Map((existing.parameters || []).map(prm => [`${prm.in}:${prm.name}`, prm]));
      for (const prm of op.parameters || []) {
        const k = `${prm.in}:${prm.name}`;
        if (byParam.has(k)) {
          const prev = byParam.get(k);
          prev.required = Boolean(prev.required && prm.required);
        } else {
          byParam.set(k, { ...prm, required: prm.in === 'path' ? true : false });
        }
      }
      // parámetros que el otro host no tenía tampoco son required en todos
      const opKeys = new Set((op.parameters || []).map(prm => `${prm.in}:${prm.name}`));
      for (const [k, prm] of byParam) if (!opKeys.has(k) && prm.in !== 'path') prm.required = false;
      existing.parameters = [...byParam.values()];
      if (!existing.parameters.length) delete existing.parameters;
      for (const [status, resp] of Object.entries(op.responses || {})) {
        if (!existing.responses[status]) existing.responses[status] = resp;
      }
      if (op.security?.length) {
        const seenSec = new Set((existing.security || []).map(x => Object.keys(x)[0]));
        existing.security = [...(existing.security || []),
          ...op.security.filter(x => !seenSec.has(Object.keys(x)[0]))];
      }
      if (!existing.requestBody && op.requestBody) existing.requestBody = op.requestBody;
      if (!existing['x-rae-pagination'] && op['x-rae-pagination']) {
        existing['x-rae-pagination'] = op['x-rae-pagination'];
      }
    } else {
      item[method] = op;
    }
  }

  if (!Object.keys(spec.components.securitySchemes).length) delete spec.components.securitySchemes;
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
  project = safeProject(project);
  const calls = project.selectedCalls;
  const g = GENERATORS[langId] || { label: langId };
  const L = [];
  L.push(`# Cliente API · ${project.name}`);
  L.push('');
  L.push(`Generado con **rae-web** (modo manual) en ${g.label}.`);
  L.push('');
  // tabla por OPERACIÓN consolidada (no por llamada capturada): la API real
  // que este cliente expone. El historial de captura completa va al anexo.
  const ops = operations(calls);
  const ctx0 = fixedSegments(calls);
  L.push('## Operaciones');
  L.push('');
  const consolidated = ['javascript', 'typescript', 'openapi'].includes(langId);
  L.push(consolidated
    ? `Este cliente expone **${ops.length} operaciones** (funciones exportadas y métodos de \`ApiClient\`), consolidadas desde las ${calls.length} llamadas capturadas. Las que comparten método y plantilla de ruta se unen en una sola función con la unión de sus parámetros.`
    : `Este cliente replica las **${calls.length} llamadas capturadas** (una función por llamada, con los valores observados como literales o por defecto), que corresponden a **${ops.length} operaciones** según la tabla. Para un cliente consolidado por operación usa JavaScript, TypeScript u OpenAPI.`);
  L.push('');
  L.push('| # | Función | Método | Ruta | Host | Llamadas | Parámetros |');
  L.push('|---|---------|--------|------|------|----------|------------|');
  ops.forEach((o, i) => {
    const { method, host: oh, tpl } = splitOpKey(o.key);
    const first = o.group[0];
    const markerNames = tpl.split('/').filter(seg => /^\{.*\}$/.test(seg)).map(seg => seg.slice(1, -1));
    const baseName = method.toLowerCase() + '_' + tpl.split('/').filter(Boolean)
      .filter(seg => !/^\{.*\}$/.test(seg)).join('_');
    const withMarker = markerNames.length ? baseName + '_by_' + markerNames[0] : baseName;
    // nombre REAL según el lenguaje: JS/TS consolidan en camelCase; el resto
    // replica la primera llamada del grupo con su convención.
    const callNames = fnNames(calls);
    const rawFn = callNames.get(first.id) || fnName(first);
    const fn = consolidated ? camel(safeName(withMarker || fnName(first)))
      : ['go', 'csharp'].includes(langId) ? pascal(rawFn)
      : langId === 'java' ? camel(rawFn)
      : langId === 'c' ? `api_${rawFn}`
      : rawFn;
    const pp = pathParams(first).filter(p => !ctx0.fixedTails.has(p.value));
    const qk = [...new Set(o.group.flatMap(c => Object.keys(c.query || {})))];
    const bodyJson = first.requestBody ? tryParseJson(first.requestBody) : null;
    const flatBody = bodyJson !== null && isFlatJson(bodyJson) ? bodyJson : null;
    const am = argMapper([...qk, ...pp.map(p => p.name), ...(flatBody ? Object.keys(flatBody) : [])]);
    const ca = k => camel(am.get(k));
    const params = [...qk.map(ca), ...pp.map(p => ca(p.name)), ...(flatBody ? Object.keys(flatBody).map(ca) : [])];
    L.push(`| ${i + 1} | \`${fn}\` | ${method} | \`${tpl}\` | \`${oh ? new URL(oh).host : host0}\` | ${o.group.length} | ${params.length ? params.map(x => `\`${x}\``).join(', ') : '—'} |`);
  });
  L.push('');
  L.push('### Ejemplo');
  L.push('');
  // ejemplo con funciones REALES del proyecto (primera GET; si no hay GET,
  // la primera operación) — nunca nombres de otro lenguaje o proyecto
  const exOps = ops.filter(o => o.key.startsWith('GET'));
  const exMain = exOps[0] || ops[0];
  const exWithParam = exOps.find(o => /\{.+\}/.test(o.key));
  const exFnName = (o) => {
    if (!o) return null;
    const { method, tpl } = splitOpKey(o.key);
    const first = o.group[0];
    const markerNames = tpl.split('/').filter(seg => /^\{.*\}$/.test(seg)).map(seg => seg.slice(1, -1));
    const baseName = method.toLowerCase() + '_' + tpl.split('/').filter(Boolean)
      .filter(seg => !/^\{.*\}$/.test(seg)).join('_');
    const withMarker = markerNames.length ? baseName + '_by_' + markerNames[0] : baseName;
    if (langId === 'python') return fnNames(calls).get(first.id) || fnName(first);
    return camel(safeName(withMarker || fnName(first)));
  };
  const exMainFn = exFnName(exMain);
  const exParamFn = exFnName(exWithParam);
  const exParamName = exWithParam ? camel(splitOpKey(exWithParam.key).tpl.split('/').find(seg => /^\{.+\}$/.test(seg)).slice(1, -1)) : '';
  // valor observado real para el ejemplo (si la función tiene parámetro de ruta)
  const exObservedVal = (o) => {
    if (!o) return null;
    const tpl = splitOpKey(o.key).tpl;
    const segs = tpl.split('/');
    const markerIdx = segs.findIndex(seg => /^\{.+\}$/.test(seg));
    if (markerIdx < 0) return null;
    const seen = new Set();
    for (const g of o.group) {
      const val = decodeURIComponent(urlPath(g).split('/')[markerIdx] || '');
      if (val && !seen.has(val)) { seen.add(val); if (seen.size === 2) return val; } // el 2.º valor: no el más repetido
    }
    return [...seen][0] ?? null;
  };
  const mainHasParam = /\{.+\}/.test(exMain.key);
  const exVal = exObservedVal(exMain) || 'valor';
  if (langId === 'typescript' || langId === 'javascript') {
    L.push('```' + (langId === 'typescript' ? 'ts' : 'js'));
    L.push(`import { ${exMainFn}${exParamFn && exParamFn !== exMainFn ? ', ' + exParamFn : ''} } from "./api_client.${langId === 'typescript' ? 'js' : 'mjs'}";`);
    L.push('');
    if (mainHasParam) {
      L.push(`// con el valor por defecto observado y con otro slug:`);
      L.push(`const porDefecto = await ${exMainFn}();`);
      L.push(`const otro = await ${exMainFn}({ ${exParamName || (exMainFn === exParamFn ? exParamName : '')}: ${JSON.stringify(exVal)} });`);
    } else {
      L.push(`const lista = await ${exMainFn}();`);
      if (exParamFn && exParamFn !== exMainFn) {
        L.push(`const detalle = await ${exParamFn}({ ${exParamName}: ${JSON.stringify(exVal)} });`);
      }
    }
    L.push('```');
  } else if (langId === 'python') {
    L.push('```python');
    L.push(`from api_client import ${exMainFn}`);
    L.push('');
    L.push(`lista = ${exMainFn}()`);
    if (exParamFn && exParamFn !== exMainFn) {
      L.push(`detalle = ${exParamFn}(${exParamName}="valor")`);
    }
    L.push('```');
  } else {
    L.push('```bash');
    L.push(`# ${exMainFn}: ${exMain.key}`);
    L.push('```');
  }
  L.push('');
  L.push('Los valores observados en la captura van como **valores por defecto** de cada función: sobrescríbelos al llamar.');
  L.push('');
  // ---- escrituras y guarda (solo TS/JS, solo si hay operaciones de escritura) ----
  if ((langId === 'typescript' || langId === 'javascript')) {
    const writeOps = ops.filter(o => /^(POST|PUT|PATCH|DELETE) /.test(o.key));
    if (writeOps.length) {
      const writeFns = writeOps.map(o => `\`${exFnName(o)}\``).join(', ');
      L.push('## Escrituras y guarda (`confirmWrites`)');
      L.push('');
      L.push(`Las operaciones de escritura (${writeFns}) **están bloqueadas por defecto**. Cualquier \`POST\`, \`PUT\`, \`PATCH\` o \`DELETE\` lanza \`ApiWriteGuardError\` **antes de construir la URL o tocar la red** (no se hace ningún \`fetch\`). Las lecturas (\`GET\`, \`HEAD\`) no se ven afectadas.`);
      L.push('');
      L.push('Hay dos formas de habilitarlas. Son **independientes** entre sí:');
      L.push('');
      L.push('| Forma | Alcance | Úsala para |');
      L.push('|-------|---------|------------|');
      L.push('| \`createApiClient({ baseUrl, confirmWrites: true })\` | **Solo esa instancia**. Las demás siguen bloqueadas | Apps y plugins (recomendada) |');
      L.push('| \`setConfirmWrites(true)\` | **Todas las funciones exportadas** del proceso. No afecta a las instancias | Scripts simples y el demo |');
      L.push('');
      L.push('```' + (langId === 'typescript' ? 'ts' : 'js'));
      const wfn = exFnName(writeOps[0]);
      L.push('import { createApiClient, setConfirmWrites, ' + wfn + ', ApiWriteGuardError } from "./api_client.' + (langId === 'typescript' ? 'js' : 'mjs') + '";');
      L.push('');
      L.push('// Recomendado: instancia aislada');
      L.push('const api = createApiClient({ baseUrl: "https://tu-staging", confirmWrites: true });');
      const wp = splitOpKey(writeOps[0].key).tpl.split('/').filter(seg => /^\{.*\}$/.test(seg)).map(seg => camel(seg.slice(1, -1)))[0];
      const wcall = wp ? `{ ${wp}: "mi-valor" }` : '{}';
      L.push(`await api.${wfn}(${wcall});`);
      L.push('');
      L.push('// Alternativa global (afecta a todas las funciones exportadas)');
      L.push('setConfirmWrites(true);');
      L.push(`await ${wfn}(${wcall});`);
      L.push('setConfirmWrites(false); // vuelve a bloquear');
      L.push('');
      L.push('// Sin confirmar:');
      L.push(`try { await ${wfn}(${wcall}); } catch (e) { if (e instanceof ApiWriteGuardError) console.error(e.operation); }`);
      L.push('```');
      L.push('');
      L.push('Notas:');
      L.push('');
      L.push('- Es un cambio incompatible respecto a versiones anteriores: si tu código ya llamaba a las escrituras, ahora lanza \`ApiWriteGuardError\` hasta que actives una de las dos formas.');
      L.push('- Habilitar una instancia **no** habilita el flag global, y activar el flag global **no** habilita instancias creadas sin \`confirmWrites\`.');
      L.push('- Registrar vistas o enviar reportes **no son operaciones inocuas**: apunta a staging o a datos de prueba.');
      L.push('');
    }
  }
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
    // ejemplo con función y parámetro REALES del proyecto (rev7: se citaba get_v1_products)
    const exNote = ops.find(o => Object.keys(o.group[0].query || {}).length) || ops[0];
    const exNoteFn = exFnName(exNote);
    const exNoteParam = Object.keys(exNote.group[0].query || {})[0];
    const exNoteVal = exNoteParam ? (exNote.group.flatMap(c => [c.query?.[exNoteParam]]).find(v => v !== undefined && v !== null) ?? 'valor') : null;
    const ejemploNota = langId === 'python'
      ? `${exNoteFn}(${exNoteParam ? `${exNoteParam}=${JSON.stringify(String(exNoteVal))}` : ''})`
      : `${exNoteFn}(${exNoteParam ? `{ ${camel(exNoteParam)}: ${JSON.stringify(String(exNoteVal))} }` : ''})`;
    L.push(`- Los valores observados (query, segmentos de ruta y cuerpo) van como **valores por defecto** de cada función: sobrescríbelos al llamar (p. ej. \`${ejemploNota}\`).`);
  } else {
    L.push('- Cada función replica la llamada observada tal cual (query y cuerpo literales).');
  }
  const noBody = calls.filter(isNoBodyStatus);
  if (noBody.length) {
    const noneWord = { python: '\`None\`', typescript: '\`null\`', javascript: '\`null\`' }[langId] || 'valor vacío';
    L.push(`- Los endpoints con estado **${[...new Set(noBody.map(c => c.status))].join(', ')}** responden sin cuerpo: la función devuelve ${noneWord} sin intentar leer la respuesta.`);
  }
  if (anyAuth) {
    L.push('- Las credenciales detectadas NO viajan incrustadas: el cliente lee referencias `RAE_*` desde variables de entorno. Configúralas en tu entorno; nunca las pegues en el código generado.');
  }
  L.push('- Si el sitio rediseña su frontend, este cliente **no se rompe por eso**: consume la misma API que la web (la ventaja sobre un scraper). Sí se rompe si la **API** cambia de forma: \`ApiValidationError\` te lo avisa en vez de devolver datos incorrectos.');
  if (langId === 'typescript' || langId === 'javascript') {
    L.push('- Este cliente es \`fetch\` puro: **no resuelve desafíos de Cloudflare ni guarda cookies**. Si el sitio los exige, eso va en tu capa de red (por ejemplo un \`fetchImpl\` propio con cookie jar, o la capa de red de tu app).');
  }
  L.push('');
  // ---- campos unknown (revisión 4, punto 2) ----
  if (langId === 'typescript' || langId === 'javascript') {
    L.push('## Campos `unknown` y verificación de contratos');
    L.push('');
    L.push('Los campos que en el tráfico capturado llegaron SIEMPRE como `null` (p. ej. `author`, `volume`) se tipan `unknown`: su tipo real no se pudo inferir. Antes de usarlos en tu código:');
    L.push('');
    L.push('1. Guarda respuestas reales en staging: `curl -s URL > fixtures/op.json`.');
    L.push(langId === 'javascript'
      ? '2. Valídalas contra el contrato: `node check_fixture.mjs fixtures/*.json`.'
      : '2. Valídalas contra el contrato: `npx tsx check_fixture.ts fixtures/*.json`.');
    L.push('3. Los `unknown` que lleguen CON valor se reportan como WARN: recaptura el tráfico para tiparlos.');
    L.push('4. En CI, usa `--strict-unknown` para convertir esos WARN en FAIL.');
    L.push('');
    L.push('El typecheck solo confirma que compila; `check_fixture` confirma que el contrato coincide con respuestas reales.');
    L.push('');
    L.push('## Entorno y base URL');
    L.push('');
    const host0 = calls.length ? (dominantHost(calls) || urlHost(calls[0])) : 'https://example.com'; // R10: host dominante en README, igual que BASE_URL
    L.push(`El cliente apunta POR DEFECTO a **producción** (\`${host0}\`, el host dominante de la captura): toda llamada a las funciones exportadas, sin configurar nada, va al sitio real.`);
    // R10: hosts externos. Las operaciones capturadas en OTROS dominios no
    // siguen BASE_URL: avisar con su propia sección.
    const extHosts = [...new Set(calls.map(c => urlHost(c)).filter(Boolean))].filter(h => h !== host0);
    if (extHosts.length) {
      L.push('');
      L.push('### Hosts externos (iframes / otros dominios)');
      L.push('');
      L.push(`Parte del tráfico capturado vive en otros dominios: **${extHosts.join('**, **')}**. Esas funciones llevan la URL absoluta de su servidor real y **NO las redirige \`RAE_BASE_URL\` ni \`setBaseUrl()\`**: apuntar el cliente a staging no cambia su destino.`);
      L.push('');
      L.push('- Para autorizarlas explícitamente: \`createApiClient({ allowHosts: [...] })\` restringe qué hosts puede tocar (incluida la URL final de cada petición).');
      L.push('- \`npm run demo:write\` las bloquea por defecto: necesitan \`RAE_EXTERNAL_WRITES=1\` además de la confirmación normal.');
      L.push('- Si un token capturado (query de una escritura) caducó, pásalo al llamar: los valores efímeros ya no van incrustados como defecto.');
    }
    L.push('');
    L.push('- Para staging/desarrollo: `RAE_BASE_URL=https://tu-staging npm run demo` — el demo la lee y redirige todas las llamadas sin tocar código.');
    L.push('- En código propio: `setBaseUrl("https://tu-staging")` antes de la primera llamada, o `createApiClient({ baseUrl: "https://tu-staging" })` para instancias independientes' + (calls.some(c => /^(POST|PUT|PATCH|DELETE)$/.test(c.method)) ? ' (ver también [Escrituras y guarda](#escrituras-y-guarda-confirmwrites))' : '') + '.');
    L.push('');
    L.push('## Pruebas y entornos');
    L.push('');
    L.push('- **Comportamiento sin red** (TS): `npm test` — suite con fetch simulado (`tsx --test`, 18 pruebas): éxito JSON, cuerpo vacío, errores HTTP, timeout en la lectura, cancelación, reintentos, campos unknown y la guarda de escrituras (flag global, instancia, independencia entre ambos, y bloqueo de PUT/PATCH/DELETE).');
    L.push('- **Smoke test de solo lectura**: `npm run demo` — nunca ejecuta escrituras; usa `RAE_BASE_URL=https://staging…` para apuntar a otro entorno sin tocar código.');
    L.push('- **Escrituras** (`npm run demo:write`): usa staging o datos de prueba, NUNCA producción. Requiere confirmación interactiva, o `RAE_CONFIRM_WRITES=1 --yes` en CI. Tras confirmar, el demo activa \`setConfirmWrites(true)\`; sin eso la guarda del cliente bloquea los POST. Recuerda que registrar vistas o enviar reportes NO son operaciones inocuas aunque parezcan de lectura.');
    L.push('- **Límites de uso**: el demo pausa 300 ms entre llamadas; respeta los límites del sitio y no lo lances en bucle contra producción.');
    L.push('');
    L.push('### Checklist antes de producción');
    L.push('');
    L.push('- [ ] `npm run typecheck` sin errores');
    L.push('- [ ] `npm test` (comportamiento del transporte) en verde');
    L.push('- [ ] `check_fixture` con fixtures REALES de staging en verde');
    L.push('- [ ] Smoke test de solo lectura en staging (`RAE_BASE_URL=… npm run demo`)');
    L.push('- [ ] Escrituras probadas solo con datos de prueba');
    const hasWritesChk = calls.some(c => /^(POST|PUT|PATCH|DELETE)$/.test(c.method));
    if (hasWritesChk) {
      L.push('- [ ] En producción, las escrituras habilitadas solo en la instancia que las necesita (\`createApiClient({ confirmWrites: true })\`), no con \`setConfirmWrites(true)\` global');
    }
    L.push('');
    // anexo: historial COMPLETO de captura (las N llamadas originales)
    L.push('## Anexo: llamadas capturadas');
    L.push('');
    L.push(`Las ${calls.length} llamadas del tráfico original que dieron lugar a las ${ops.length} operaciones. Es el historial de captura, no la API final: rutas con slug fijo (p. ej. un manga concreto) ya están consolidadas en la operación parametrizada correspondiente.`);
    L.push('');
    L.push('| # | Método | Ruta | Estado | Parámetros |');
    L.push('|---|--------|------|--------|------------|');
    calls.forEach((c, i) => {
      L.push(`| ${i + 1} | ${c.method} | ${urlPath(c)}${qsLiteral(c) ? qsLiteral(c).slice(0, 30) + '…' : ''} | ${c.status ?? '?'} | ${paramSummary(c)} |`);
    });
    L.push('');
  }
  return [{ name: 'README.md', language: 'markdown', content: L.join('\n') }];
}

/** Empaqueta proyecto + todos los archivos generados en un solo objeto exportable. */
export function genBundle(project, langIds) {
  project = safeProject(project);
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



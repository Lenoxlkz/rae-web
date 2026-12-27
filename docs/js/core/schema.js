/**
 * rae-web · schema.js
 * Inferencia y fusión de esquemas JSON desde cuerpos observados en HAR,
 * clasificación de flujos y detección de terceros/paginación.
 */
import { sanitizeValue } from './sanitize.js';

const MAX_DEPTH = 10;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function scalarSchema(value, key = '') {
  if (value === null) return { nullable: true };
  if (typeof value === 'boolean') return { type: 'boolean' };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { type: 'integer' } : { type: 'number' };
  }
  if (typeof value === 'string') {
    const schema = { type: 'string' };
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) schema.format = 'email';
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) schema.format = 'date-time';
    else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) schema.format = 'date';
    else if (/^https?:\/\//i.test(value)) schema.format = 'uri';
    else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) schema.format = 'uuid';
    // Enum solo para claves de estado/tipo con valores cortos; la fusión
    // posterior decide si el conjunto observado sigue siendo pequeño.
    if (/(^|_)(status|state|type|kind|role|visibility|format|mode)$/i.test(key) && value.length <= 40) {
      schema.enum = [value];
    }
    return schema;
  }
  return {};
}

/** Infiere un JSON Schema (subconjunto OpenAPI 3.0) de un valor observado. */
export function inferSchema(value, key = '', depth = 0) {
  const clean = sanitizeValue(value, key);
  if (depth > MAX_DEPTH) return {};
  if (Array.isArray(clean)) {
    if (!clean.length) return { type: 'array', items: {} };
    return { type: 'array', items: mergeSchemas(clean.map(v => inferSchema(v, key, depth + 1))) };
  }
  if (isPlainObject(clean)) {
    const properties = {};
    for (const [k, v] of Object.entries(clean)) properties[k] = inferSchema(v, k, depth + 1);
    const schema = { type: 'object', properties, additionalProperties: true };
    const required = Object.keys(properties);
    if (required.length) schema.required = required;
    return schema;
  }
  return scalarSchema(clean, key);
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function mergeEnum(a, b) {
  if (!a?.enum || !b?.enum) return undefined;
  const values = [...new Set([...a.enum, ...b.enum])].sort();
  return values.length <= 12 ? values : undefined;
}

/** Fusiona esquemas observados: opcionales, nullable, uniones y enums. */
export function mergeSchemas(schemas) {
  const list = (schemas || []).filter(s => s && typeof s === 'object');
  if (!list.length) return {};
  if (list.length === 1) return clone(list[0]);

  const nullable = list.some(s => s.nullable || s.type === 'null');
  const concrete = list.filter(s => !(s.nullable && !s.type) && s.type !== 'null');
  if (!concrete.length) return { nullable: true };

  const types = [...new Set(concrete.map(s => s.type).filter(Boolean))];
  // integer + number se amplía a number.
  const normalizedTypes = types.includes('number') && types.includes('integer')
    ? types.filter(t => t !== 'integer') : types;

  if (normalizedTypes.length > 1 || concrete.some(s => !s.type && !s.oneOf && !s.anyOf)) {
    const variants = [];
    for (const t of normalizedTypes) {
      variants.push(mergeSchemas(concrete.filter(s => s.type === t || (t === 'number' && s.type === 'integer'))));
    }
    for (const s of concrete.filter(s => s.oneOf || s.anyOf)) variants.push(clone(s));
    const unique = [...new Map(variants.map(v => [JSON.stringify(v), v])).values()];
    const out = unique.length === 1 ? unique[0] : { oneOf: unique };
    if (nullable) out.nullable = true;
    return out;
  }

  const type = normalizedTypes[0];
  if (type === 'object') {
    const keys = new Set(concrete.flatMap(s => Object.keys(s.properties || {})));
    const properties = {};
    const required = [];
    for (const key of keys) {
      const present = concrete.filter(s => s.properties && key in s.properties);
      properties[key] = mergeSchemas(present.map(s => s.properties[key]));
      if (present.length === concrete.length &&
          concrete.every(s => (s.required || []).includes(key))) required.push(key);
    }
    const out = { type: 'object', properties, additionalProperties: true };
    if (required.length) out.required = required.sort();
    if (nullable) out.nullable = true;
    return out;
  }
  if (type === 'array') {
    const itemSchemas = concrete.map(s => s.items || {}).filter(s => Object.keys(s).length);
    const out = { type: 'array', items: itemSchemas.length ? mergeSchemas(itemSchemas) : {} };
    if (nullable) out.nullable = true;
    return out;
  }

  const out = { type };
  const formats = [...new Set(concrete.map(s => s.format).filter(Boolean))];
  if (formats.length === 1) out.format = formats[0];
  const enumValues = concrete.reduce((acc, s) => acc === null ? null : mergeEnum({ enum: acc }, s),
    concrete[0]?.enum || null);
  if (enumValues) out.enum = enumValues;
  if (nullable) out.nullable = true;
  return out;
}

export function schemaFromSamples(samples) {
  const values = (samples || []).filter(v => v !== undefined);
  if (!values.length) return {};
  return mergeSchemas(values.map(v => inferSchema(v)));
}

export function parseJsonBody(text) {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

export function inferParameterSchema(values) {
  const list = (values || []).map(v => String(v ?? ''));
  if (!list.length) return { type: 'string' };
  if (list.every(v => /^-?\d+$/.test(v))) return { type: 'integer' };
  if (list.every(v => /^-?\d+(?:\.\d+)?$/.test(v))) return { type: 'number' };
  if (list.every(v => /^(true|false)$/i.test(v))) return { type: 'boolean' };
  const schema = { type: 'string' };
  const unique = [...new Set(list)];
  if (unique.length > 1 && unique.length <= 12 && unique.every(v => v.length <= 40) &&
      list.length >= unique.length * 2) schema.enum = unique;
  return schema;
}

const FLOW_RULES = [
  ['predictivo', /(suggest|autocomplete|typeahead|predict|instant|live[-_]?search)/i],
  ['busqueda', /(search|buscar|busqueda|query)/i],
  ['ranking', /(ranking|rank|top|leaderboard|most[-_]?viewed|mas[-_]?vistos)/i],
  ['tendencia', /(trending|trend|tendencia|hot|popular[-_]?now)/i],
  ['populares', /(popular|populares|featured|destacad)/i],
  ['recientes', /(latest|recent|new[-_]?chapters|last[-_]?chapters|recientes|ultimos|novedades)/i],
  ['paginas', /(pages|paginas|images|reader|capitulo\/[^/]+$|chapter\/[^/]+$)/i],
  ['capitulos', /(chapters|capitulos|episodes|episodios)/i],
  ['detalle', /(detail|detalle|series\/[^/]+$|manga\/[^/]+$|title\/[^/]+$)/i],
];

/** Etiqueta semántica de flujo para una llamada/operación. */
export function classifyFlow(call) {
  const haystack = `${call?.endpointName || ''} ${call?.url || ''} ${Object.keys(call?.query || {}).join(' ')}`;
  for (const [flow, re] of FLOW_RULES) if (re.test(haystack)) return flow;
  if (Object.keys(call?.query || {}).some(k => /^(q|query|search|keyword|term)$/i.test(k))) return 'busqueda';
  return 'general';
}

const THIRD_PARTY_RE = /(google-analytics|googletagmanager|doubleclick|facebook|connect\.facebook|disqus|commento|hotjar|mixpanel|segment|amplitude|sentry|cloudflareinsights|recaptcha|hcaptcha|turnstile|fonts\.googleapis|fonts\.gstatic)/i;
const STATIC_RE = /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|map)(?:\?|$)/i;

export function isThirdPartyCall(call, primaryHost = '') {
  let host = '';
  try { host = new URL(call?.url || '').host; } catch { /* sin host */ }
  if (THIRD_PARTY_RE.test(host) || THIRD_PARTY_RE.test(call?.url || '')) return true;
  if (STATIC_RE.test(call?.url || '')) return true;
  return Boolean(primaryHost && host && host !== primaryHost &&
    /(analytics|ads|comments|static|cdn|fonts|tracking)/i.test(host));
}

export function paginationInfo(calls) {
  const queryKeys = new Set((calls || []).flatMap(c => Object.keys(c.query || {})));
  const pageKeys = [...queryKeys].filter(k => /^(page|p|offset|cursor|after|before|limit|per_page|page_size|size)$/i.test(k));
  const bodyKeys = new Set();
  for (const call of calls || []) {
    const body = parseJsonBody(call.responseBody);
    if (isPlainObject(body)) {
      for (const key of Object.keys(body)) {
        if (/^(page|total|total_pages|pages|next|previous|prev|cursor|has_next|has_more|count|limit|offset)$/i.test(key)) {
          bodyKeys.add(key);
        }
      }
      if (isPlainObject(body.pagination)) Object.keys(body.pagination).forEach(k => bodyKeys.add(`pagination.${k}`));
      if (isPlainObject(body.meta)) Object.keys(body.meta).forEach(k => {
        if (/page|total|cursor|next|prev|count|limit|offset/i.test(k)) bodyKeys.add(`meta.${k}`);
      });
    }
  }
  if (!pageKeys.length && !bodyKeys.size) return null;
  return {
    style: pageKeys.some(k => /cursor|after|before/i.test(k)) ? 'cursor'
      : pageKeys.some(k => /offset/i.test(k)) ? 'offset' : 'page',
    queryParameters: pageKeys.sort(),
    responseFields: [...bodyKeys].sort(),
  };
}

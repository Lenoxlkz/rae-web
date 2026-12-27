/**
 * rae-web · sanitize.js
 * Saneado obligatorio de tráfico capturado.
 *
 * Regla central: los valores sensibles observados en cURL/HAR nunca se
 * conservan en el modelo, en Guardados, en fixtures ni en código/OpenAPI
 * generado. Solo sobreviven los NOMBRES necesarios para declarar la
 * autenticación y referencias de entorno sin valor.
 */

const SENSITIVE_KEY = /(^|[-_])(authorization|proxy-authorization|cookie|set-cookie|password|passwd|pwd|passphrase|secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|apikey|client[-_]?secret|private[-_]?key|session|sessionid|sid|csrf|xsrf|otp|code|verification|sso|credential|auth|bearer|jwt|signature|sig)([-_]|$)/i;
const EMAIL_KEY = /(^|[-_])(e-?mail|correo|username|user[-_]?name|login)([-_]|$)/i;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const LONG_SECRET_RE = /\b(?:sk|pk|rk|ghp|github_pat|xox[baprs]|AIza)[-_A-Za-z0-9]{12,}\b/g;

export function isSensitiveKey(key) {
  const k = String(key || '');
  return SENSITIVE_KEY.test(k) || EMAIL_KEY.test(k);
}

export function envNameFor(key, fallback = 'RAE_SECRET') {
  const clean = String(key || fallback)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return clean ? `RAE_${clean}` : fallback;
}

export function envPlaceholder(key) {
  return `__RAE_ENV_${envNameFor(key).slice(4)}__`;
}

/** Redacta patrones sensibles dentro de texto libre sin tocar estructura. */
export function sanitizeText(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(EMAIL_RE, '__RAE_ENV_EMAIL__')
    .replace(JWT_RE, '__RAE_ENV_TOKEN__')
    .replace(BEARER_RE, (_m, scheme) => `${scheme} __RAE_ENV_AUTHORIZATION__`)
    .replace(LONG_SECRET_RE, '__RAE_ENV_API_KEY__');
}

function placeholderFor(key, value) {
  if (typeof value === 'number') return 0;
  if (typeof value === 'boolean') return false;
  if (Array.isArray(value)) return [];
  if (value && typeof value === 'object') return {};
  return envPlaceholder(key);
}

/** Copia profunda saneada de un valor JSON/formulario. */
export function sanitizeValue(value, key = '') {
  if (isSensitiveKey(key)) return placeholderFor(key, value);
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map(v => sanitizeValue(v, key));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeValue(v, k);
    return out;
  }
  return value;
}

function sanitizeBody(body, bodyType) {
  if (body === null || body === undefined) return body ?? null;
  const text = String(body);
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return JSON.stringify(sanitizeValue(JSON.parse(trimmed))); } catch { /* sigue como texto */ }
  }
  if (bodyType === 'form' || /^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)*$/.test(trimmed)) {
    try {
      const params = new URLSearchParams(text);
      let changed = false;
      for (const key of [...params.keys()]) {
        if (isSensitiveKey(key)) { params.set(key, envPlaceholder(key)); changed = true; }
        else {
          const clean = sanitizeText(params.get(key));
          if (clean !== params.get(key)) { params.set(key, clean); changed = true; }
        }
      }
      if (changed) return params.toString();
    } catch { /* sigue como texto */ }
  }
  // Texto/HTML: redacta asignaciones sensibles y patrones conocidos.
  return sanitizeText(text).replace(
    /((?:password|passwd|pwd|secret|token|api[-_]?key|authorization|cookie|session|csrf|xsrf|sso|code)\s*["']?\s*[:=]\s*["']?)[^"',&\s<]+/gi,
    (_m, prefix) => `${prefix}__RAE_ENV_SECRET__`,
  );
}

export function sanitizeUrl(url) {
  const raw = sanitizeText(String(url || ''));
  try {
    const u = new URL(raw);
    if (u.username) u.username = '__RAE_ENV_USERNAME__';
    if (u.password) u.password = '__RAE_ENV_PASSWORD__';
    for (const key of [...u.searchParams.keys()]) {
      if (isSensitiveKey(key)) u.searchParams.set(key, envPlaceholder(key));
      else u.searchParams.set(key, sanitizeText(u.searchParams.get(key)));
    }
    return u.toString();
  } catch {
    return raw.replace(/([?&](?:password|passwd|pwd|secret|token|api[-_]?key|session|csrf|xsrf|sso|code)=)[^&#\s]+/gi,
      (_m, prefix) => `${prefix}__RAE_ENV_SECRET__`);
  }
}

function sanitizeRecord(record, { cookieValues = false } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(record || {})) {
    if (cookieValues || isSensitiveKey(key)) {
      // Authorization conserva solo el esquema; el resto, referencia env.
      if (/^authorization$/i.test(key) && /^(Bearer|Basic)\b/i.test(String(value))) {
        out[key] = `${String(value).match(/^(Bearer|Basic)/i)[1]} ${envPlaceholder(key)}`;
      } else if (/^cookie$/i.test(key)) {
        out[key] = String(value).split(';').map(part => {
          const name = part.split('=')[0]?.trim();
          return name ? `${name}=${envPlaceholder(name)}` : '';
        }).filter(Boolean).join('; ');
      } else if (/^set-cookie$/i.test(key)) {
        const name = String(value).split('=')[0]?.trim();
        out[key] = name ? `${name}=${envPlaceholder(name)}` : envPlaceholder(key);
      } else {
        out[key] = envPlaceholder(key);
      }
    } else {
      out[key] = sanitizeText(String(value ?? ''));
    }
  }
  return out;
}

/** Devuelve datos de llamada saneados, sin mutar la entrada. */
export function sanitizeCallData(data = {}) {
  const out = { ...data };
  out.url = sanitizeUrl(data.url || '');
  out.headers = sanitizeRecord(data.headers || {});
  out.responseHeaders = sanitizeRecord(data.responseHeaders || {});
  out.query = {};
  for (const [key, value] of Object.entries(data.query || {})) {
    out.query[key] = isSensitiveKey(key) ? envPlaceholder(key) : sanitizeText(String(value ?? ''));
  }
  // La URL saneada manda: reconstruir query desde ella si parsea.
  try {
    const u = new URL(out.url);
    const q = {};
    u.searchParams.forEach((v, k) => { q[k] = v; });
    out.query = { ...out.query, ...q };
  } catch { /* conserva query saneada */ }
  out.cookies = sanitizeRecord(data.cookies || {}, { cookieValues: true });
  out.requestBody = sanitizeBody(data.requestBody ?? null, data.requestBodyType);
  out.responseBody = sanitizeBody(data.responseBody ?? null, data.responseBodyType);
  out.endpointName = sanitizeText(String(data.endpointName || ''));
  out.notes = sanitizeText(String(data.notes || ''));
  return out;
}

export function sanitizeProjectData(data = {}) {
  return {
    ...data,
    name: sanitizeText(String(data.name || 'Sin nombre')),
    baseUrl: sanitizeUrl(data.baseUrl || ''),
    notes: sanitizeText(String(data.notes || '')),
    calls: (data.calls || []).map(c => sanitizeCallData(c?.toJSON ? c.toJSON() : c)),
  };
}

/**
 * Comprueba que ningún valor secreto conocido aparezca en salidas.
 * Pensado para pruebas: recibe valores desechables y textos generados.
 */
export function assertNoSecrets(texts, secretValues) {
  const joined = (Array.isArray(texts) ? texts : [texts]).join('\n');
  for (const secret of secretValues || []) {
    if (secret && joined.includes(secret)) {
      throw new Error('Se detectó un valor sensible en la salida generada');
    }
  }
  return true;
}

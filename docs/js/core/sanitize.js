/**
 * rae-web · sanitize.js
 * Saneado obligatorio de tráfico capturado.
 *
 * Regla central: los valores sensibles observados en cURL/HAR nunca se
 * conservan en el modelo, en Guardados, en fixtures ni en código/OpenAPI
 * generado. Solo sobreviven los NOMBRES necesarios para declarar la
 * autenticación y referencias de entorno sin valor.
 */

// Segmentos que marcan una clave como sensible. La clave se trocea antes
// (camelCase, guiones, guiones bajos, dígitos) para que variantes reales
// como authToken, userPassword, X-CSRFToken o csrf_token se detecten igual
// que authorization o api_key. Antes solo calzaban formas con separador y
// las camelCase se filtraban a clientes, guardados y bundles.
const SENSITIVE_SEGMENTS = new Set([
  'authorization', 'cookie', 'password', 'passwd', 'pwd', 'passphrase',
  'secret', 'token', 'apikey', 'session', 'sessionid', 'sid', 'csrf',
  'xsrf', 'otp', 'code', 'verification', 'sso', 'credential', 'credentials',
  'auth', 'bearer', 'jwt', 'signature', 'sig', 'key', 'private',
  'contrasena', 'contraseña', 'clave',
  'email', 'mail', 'correo', 'username', 'login',
]);
// Palabras fuertes: sensibles aunque vengan pegadas en minúscula
// (authtoken, userpassword, secretkey). No se incluyen auth/code/sid/otp
// como subcadena: darían falsos positivos en author/countryCode/etc.
const SENSITIVE_SUBSTRINGS = [
  'password', 'passwd', 'passphrase', 'secret', 'token', 'cookie',
  'session', 'csrf', 'xsrf', 'authorization', 'credential', 'apikey',
  'privatekey', 'contrasena', 'contraseña', 'username',
];
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const LONG_SECRET_RE = /\b(?:sk|pk|rk|ghp|github_pat|xox[baprs]|AIza)[-_A-Za-z0-9]{12,}\b/g;

function keySegments(key) {
  return String(key || '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')   // CSRFToken -> CSRF_Token
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')       // authToken -> auth_Token
    .replace(/([a-zA-Z])(\d)/g, '$1_$2')          // token2 -> token_2
    .replace(/(\d)([a-zA-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9ñ]+/)
    .filter(Boolean);
}

export function isSensitiveKey(key) {
  const segments = keySegments(key);
  if (segments.some(s => SENSITIVE_SEGMENTS.has(s))) return true;
  // api_key / access_token / user_name: pares que forman la palabra compuesta
  const compact = segments.join('');
  if (compact === 'apikey' || compact === 'username') return true;
  return SENSITIVE_SUBSTRINGS.some(w => compact.includes(w));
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

/**
 * Redacta patrones sensibles dentro de texto libre sin tocar estructura.
 * Cubre lo que la redacción por clave no ve: asignaciones en cadenas
 * (GraphQL, notas, mensajes), parámetros sensibles dentro de URLs pegadas
 * en otro campo (Referer, Location, next), cuerpos XML y campos multipart.
 */
export function sanitizeText(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(EMAIL_RE, '__RAE_ENV_EMAIL__')
    .replace(JWT_RE, '__RAE_ENV_TOKEN__')
    .replace(BEARER_RE, (_m, scheme) => `${scheme} __RAE_ENV_AUTHORIZATION__`)
    .replace(LONG_SECRET_RE, '__RAE_ENV_API_KEY__')
    // ?token=… &code=… #access_token=… dentro de cualquier URL en el texto
    .replace(/([?&#])([\w.-]+)=([^&#\s"'<]+)/g, (m, sep, name) =>
      isSensitiveKey(name) ? `${sep}${name}=${envPlaceholder(name)}` : m)
    // asignaciones clave=valor / clave: "valor" con nombre sensible
    .replace(/([\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|authorization|cookie|session|csrf|xsrf|credential|contrasena|contraseña|clave)[\w-]*\s*["']?\s*[:=]\s*["']?)[^"',&\s<}]+/gi,
      (_m, prefix) => `${prefix}__RAE_ENV_SECRET__`)
    // XML: <password>…</password> y variantes con prefijo de namespace
    .replace(/<([\w:.-]+)>([^<]+)<\/\1>/g, (m, tag) =>
      isSensitiveKey(tag.split(':').pop()) ? `<${tag}>__RAE_ENV_SECRET__</${tag}>` : m)
    // multipart/form-data: el valor va tras la línea en blanco del campo
    .replace(/(Content-Disposition:[^\r\n]*\bname="?([^"\r\n;]+)"?[^\r\n]*(?:\r\n|\n)(?:[^\r\n]*(?:\r\n|\n))*?\r?\n)([^\r\n]*)/gi,
      (m, prefix, name) => isSensitiveKey(name) ? `${prefix}__RAE_ENV_SECRET__` : m);
}

function placeholderFor(key, value) {
  if (typeof value === 'number') return 0;
  if (typeof value === 'boolean') return false;
  if (Array.isArray(value)) return [];
  if (value && typeof value === 'object') return {};
  return envPlaceholder(key);
}

// Identidad de cuenta: `name` a secas es público en una serie o un capítulo,
// pero junto a un email (o bajo user/profile/account) es el nombre de la
// cuenta capturada y no debe salir en project.json, bundle ni HAR saneado.
const IDENTITY_KEYS = new Set([
  'name', 'displayname', 'fullname', 'avatar', 'avatarurl', 'photo',
  'photourl', 'picture', 'pictureurl', 'username', 'nickname',
]);
const ACCOUNT_PARENT_KEYS = new Set([
  'user', 'users', 'profile', 'account', 'me', 'authuser', 'currentuser',
]);
const compactKey = (k) => keySegments(k).join('');

/** Copia profunda saneada de un valor JSON/formulario. */
export function sanitizeValue(value, key = '', parentKey = '') {
  if (isSensitiveKey(key)) return placeholderFor(key, value);
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map(v => sanitizeValue(v, key, parentKey));
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    const isAccountObject = ACCOUNT_PARENT_KEYS.has(compactKey(key)) ||
      keys.some(k => ['email', 'mail', 'correo'].includes(compactKey(k)));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = (isAccountObject && IDENTITY_KEYS.has(compactKey(k)))
        ? placeholderFor(k, v)
        : sanitizeValue(v, k, key);
    }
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
    // Fragmento: el flujo OAuth implícito devuelve #access_token=… ahí.
    if (u.hash.includes('=')) {
      u.hash = u.hash.replace(/([#&?])([\w.-]+)=([^&#\s]+)/g, (m, sep, name) =>
        isSensitiveKey(name) ? `${sep}${name}=${envPlaceholder(name)}` : m);
    }
    return u.toString();
  } catch {
    return raw.replace(/([?&#])([\w.-]+)=([^&#\s]+)/g, (m, sep, name) =>
      isSensitiveKey(name) ? `${sep}${name}=__RAE_ENV_SECRET__` : m);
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

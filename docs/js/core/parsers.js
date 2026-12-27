/**
 * rae-web · parsers.js
 * Importadores: cURL (comando copiado de DevTools), HAR 1.2 completo,
 * array de llamadas planas y JSON plano de una sola llamada.
 */
import { HttpCall, ParseResult, looksLikeJson, bodyTypeFromMime } from './model.js';
import { sanitizeText } from './sanitize.js';

/** Divide una línea de comandos respetando comillas simples, dobles y escapes. */
export function splitShellLine(line) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === q) { q = null; has = true; continue; }
      if (ch === '\\' && q === '"' && i + 1 < line.length) {
        const n = line[i + 1];
        if (n === '"' || n === '\\') { cur += n; i++; continue; }
        cur += ch; continue;
      }
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch; has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = ''; has = false;
    } else {
      cur += ch; has = true;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

/** Une argv de vuelta a un token (para mensajes de error legibles). */
function argName(a) { return a; }

/**
 * Parsea un comando cURL completo (formato "Copy as cURL" de Chrome/Firefox).
 * Soporta: -H/--header, -d/--data/--data-raw/--data-binary (múltiples),
 * -X/--request, --compressed, -b/--cookie, -u/--user, -G/--get,
 * $'...' con escapes bash, variables ${VAR} (se conservan).
 */
export function parseCurl(text) {
  const res = new ParseResult();
  const input = String(text || '').trim();
  if (!input) { res.errors.push('Entrada vacía.'); return res; }

  // U-3: varios comandos curl pegados de golpe (&&, ;, o en líneas).
  // Cada bloque se parsea por separado y se concatenan llamadas+avisos.
  const blocks = input
    .replace(/\\\s*\n\s*/g, ' ')                    // saltos de línea con \
    .split(/\s*(?:&&|\|\||;)\s*|\n\s*(?=curl\s)/i)  // separadores o "curl" en nueva línea
    .map(b => b.trim())
    .filter(Boolean);
  const curlBlocks = blocks.filter(b => /^curl\s/i.test(b));
  if (curlBlocks.length > 1) {
    for (const b of curlBlocks) {
      const sub = parseCurl(b);
      res.calls.push(...sub.calls);
      res.errors.push(...sub.errors);
      res.warnings.push(`[comando ${curlBlocks.indexOf(b) + 1}/${curlBlocks.length}]` , ...sub.warnings);
    }
    return res;
  }

  // Quitar "curl " inicial y saltos de línea con \
  let line = input.replace(/^curl\s+/i, '').replace(/\\\s*\n\s*/g, ' ');
  const argv = splitShellLine(line);
  if (!argv.length) { res.errors.push('No se pudo interpretar el comando.'); return res; }

  const call = new HttpCall({ source: 'curl' });
  const headers = {};
  const cookies = {};
  let method = null;
  let url = null;
  let dataParts = [];
  let asGet = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) { throw new Error(`Falta valor para ${a}`); }
      return argv[++i];
    };
    if (a === '-H' || a === '--header') {
      const h = next();
      const idx = h.indexOf(':');
      if (idx > 0) {
        headers[h.slice(0, idx).trim()] = h.slice(idx + 1).trim();
      }
    } else if (a === '-d' || a === '--data' || a === '--data-raw' || a === '--data-binary' || a === '--data-ascii' || a === '--data-urlencode' || a === '--form' || a === '--form-string' || a === '-F') {
      dataParts.push(next());
    } else if (a === '--oauth2-bearer') {
      headers['Authorization'] = `Bearer ${next()}`;
    } else if (a === '-X' || a === '--request') {
      method = next().toUpperCase();
    } else if (a === '-b' || a === '--cookie') {
      const c = next();
      for (const part of c.split(';')) {
        const idx = part.indexOf('=');
        if (idx > 0) cookies[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
    } else if (a === '-u' || a === '--user') {
      const cred = next();
      headers['Authorization'] = 'Basic ' + (typeof btoa === 'function'
        ? btoa(cred) : Buffer.from(cred).toString('base64'));
    } else if (a === '-G' || a === '--get') {
      asGet = true;
    } else if (a === '--compressed' || a === '-s' || a === '--silent' || a === '-k' || a === '--insecure' || a === '-L' || a === '--location' || a === '-i' || a === '--include' || a === '-v' || a === '--verbose' || a === '#') {
      // flags sin efecto en el modelo: ignorar
    } else if (a === '-A' || a === '--user-agent') {
      headers['User-Agent'] = next();
    } else if (a === '-e' || a === '--referer') {
      headers['Referer'] = next();
    } else if (a === '--url') {
      url = next();
    } else if (a.startsWith('-')) {
      res.warnings.push(`Opción cURL no soportada ignorada: ${sanitizeText(a)}`);
    } else if (url === null) {
      url = a;
    } else {
      res.warnings.push(`Argumento extra ignorado: ${sanitizeText(a)}`);
    }
  }

  if (!url) { res.errors.push('El comando cURL no incluye ninguna URL.'); return res; }
  if (!/^https?:\/\//i.test(url)) {
    if (url.includes('://')) { res.warnings.push(`Esquema inusual: ${sanitizeText(url)}`); }
    // U-4: anteponer https:// solo a lo que PARECE un host (dominio con
    // punto, puerto opcional). "hola esto no es un curl" no es una URL.
    else if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?([\/?#].*)?$/i.test(url)) url = 'https://' + url;
    else { res.errors.push(`"${url.slice(0, 60)}" no parece una URL.`); return res; }
  }

  // query params
  try {
    const u = new URL(url);
    const q = {};
    u.searchParams.forEach((v, k) => { q[k] = v; });
    call.query = q;
  } catch {
    res.warnings.push('No se pudo parsear la query de la URL.');
  }

  if (asGet && dataParts.length) {
    // -G convierte data en query
    try {
      const u = new URL(url);
      for (const d of dataParts) {
        for (const pair of d.split('&')) {
          const idx = pair.indexOf('=');
          if (idx > 0) u.searchParams.append(pair.slice(0, idx), pair.slice(idx + 1));
        }
      }
      url = u.toString();
      dataParts = [];
    } catch {}
  }

  if (dataParts.length) {
    const body = dataParts.join('&');
    call.requestBody = body;
    call.requestBodyType = looksLikeJson(body) ? 'json'
      : (body.includes('=') && !body.trim().startsWith('{') ? 'form' : 'raw');
    if (!method) method = 'POST';
  }

  call.url = url;
  call.method = String(method || 'GET').toUpperCase().match(/^[A-Z]+/)?.[0] || 'GET';
  call.headers = headers;
  call.cookies = cookies;
  if (Object.keys(cookies).length && !headers['Cookie']) {
    headers['Cookie'] = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  res.calls.push(new HttpCall(call.toJSON()));
  return res;
}

/** Extrae texto plano del campo content de una entrada HAR. */
function harText(content) {
  if (!content) return null;
  if (content.text === undefined || content.text === null) return null;
  if (content.encoding === 'base64' && typeof content.text === 'string') {
    try {
      return typeof atob === 'function'
        ? atob(content.text)
        : Buffer.from(content.text, 'base64').toString('utf-8');
    } catch { return content.text; }
  }
  return String(content.text);
}

/**
 * Parsea un HAR 1.2 completo (exportado por Chrome/Firefox/DevTools).
 * Devuelve todas las entradas con cuerpo textual; las de imagen/fuente se omiten.
 */
export function parseHar(textOrObj) {
  const res = new ParseResult();
  let har;
  try {
    har = typeof textOrObj === 'string' ? JSON.parse(textOrObj) : textOrObj;
  } catch (e) {
    res.errors.push(`JSON de HAR inválido: ${e.message}`);
    return res;
  }
  const entries = har?.log?.entries;
  if (!Array.isArray(entries)) {
    res.errors.push('El archivo no tiene log.entries: ¿es un HAR real?');
    return res;
  }

  for (const e of entries) {
    try {
      const req = e.request || {};
      const resp = e.response || {};
      const mime = resp?.content?.mimeType || '';
      if (/image\/|font\/|video\/|audio\//i.test(mime)) continue; // omitir binarios irrelevantes
      const url = req.url || '';
      if (!/^https?:/i.test(url)) continue;
      const call = new HttpCall({});
      call.url = url;
      call.method = String(req.method || 'GET').toUpperCase().match(/^[A-Z]+/)?.[0] || 'GET';
      call.status = resp.status ?? null;
      call.mimeType = mime || null;
      call.headers = {};
      for (const h of (req.headers || [])) call.headers[h.name] = h.value;
      call.responseHeaders = {};
      for (const h of (resp.headers || [])) call.responseHeaders[h.name] = h.value;
      call.cookies = {};
      for (const c of (req.cookies || [])) call.cookies[c.name] = c.value;
      call.query = {};
      for (const q of (req.queryString || [])) call.query[q.name] = q.value;
      let pd = req.postData?.text ?? harText({ text: req.postData?.text });
      // Algunos exportadores HAR omiten postData.text y solo traen params
      // (formularios): sin reconstruirlo se perdían los campos del login.
      if (!pd && Array.isArray(req.postData?.params) && req.postData.params.length) {
        const params = new URLSearchParams();
        for (const p of req.postData.params) {
          if (p && p.name !== undefined) params.append(String(p.name), String(p.value ?? ''));
        }
        pd = params.toString();
      }
      if (pd) {
        call.requestBody = pd;
        call.requestBodyType = looksLikeJson(pd) ? 'json'
          : (req.postData?.mimeType?.includes('form') || Array.isArray(req.postData?.params) ? 'form' : 'raw');
      }
      const rt = harText(resp.content);
      if (rt) {
        call.responseBody = rt;
        call.responseBodyType = bodyTypeFromMime(mime);
      }
      call.startedAt = e.startedDateTime || call.startedAt;
      call.durationMs = e.time ?? null;
      // Preseleccionar llamadas útiles
      call.selected = call.isUseful && !/\.js$|\.css$|\.html?$/i.test(call.path);
      res.calls.push(new HttpCall(call.toJSON()));
    } catch (err) {
      res.warnings.push(`Entrada HAR omitida: ${err.message}`);
    }
  }
  if (!res.calls.length) res.errors.push('El HAR no contiene llamadas HTTP utilizables.');
  return res;
}

/** Importa un array plano de llamadas (formato interno). */
export function parseCallsArray(obj) {
  const res = new ParseResult();
  const arr = Array.isArray(obj) ? obj : obj?.calls;
  if (!Array.isArray(arr)) {
    res.errors.push('Se esperaba un array de llamadas o {calls:[...]}.');
    return res;
  }
  for (const c of arr) {
    try {
      const call = new HttpCall(c);
      if (!call.url) { res.warnings.push('Llamada sin URL omitida.'); continue; }
      res.calls.push(call);
    } catch (e) {
      res.warnings.push(`Llamada omitida: ${e.message}`);
    }
  }
  if (!res.calls.length) res.errors.push('Sin llamadas válidas.');
  return res;
}

/** Importador universal: detecta cURL, HAR o array de llamadas. */
export function parseAuto(text) {
  const t = String(text || '').trim();
  if (!t) { const r = new ParseResult(); r.errors.push('Entrada vacía.'); return r; }
  // U-4: texto que NO empieza por curl ni es JSON → error claro, sin
  // "adivinar" una URL falsa (antes "hola esto no es un curl" importaba
  // https://hola como llamada de mentira).
  if (/^\s*curl\s/i.test(t)) return parseCurl(t);
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const obj = JSON.parse(t);
      if (obj?.log?.entries) return parseHar(obj);
      return parseCallsArray(obj);
    } catch {
      // JSON roto que empieza con curl dentro de comillas… reintentar como curl
      const r = new ParseResult();
      r.errors.push('El texto parece JSON pero no se pudo parsear.');
      return r;
    }
  }
  const r = new ParseResult();
  r.errors.push('Formato no reconocido: pega un comando cURL (empieza por "curl ") o un HAR JSON (empieza por "{").');
  return r;
}

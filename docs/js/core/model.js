/**
 * rae-web · model.js
 * Modelo de datos compartido: HttpCall, Project, Capture.
 * Todo el pipeline trabaja sobre esta estructura única.
 */
import { sanitizeCallData, sanitizeProjectData } from './sanitize.js';

/** Convierte un valor a string segura para plantillas. */
export function s(v) {
  if (v === null || v === undefined) return '';
  return String(v);
}

/** Nombre de variable/función seguro a partir de un texto libre. */
export function safeName(text, fallback = 'item') {
  const t = s(text).replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!t) return fallback;
  return /^[0-9]/.test(t) ? `x${t}` : t;
}

/**
 * Una llamada HTTP curada por el usuario.
 * Campos base según HAR 1.2; `selected` y `endpointName` son de curación manual.
 */
export class HttpCall {
  constructor(rawData = {}) {
    const data = sanitizeCallData(rawData);
    this.id = data.id || `c${Math.random().toString(36).slice(2, 9)}`;
    // S-4: el method se fuerza a mayúsculas y se SANEA a [A-Z]: un HAR
    // malicioso con '<img onerror=…' o entidades numéricas en el method no
    // puede llegar al render (defensa en profundidad sobre el escape HTML).
    this.method = String(data.method || 'GET').toUpperCase().match(/^[A-Z]+/)?.[0] || 'GET';
    this.url = data.url || '';
    this.status = data.status ?? null;
    this.headers = data.headers || {};            // {nombre: valor}
    this.query = data.query || {};                // {nombre: valor}
    this.cookies = data.cookies || {};
    this.requestBody = data.requestBody ?? null;  // string | null
    this.requestBodyType = data.requestBodyType || null; // 'json' | 'form' | 'raw' | null
    this.responseBody = data.responseBody ?? null;
    this.responseBodyType = data.responseBodyType || null;
    this.responseHeaders = data.responseHeaders || {};
    this.mimeType = data.mimeType || null;
    this.startedAt = data.startedAt || new Date().toISOString();
    this.durationMs = data.durationMs ?? null;
    this.selected = data.selected !== false;      // por defecto seleccionada
    this.endpointName = data.endpointName || '';  // nombre curado por el usuario
    this.notes = data.notes || '';
    this.flow = data.flow || '';
  }

  /** URL sin query string. */
  get path() {
    const i = this.url.indexOf('?');
    return i >= 0 ? this.url.slice(0, i) : this.url;
  }

  /** true si es una llamada con datos interesantes (JSON/texto y estado 2xx/4xx). */
  get isUseful() {
    // Algunos exportadores HAR (móvil) omiten TODOS los cuerpos de respuesta
    // (content solo trae size+mimeType): exigir cuerpo dejaba 0 llamadas
    // preseleccionadas y bloqueaba la generación. Una respuesta JSON con
    // estado <500 es útil aunque el cuerpo no venga; el texto plano sin
    // cuerpo (analytics/beacons) no se preselecciona.
    if (this.status !== null && this.status >= 200 && this.status < 500 &&
        this.mimeType && /json/i.test(this.mimeType)) {
      return true;
    }
    if (this.status !== null && this.status >= 200 && this.status < 500 &&
        this.responseBody && this.mimeType && /text|javascript|xml/i.test(this.mimeType)) {
      return true;
    }
    return Boolean(this.responseBody);
  }

  /** Nombre por defecto del endpoint: verbo + últimas rutas de la URL. */
  get defaultEndpointName() {
    try {
      const u = new URL(this.url);
      const segs = u.pathname.split('/').filter(Boolean).slice(-2);
      const tail = segs.length ? segs.join('_') : 'root';
      // safeName sobre el nombre completo: el prefijo del método evita
      // que un segmento numérico inicial (p. ej. "42") quede como "x42".
      return safeName(`${this.method.toLowerCase()}_${tail}`);
    } catch {
      return `${this.method.toLowerCase()}_${safeName(this.url)}`;
    }
  }

  toJSON() {
    return sanitizeCallData({
      id: this.id, method: this.method, url: this.url, status: this.status,
      headers: this.headers, query: this.query, cookies: this.cookies,
      requestBody: this.requestBody, requestBodyType: this.requestBodyType,
      responseBody: this.responseBody, responseBodyType: this.responseBodyType,
      responseHeaders: this.responseHeaders, mimeType: this.mimeType,
      startedAt: this.startedAt, durationMs: this.durationMs,
      selected: this.selected, endpointName: this.endpointName, notes: this.notes, flow: this.flow,
    });
  }
}

/** Detecta si un cuerpo parece JSON. */
export function looksLikeJson(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const t = text.trim();
  return (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'));
}

/** Tipo de cuerpo a partir del Content-Type. */
export function bodyTypeFromMime(mime) {
  const m = s(mime).toLowerCase();
  if (m.includes('json')) return 'json';
  if (m.includes('x-www-form-urlencoded') || m.includes('multipart')) return 'form';
  if (m) return 'raw';
  return null;
}

/** Proyecto: nombre + llamadas curadas + metadatos de origen. */
export class Project {
  constructor(rawData = {}) {
    const data = sanitizeProjectData(rawData);
    this.id = data.id || `p${Date.now().toString(36)}`;
    this.name = data.name || 'Sin nombre';
    this.baseUrl = data.baseUrl || '';
    this.calls = (data.calls || []).map(c => c instanceof HttpCall ? c : new HttpCall(c));
    this.createdAt = data.createdAt || new Date().toISOString();
    this.source = data.source || 'manual'; // 'curl' | 'har' | 'manual' (valores antiguos se aceptan al cargar)
    this.notes = data.notes || '';
  }

  get selectedCalls() {
    return this.calls.filter(c => c.selected);
  }

  /** Dominio más frecuente entre las llamadas seleccionadas. */
  guessBaseUrl() {
    const counts = {};
    for (const c of this.selectedCalls) {
      try { const h = new URL(c.url).host; counts[h] = (counts[h] || 0) + 1; } catch {}
    }
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : '';
  }

  toJSON() {
    return {
      id: this.id, name: this.name, baseUrl: this.baseUrl,
      calls: this.calls.map(c => c.toJSON()),
      createdAt: this.createdAt, source: this.source, notes: this.notes,
    };
  }
}

/** Resultado de un parser o importación. */
export class ParseResult {
  constructor() {
    this.calls = [];
    this.errors = [];
    this.warnings = [];
  }
  ok() { return this.calls.length > 0 && this.errors.length === 0; }
}

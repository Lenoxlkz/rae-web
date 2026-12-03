/**
 * rae-web · codegen.js
 * Generadores de clientes API deterministas (sin IA) a partir de las llamadas curadas.
 * Convenciones heredadas de reverse-api-engineer: credenciales incrustadas,
 * una función por endpoint, ejemplo ejecutable, README.
 *
 * Cada generador recibe un Project y devuelve archivos {name, language, content}.
 */
import { HttpCall, s, safeName } from './model.js';

/* ------------------------------------------------------------------ */
/* Utilidades compartidas                                             */
/* ------------------------------------------------------------------ */

/** Headers de la llamada sin los volátiles (los que cambian en cada petición). */
const VOLATILE_HEADERS = new Set(['cookie', 'set-cookie', 'content-length', 'host',
  'connection', 'accept-encoding', ':authority', ':method', ':path', ':scheme']);

function stableHeaders(call) {
  const out = {};
  for (const [k, v] of Object.entries(call.headers || {})) {
    if (!VOLATILE_HEADERS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/** Nombre de función para un endpoint curado. */
function fnName(call, lang) {
  const base = call.endpointName || call.defaultEndpointName;
  const id = safeName(base);
  return id;
}

/** Llamada de ejemplo para el main(): prefiere la primera con respuesta JSON. */
function demoCall(calls) {
  return calls.find(c => (c.mimeType || '').includes('json')) || calls[0];
}

/** Camino (path) de la URL. */
function urlPath(call) {
  try { return new URL(call.url).pathname; } catch { return call.path; }
}

/** Dominio. */
function urlHost(call) {
  try { return new URL(call.url).origin; } catch { return ''; }
}

/** Divide el query en estáticos vs "parámetros" (se exponen como argumento). */
function splitQuery(call) {
  const statics = {};
  const params = {};
  const q = call.query || {};
  const keys = Object.keys(q);
  for (const k of keys) (k in params ? params : statics)[k] = q[k];
  return { statics, params: q };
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

/** JSON pretty o literal. */
function jsonPretty(v) {
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

/** Escapa ${ en template strings de otros lenguajes. */
function escDollar(t) { return s(t).replace(/\$\{/g, '\\${'); }

function escBs(t) { return s(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }

/** Detecta tipos JSON para Python (body como dict si es JSON). */
function tryParseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Genera la lista de archivos común: client + README + openapi + project.json */
function baseFiles(project, clientFile, readme) {
  return { clientFile, readme };
}

/* ------------------------------------------------------------------ */
/* Generador Python                                                    */
/* ------------------------------------------------------------------ */

export function genPython(project) {
  const calls = project.selectedCalls;
  const lines = [];
  lines.push('"""Cliente API generado con rae-web (modo manual).');
  lines.push(` * Proyecto: ${project.name}`);
  lines.push(` * Base: ${project.baseUrl || project.guessBaseUrl() || 'desconocida'}`);
  lines.push(` * Endpoints: ${calls.length}`);
  lines.push(' *');
  lines.push(' * Las credenciales detectadas en el tráfico van incrustadas para que');
  lines.push(' * el script funcione con cero configuración (convención rae).');
  lines.push(' * Si expiran, vuelve a capturar el tráfico y regenera.');
  lines.push('"""');
  lines.push('');
  lines.push('import json');
  lines.push('import requests');
  lines.push('');
  lines.push('BASE_URL = ' + pyStr(urlHost(calls[0]) || 'https://example.com'));
  lines.push('');
  lines.push('SESSION = requests.Session()');
  // cookies de la primera llamada con cookies
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  if (withCookies) {
    lines.push('SESSION.cookies.update({');
    for (const [k, v] of Object.entries(withCookies.cookies)) lines.push(`    ${pyStr(k)}: ${pyStr(v)},`);
    lines.push('})');
    lines.push('');
  }
  for (const c of calls) {
    const fn = fnName(c);
    lines.push(`def ${fn}():`);
    lines.push(`    """${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}."""`);
    lines.push('    url = BASE_URL + ' + pyStr(urlPath(c) + qsLiteral(c)));
    const hs = stableHeaders(c);
    if (Object.keys(hs).length) {
      lines.push('    headers = {');
      for (const [k, v] of Object.entries(hs)) lines.push(`        ${pyStr(k)}: ${pyStr(v)},`);
      lines.push('    }');
    } else {
      lines.push('    headers = {}');
    }
    const body = c.requestBody;
    if (body) {
      const j = tryParseJson(body);
      if (j !== null) {
        lines.push('    payload = ' + pyDict(j));
        lines.push('    resp = SESSION.request(' + `${pyStr(c.method)}, url, headers=headers, json=payload, timeout=30)`);
      } else {
        lines.push('    payload = ' + pyStr(body));
        lines.push('    resp = SESSION.request(' + `${pyStr(c.method)}, url, headers=headers, data=payload, timeout=30)`);
      }
    } else {
      lines.push('    resp = SESSION.request(' + `${pyStr(c.method)}, url, headers=headers, timeout=30)`);
    }
    lines.push('    resp.raise_for_status()');
    lines.push('    try:');
    lines.push('        return resp.json()');
    lines.push('    except ValueError:');
    lines.push('        return resp.text');
    lines.push('');
  }
  lines.push('if __name__ == "__main__":');
  const demo = demoCall(calls);
  if (demo) {
    lines.push(`    data = ${fnName(demo)}()`);
    lines.push('    print(json.dumps(data, ensure_ascii=False, indent=2)[:2000])');
  }
  lines.push('');
  return [{ name: 'api_client.py', language: 'python', content: lines.join('\n') }];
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

function qsLiteral(call) {
  const q = call.query || {};
  const keys = Object.keys(q);
  if (!keys.length) return '';
  return '?' + keys.map(k => `${encodeURIComponent(k)}=${encodeURIComponent(s(q[k]))}`).join('&');
}

/* ------------------------------------------------------------------ */
/* Generador JavaScript (Node 18+, fetch nativo)                       */
/* ------------------------------------------------------------------ */

export function genJavaScript(project) {
  const calls = project.selectedCalls;
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push(`// Endpoints: ${calls.length}`);
  L.push('');
  L.push(`const BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  const withCookies = calls.find(c => Object.keys(c.cookies || {}).length);
  if (withCookies) {
    L.push(`const COOKIE = ${JSON.stringify(Object.entries(withCookies.cookies).map(([k, v]) => `${k}=${v}`).join('; '))};`);
  }
  L.push('');
  for (const c of calls) {
    const fn = fnName(c);
    L.push(`async function ${fn}() {`);
    L.push(`  // ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    const hs = stableHeaders(c);
    if (Object.keys(hs).length || withCookies) {
      L.push('  const headers = {');
      for (const [k, v] of Object.entries(hs)) L.push(`    ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
      if (withCookies) L.push('    ...(COOKIE ? { Cookie: COOKIE } : {}),');
      L.push('  };');
    } else {
      L.push('  const headers = {};');
    }
    const body = c.requestBody;
    if (body) {
      const j = tryParseJson(body);
      if (j !== null) {
        L.push('  const payload = ' + JSON.stringify(j, null, 2).replace(/\n/g, '\n  ') + ';');
        L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
        L.push(`    method: ${JSON.stringify(c.method)},`);
        L.push('    headers,');
        L.push('    body: JSON.stringify(payload),');
        L.push('  });');
      } else {
        L.push(`  const body = ${JSON.stringify(body)};`);
        L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
        L.push(`    method: ${JSON.stringify(c.method)},`);
        L.push('    headers,');
        L.push('    body,');
        L.push('  });');
      }
    } else {
      L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
      L.push(`    method: ${JSON.stringify(c.method)},`);
      L.push('    headers,');
      L.push('  });');
    }
    L.push('  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);');
    L.push('  const ct = resp.headers.get("content-type") || "";');
    L.push('  return ct.includes("json") ? resp.json() : resp.text();');
    L.push('}');
    L.push('');
  }
  L.push('// Ejemplo de uso');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`${fnName(demo)}()`);
    L.push('  .then((d) => console.log(JSON.stringify(d, null, 2).slice(0, 2000)))');
    L.push('  .catch((e) => console.error("Fallo:", e.message));');
  }
  L.push('');
  return [{ name: 'api_client.mjs', language: 'javascript', content: L.join('\n') }];
}

/* ------------------------------------------------------------------ */
/* Generador TypeScript                                                */
/* ------------------------------------------------------------------ */

export function genTypeScript(project) {
  const calls = project.selectedCalls;
  const js = genJavaScript(project)[0].content
    .replace(/^\/\/.*$/gm, m => m)
    .replace('async function', 'export async function');
  const L = [];
  L.push('/** Cliente API generado con rae-web (modo manual). */');
  L.push(`// Proyecto: ${project.name}`);
  L.push('');
  L.push(`export const BASE_URL: string = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  L.push('');
  L.push('export interface ApiResponse<T = unknown> {');
  L.push('  [key: string]: unknown;');
  L.push('}');
  L.push('');
  // funciones tipadas
  for (const c of calls) {
    const fn = fnName(c);
    L.push(`/** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'} */`);
    L.push(`export async function ${fn}(): Promise<ApiResponse> {`);
    const hs = stableHeaders(c);
    L.push('  const headers: Record<string, string> = {');
    for (const [k, v] of Object.entries(hs)) L.push(`    ${JSON.stringify(k)}: ${JSON.stringify(s(v))},`);
    L.push('  };');
    const body = c.requestBody;
    if (body) {
      const j = tryParseJson(body);
      if (j !== null) {
        L.push('  const payload = ' + JSON.stringify(j).replace(/,/g, ', ') + ' as const;');
        L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
        L.push(`    method: ${JSON.stringify(c.method)},`);
        L.push('    headers,');
        L.push('    body: JSON.stringify(payload),');
        L.push('  });');
      } else {
        L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
        L.push(`    method: ${JSON.stringify(c.method)},`);
        L.push('    headers,');
        L.push(`    body: ${JSON.stringify(body)},`);
        L.push('  });');
      }
    } else {
      L.push(`  const resp = await fetch(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}, {`);
      L.push(`    method: ${JSON.stringify(c.method)},`);
      L.push('    headers,');
      L.push('  });');
    }
    L.push('  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);');
    L.push('  const ct = resp.headers.get("content-type") || "";');
    L.push('  return (ct.includes("json") ? resp.json() : resp.text()) as ApiResponse;');
    L.push('}');
    L.push('');
  }
  return [
    { name: 'api_client.ts', language: 'typescript', content: L.join('\n') },
    {
      name: 'package.json', language: 'json', content: JSON.stringify({
        name: safeName(project.name).toLowerCase(),
        version: '1.0.0',
        type: 'module',
        scripts: { demo: 'tsx api_client.ts' },
        devDependencies: { tsx: '^4', typescript: '^5', '@types/node': '^22' },
      }, null, 2),
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Generador Go                                                        */
/* ------------------------------------------------------------------ */

export function genGo(project) {
  const calls = project.selectedCalls;
  const pkg = safeName(project.name).toLowerCase() || 'apiclient';
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('package main');
  L.push('');
  L.push('import (');
  L.push('\t"encoding/json"');
  L.push('\t"fmt"');
  L.push('\t"io"');
  L.push('\t"net/http"');
  L.push(')');
  L.push('');
  L.push(`const baseURL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  L.push('var client = &http.Client{}');
  L.push('');
  for (const c of calls) {
    const fn = 'Get' === c.method ? 'fetchGet' : fnName(c);
    L.push(`// ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`func ${goFnName(c)}() (string, error) {`);
    L.push(`\treq, err := http.NewRequest(${JSON.stringify(c.method)}, baseURL+${JSON.stringify(urlPath(c) + qsLiteral(c))}, nil)`);
    L.push('\tif err != nil {');
    L.push('\t\treturn "", err');
    L.push('\t}');
    const hs = stableHeaders(c);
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
    L.push('\t\treturn "", fmt.Errorf("HTTP %d", resp.StatusCode)');
    L.push('\t}');
    L.push('\treturn string(body), nil');
    L.push('}');
    L.push('');
  }
  L.push('func main() {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`\tdata, err := ${goFnName(demo)}()`);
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

function goFnName(c) {
  const base = fnName(c);
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/* ------------------------------------------------------------------ */
/* Generador Java                                                      */
/* ------------------------------------------------------------------ */

export function genJava(project) {
  const calls = project.selectedCalls;
  return genJavaFiles(project, calls);
}

function genJavaFiles(project, calls) {
  const cls = 'ApiClient';
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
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
    const fn = fnName(c);
    L.push(`    /** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`    public static String ${fn}() throws Exception {`);
    const hs = stableHeaders(c);
    if (Object.keys(hs).length) {
      L.push(`        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}))`);
      L.push(`                .timeout(Duration.ofSeconds(30))`);
      for (const [k, v] of Object.entries(hs)) {
        L.push(`                .header(${JSON.stringify(k)}, ${JSON.stringify(s(v))})`);
      }
    } else {
      L.push(`        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(BASE_URL + ${JSON.stringify(urlPath(c) + qsLiteral(c))}))`);
      L.push(`                .timeout(Duration.ofSeconds(30))`);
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
    L.push('            throw new RuntimeException("HTTP " + resp.statusCode());');
    L.push('        }');
    L.push('        return resp.body();');
    L.push('    }');
    L.push('');
  }
  L.push('    public static void main(String[] args) throws Exception {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`        String data = ${fnName(demo)}();`);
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
  const L = [];
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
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
    const fn = fnName(c);
    L.push(`    // ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`    public static async Task<string> ${fn}()`);
    L.push('    {');
    const hs = stableHeaders(c);
    if (Object.keys(hs).length) {
      L.push('        using var req = new HttpRequestMessage(');
      L.push(`            new HttpMethod(${JSON.stringify(c.method)}),`);
      L.push(`            BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))});`);
      for (const [k, v] of Object.entries(hs)) {
        L.push(`        req.Headers.TryAddWithoutValidation(${JSON.stringify(k)}, ${JSON.stringify(s(v))});`);
      }
    } else {
      L.push('        using var req = new HttpRequestMessage(');
      L.push(`            new HttpMethod(${JSON.stringify(c.method)}),`);
      L.push(`            BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))});`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`        req.Content = new StringContent(${JSON.stringify(body)}, System.Text.Encoding.UTF8, ${JSON.stringify(c.requestBodyType === 'json' ? 'application/json' : 'text/plain')});`);
    }
    L.push('        using var resp = await Http.SendAsync(req);');
    L.push('        resp.EnsureSuccessStatusCode();');
    L.push('        return await resp.Content.ReadAsStringAsync();');
    L.push('    }');
    L.push('');
  }
  L.push('    public static async Task Main()');
  L.push('    {');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`        var data = await ${fnName(demo)}();`);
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
  const L = [];
  L.push('<?php');
  L.push('// Cliente API generado con rae-web (modo manual).');
  L.push(`// Proyecto: ${project.name}`);
  L.push('');
  L.push(`$BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')};`);
  L.push('');
  for (const c of calls) {
    const fn = fnName(c);
    L.push(`/** ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}. */`);
    L.push(`function ${fn}(string $baseUrl = '%%BASE%%'): string {`);
    L.push(`    $url = ($baseUrl === '%%BASE%%' ? $GLOBALS['BASE_URL'] : $baseUrl) . ${JSON.stringify(urlPath(c) + qsLiteral(c))};`);
    const hs = stableHeaders(c);
    L.push('    $headers = [');
    for (const [k, v] of Object.entries(hs)) L.push(`        ${JSON.stringify(k + ': ' + s(v))},`);
    L.push('    ];');
    const body = c.requestBody;
    if (body) {
      L.push(`    $opts = ["http" => [`);
      L.push(`        "method" => ${JSON.stringify(c.method)},`);
      L.push(`        "header" => implode("\\r\\n", $headers),`);
      L.push(`        "content" => ${JSON.stringify(body)},`);
      L.push(`        "ignore_errors" => true,`);
      L.push('    ]];');
    } else {
      L.push('    $opts = ["http" => [');
      L.push(`        "method" => ${JSON.stringify(c.method)},`);
      L.push(`        "header" => implode("\\r\\n", $headers),`);
      L.push(`        "ignore_errors" => true,`);
      L.push('    ]];');
    }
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
    L.push(`$data = ${fnName(demo)}();`);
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
  const L = [];
  L.push('# Cliente API generado con rae-web (modo manual).');
  L.push(`# Proyecto: ${project.name}`);
  L.push('require "net/http"');
  L.push('require "json"');
  L.push('require "uri"');
  L.push('');
  L.push(`BASE_URL = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  for (const c of calls) {
    const fn = fnName(c);
    L.push(`# ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`def ${fn}`);
    L.push(`  uri = URI.join(BASE_URL + "/", ${JSON.stringify(urlPath(c) + qsLiteral(c))})`);
    const hs = stableHeaders(c);
    L.push(`  req = Net::HTTP::${rubyClassForMethod(c.method)}.new(uri)`);
    for (const [k, v] of Object.entries(hs)) {
      L.push(`  req[${JSON.stringify(k)}] = ${JSON.stringify(s(v))}`);
    }
    const body = c.requestBody;
    if (body) {
      L.push(`  req.body = ${JSON.stringify(body)}`);
    }
    L.push('  resp = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == "https") { |h| h.request(req) }');
    L.push('  raise "HTTP #{resp.code}" if resp.code.to_i >= 400');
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
    L.push(`  data = ${fnName(demo)}`);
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
  const L = [];
  L.push('/* Cliente API generado con rae-web (modo manual). */');
  L.push(`/* Proyecto: ${project.name} */`);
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
    const fn = cFnName(c);
    L.push(`/* ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'} */`);
    L.push(`static char *${fn}(void) {`);
    L.push('  CURL *curl = curl_easy_init();');
    L.push('  if (!curl) return NULL;');
    L.push('  struct mem m = {0};');
    L.push('  m.data = malloc(1);');
    L.push('  m.data[0] = 0;');
    L.push(`  curl_easy_setopt(curl, CURLOPT_URL, BASE_URL "${escBs(urlPath(c) + qsLiteral(c))}");`);
    const hs = stableHeaders(c);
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
    L.push('  curl_easy_cleanup(curl);');
    L.push('  if (rc != CURLE_OK) {');
    L.push('    fprintf(stderr, "curl error: %s\\n", curl_easy_strerror(rc));');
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
    L.push(`  char *data = ${cFnName(demo)}();`);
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

function cFnName(c) {
  const base = fnName(c);
  return 'api_' + base;
}

/* ------------------------------------------------------------------ */
/* Generador PowerShell                                                */
/* ------------------------------------------------------------------ */

export function genPowerShell(project) {
  const calls = project.selectedCalls;
  const L = [];
  L.push('# Cliente API generado con rae-web (modo manual).');
  L.push(`# Proyecto: ${project.name}`);
  L.push('# Requiere PowerShell 7+ (pwsh).');
  L.push('');
  L.push(`$BaseUrl = ${JSON.stringify(urlHost(calls[0]) || 'https://example.com')}`);
  L.push('');
  for (const c of calls) {
    const fn = fnName(c);
    L.push(`# ${c.method} ${urlPath(c)} — estado observado ${c.status ?? '?'}`);
    L.push(`function ${fn} {`);
    L.push('    [CmdletBinding()]');
    L.push('    param()');
    const hs = stableHeaders(c);
    if (Object.keys(hs).length) {
      L.push('    $headers = @{');
      for (const [k, v] of Object.entries(hs)) {
        L.push(`        ${JSON.stringify(k)} = ${JSON.stringify(s(v))}`);
      }
      L.push('    }');
    } else {
      L.push('    $headers = @{}');
    }
    const body = c.requestBody;
    if (body) {
      L.push(`    $body = ${JSON.stringify(body)}`);
      L.push('    try {');
      L.push(`        $resp = Invoke-RestMethod -Uri ($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))}) -Method ${c.method} -Headers $headers -Body $body -ContentType ${JSON.stringify(c.requestBodyType === 'json' ? 'application/json' : 'text/plain')} -ErrorAction Stop`);
      L.push('    } catch {');
      L.push('        Write-Error $_.Exception.Message');
      L.push('        return $null');
      L.push('    }');
    } else {
      L.push('    try {');
      L.push(`        $resp = Invoke-RestMethod -Uri ($BaseUrl + ${JSON.stringify(urlPath(c) + qsLiteral(c))}) -Method ${c.method} -Headers $headers -ErrorAction Stop`);
      L.push('    } catch {');
      L.push('        Write-Error $_.Exception.Message');
      L.push('        return $null');
      L.push('    }');
    }
    L.push('    return $resp');
    L.push('}');
    L.push('');
  }
  L.push('# Ejemplo de uso');
  const demo = demoCall(calls);
  if (demo) {
    L.push(`$data = ${fnName(demo)}`);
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
    op.operationId = fnName(c);
    op.summary = c.endpointName || `${c.method} ${p}`;
    const params = [];
    for (const [k, v] of Object.entries(c.query || {})) {
      params.push({ name: k, in: 'query', required: false, schema: { type: 'string', example: s(v) } });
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
    resps[String(c.status ?? 200)] = {
      description: 'Respuesta observada en el tráfico',
      content: { [c.mimeType || 'application/json']: { schema: { type: 'string', example: s(c.responseBody).slice(0, 500) } } },
    };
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
  java: { id: 'java', label: 'Java (HttpClient)', ext: '.java', gen: (p) => genJavaFiles(p, p.selectedCalls) },
  csharp: { id: 'csharp', label: 'C# (HttpClient)', ext: '.cs', gen: genCSharp },
  php: { id: 'php', label: 'PHP (stream)', ext: '.php', gen: genPHP },
  ruby: { id: 'ruby', label: 'Ruby (Net::HTTP)', ext: '.rb', gen: genRuby },
  c: { id: 'c', label: 'C (libcurl)', ext: '.c', gen: (p) => genCFiles(p, p.selectedCalls) },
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
  L.push('| # | Método | Ruta | Estado observado |');
  L.push('|---|--------|------|-------------------|');
  calls.forEach((c, i) => {
    L.push(`| ${i + 1} | ${c.method} | ${urlPath(c)}${qsLiteral(c) ? qsLiteral(c).slice(0, 30) + '…' : ''} | ${c.status ?? '?'} |`);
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
  if (!anyAuth) L.push('- No se detectaron credenciales en el tráfico.');
  L.push('');
  L.push('## Advertencias');
  L.push('');
  L.push('- Las credenciales viajan incrustadas en el código (convención rae: cero configuración).');
  L.push('- Si el sitio rediseña su frontend, este cliente **no se rompe**: consume la misma API que la web (la ventaja sobre un scraper).');
  L.push('- Si las sesiones expiran, vuelve a capturar y regenera el cliente.');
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

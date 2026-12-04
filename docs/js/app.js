/**
 * rae-web · app.js
 * Lógica de la interfaz: navegación, i18n ES/EN, importación cURL/HAR,
 * curación manual, generación multi-lenguaje, ZIP y proyectos locales.
 */
import { Project, HttpCall } from './core/model.js';
import { parseCurl, parseHar, parseAuto } from './core/parsers.js';
import { GENERATORS, genBundle, genReadme } from './core/codegen.js';
import { makeZip } from './core/zip.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ------------------------------------------------------------------ */
/* Estado global                                                       */
/* ------------------------------------------------------------------ */

const state = {
  project: new Project({ name: '' }),
  lang: localStorage.getItem('rae-lang') || 'es',
  currentFiles: [],   // archivos generados [{name, language, content}]
  currentLangId: null,
  activeFileIdx: 0,
  serverUrl: localStorage.getItem('rae-server') || '',
  sessionId: null,
  pollTimer: null,    // auto-refresh de la captura mientras esté activa
  seenCallIds: new Set(),  // llamadas ya mostradas en el log (evita duplicados)
  engineMode: 'auto',      // 'auto' | 'interactive'
  ws: null,                // WebSocket del navegador embebido
  wsAlive: false,
};

/* ------------------------------------------------------------------ */
/* i18n                                                                */
/* ------------------------------------------------------------------ */

const I18N = {
  es: {
    app_sub: 'API desde cualquier web · modo manual',
    tab_curl: 'cURL', tab_har: 'HAR', tab_cap: 'Capturar',
    cap1_title: 'Consigue el tráfico', cap1_hint: 'Pega un comando cURL de DevTools o un archivo HAR',
    curl_label: 'Comando cURL (copiar como cURL desde DevTools)',
    har_label: 'Archivo HAR (JSON exportado del navegador)',
    btn_import: 'Importar', btn_demo: 'Probar con ejemplo', btn_load_har: 'Cargar HAR',
    btn_paste_har: 'Pegar texto HAR', btn_capture: 'Iniciar captura', btn_refresh: 'Actualizar',
    cap_label: 'URL del servidor de captura (opcional, despliegue propio)',
    cap_url_label: 'Web a capturar', cap_idle: 'Sin captura activa',
    cap_engine: 'Modo de captura',
    cap_engine_auto: 'Rápido (automático)',
    cap_engine_inter: 'Interactivo (pasa desafíos)',
    bv_hint: 'Si aparece un desafío (Cloudflare), tócalo aquí para pasarlo',
    bv_refresh: 'Refrescar vista', bv_stop: 'Terminar y capturar',
    proj_title: 'Proyecto', proj_hint: 'Nombre y origen del tráfico',
    proj_name: 'Nombre del proyecto', btn_save: 'Guardar proyecto', btn_clear: 'Limpiar todo',
    cur_title: 'Curar el tráfico', cur_hint: 'Elige qué llamadas se convierten en funciones de tu cliente',
    cur_filter_ph: 'Filtrar por texto…', btn_all: 'Todas', btn_none: 'Ninguna', btn_api_only: 'Solo API',
    gen_title: 'Generar el cliente', gen_hint: 'Elige lenguaje y descarga el código',
    gen_lang: 'Lenguaje de salida', btn_gen: 'Generar código',
    out_title: 'Resultado', out_hint: 'Copia o descarga tus archivos',
    btn_copy: 'Copiar', btn_download: 'Descargar', btn_zip: 'Descargar ZIP',
    saved_title: 'Proyectos guardados', saved_hint: 'Se almacenan en tu dispositivo (localStorage)',
    btn_export_all: 'Exportar todo (JSON)', btn_delete_all: 'Borrar todo',
    help_title: 'Cómo usar rae-web', help_hint: 'De la web al cliente API en 4 pasos, sin conocimientos avanzados',
    nav_cap: 'Capturar', nav_cur: 'Curar', nav_gen: 'Generar', nav_saved: 'Guardados',
    modal_help_t: 'Inicio rápido', modal_help_s: 'De la web al cliente API sin conocimientos avanzados',
    m1_t: 'Copiar como cURL', m1_d: 'En PC: F12 → Red → clic derecho en la petición → Copiar → Copiar como cURL (bash). En Android: Kiwi o Lemur traen DevTools en el propio móvil.',
    m2_t: 'Pegar e importar', m2_d: 'Pestaña Capturar → cURL → pega (toque largo → Pegar) → Importar. Verás la llamada desglosada.',
    m3_t: 'Curar', m3_d: 'Marca las llamadas que quieres como funciones. Ponles nombre.',
    m4_t: 'Generar y descargar', m4_d: 'Elige lenguaje (Python, JS, Go…) y descarga tu cliente o el ZIP completo.',
    btn_got_it: 'Entendido',
    h1_t: 'Abre la web que te interesa', h1_d: 'Entra a la página que quieres convertir en API, en el navegador que sueles usar.',
    h2_t: 'Abre las herramientas de desarrollador (DevTools)', h2_d: 'En PC con Chrome, Brave, Edge o Vivaldi: pulsa F12 (o Ctrl+Shift+I) y ve a la pestaña Red/Network. En Mac con Safari: activa "Mostrar menú Desarrollo" en Ajustes → Avanzado, luego Desarrollo → Mostrar inspector web → Red. En Android: usa Kiwi o Lemur (navegadores con DevTools en pantalla: menú ⋮ → Herramientas para desarrolladores), o saltéate todo esto con la pestaña Capturar de esta app y tu servidor.',
    h3_t: 'Copia la petición que te interesa', h3_d: 'Recarga la página con la pestaña Red abierta (si no, la lista sale vacía), activa el filtro Fetch/XHR para ver solo llamadas de datos, haz clic derecho sobre una → Copiar → Copiar como cURL (bash). Pégalo aquí con toque largo → Pegar. ¿Quieres todo el flujo de la página de una vez? Clic derecho → Guardar todo como HAR y súbelo en la pestaña HAR.',
    h4_t: 'Importa, cura y genera', h4_d: 'Pega el cURL, dale a Importar, marca las llamadas que quieras y elige tu lenguaje. Obtendrás un cliente con las credenciales ya incrustadas, listo para ejecutar.',
    h5_t: '¿Por qué es mejor que un scraper?', h5_d: 'Un scraper lee el diseño de la página y se rompe si cambian un botón. Este cliente usa la misma API que usa la propia web: aunque la rediseñen por completo, tu código sigue funcionando.',
    toast_imported: n => `Importadas ${n} llamadas. Ve a Curar.`,
    toast_parse_err: 'No se pudo interpretar la entrada. Revisa el formato.',
    toast_saved: 'Proyecto guardado.',
    toast_copied: 'Copiado al portapapeles.',
    toast_downloaded: 'Descarga iniciada.',
    toast_need_calls: 'Primero importa llamadas (paso 1).',
    toast_need_sel: 'Marca al menos una llamada en Curar.',
    toast_cleared: 'Todo limpio.',
    toast_no_server: 'Configura la URL del servidor de captura.',
    toast_cap_started: sid => `Captura iniciada (${sid}). El tráfico aparecerá aquí solo.`,
    toast_cap_done: n => `Captura terminada: ${n} llamadas. Ve a Curar.`,
    toast_cap_empty: 'La captura terminó sin llamadas. La web quizá no hace peticiones propias o bloquea el acceso.',
    toast_cap_blocked: 'Este sitio bloquea la captura con un muro anti-bot (Cloudflare). Ábrelo en tu navegador, pasa el challenge y copia las peticiones como cURL.',
    toast_cap_err: 'Fallo la captura. Revisa la URL del servidor y la consola.',
    toast_lang: 'Idioma cambiado.',
    empty_calls: 'Todavía no hay llamadas. Importa un cURL o un HAR.',
    empty_saved: 'Sin proyectos guardados todavía.',
    saved_on: 'Creado', saved_calls: 'llamadas',
    confirm_clear: '¿Borrar todas las llamadas del proyecto actual?',
    confirm_delete_all: '¿Borrar TODOS los proyectos guardados? Esta acción no se puede deshacer.',
    confirm_delete_proj: '¿Borrar este proyecto?',
    status_live: 'Capturando…', status_done: 'Terminada', status_error: 'Error',
    filter_api: '/api/|/v[0-9]|/graphql|json',
  },
  en: {
    app_sub: 'API from any website · manual mode',
    tab_curl: 'cURL', tab_har: 'HAR', tab_cap: 'Capture',
    cap1_title: 'Get the traffic', cap1_hint: 'Paste a DevTools cURL command or a HAR file',
    curl_label: 'cURL command (Copy as cURL from DevTools)',
    har_label: 'HAR file (JSON exported from the browser)',
    btn_import: 'Import', btn_demo: 'Try an example', btn_load_har: 'Load HAR',
    btn_paste_har: 'Paste HAR text', btn_capture: 'Start capture', btn_refresh: 'Refresh',
    cap_label: 'Capture server URL (optional, self-hosted)',
    cap_url_label: 'Website to capture', cap_idle: 'No active capture',
    cap_engine: 'Capture mode',
    cap_engine_auto: 'Fast (automatic)',
    cap_engine_inter: 'Interactive (pass challenges)',
    bv_hint: 'If a challenge appears (Cloudflare), tap it here to pass it',
    bv_refresh: 'Refresh view', bv_stop: 'Finish & capture',
    proj_title: 'Project', proj_hint: 'Name and traffic source',
    proj_name: 'Project name', btn_save: 'Save project', btn_clear: 'Clear all',
    cur_title: 'Curate the traffic', cur_hint: 'Choose which calls become functions in your client',
    cur_filter_ph: 'Filter by text…', btn_all: 'All', btn_none: 'None', btn_api_only: 'API only',
    gen_title: 'Generate the client', gen_hint: 'Pick a language and download the code',
    gen_lang: 'Output language', btn_gen: 'Generate code',
    out_title: 'Result', out_hint: 'Copy or download your files',
    btn_copy: 'Copy', btn_download: 'Download', btn_zip: 'Download ZIP',
    saved_title: 'Saved projects', saved_hint: 'Stored on your device (localStorage)',
    btn_export_all: 'Export all (JSON)', btn_delete_all: 'Delete all',
    help_title: 'How to use rae-web', help_hint: 'From website to API client in 4 steps, no advanced skills needed',
    nav_cap: 'Capture', nav_cur: 'Curate', nav_gen: 'Generate', nav_saved: 'Saved',
    modal_help_t: 'Quick start', modal_help_s: 'From website to API client without advanced skills',
    m1_t: 'Copy as cURL', m1_d: 'On PC: F12 → Network → right-click the request → Copy → Copy as cURL (bash). On Android: Kiwi or Lemur bring DevTools to your phone.',
    m2_t: 'Paste and import', m2_d: 'Capture tab → cURL → long-press to paste → Import. You will see the call broken down.',
    m3_t: 'Curate', m3_d: 'Check the calls you want as functions. Name them.',
    m4_t: 'Generate and download', m4_d: 'Pick a language (Python, JS, Go…) and download your client or the full ZIP.',
    btn_got_it: 'Got it',
    h1_t: 'Open the website you want', h1_d: 'Go to the page you want to turn into an API, in the browser you usually use.',
    h2_t: 'Open the developer tools (DevTools)', h2_d: 'On PC with Chrome, Brave, Edge or Vivaldi: press F12 (or Ctrl+Shift+I) and open the Network tab. On Mac with Safari: enable "Show Develop menu" in Settings → Advanced, then Develop → Show Web Inspector → Network. On Android: use Kiwi or Lemur (browsers with on-screen DevTools: menu ⋮ → Developer tools), or skip all of this with this app\'s Capture tab and your server.',
    h3_t: 'Copy the request you want', h3_d: 'Reload the page with the Network tab open (otherwise the list is empty), enable the Fetch/XHR filter to see only data calls, right-click one → Copy → Copy as cURL (bash). Long-press here to paste. Want the whole page flow at once? Right-click → Save all as HAR and upload it in the HAR tab.',
    h4_t: 'Import, curate and generate', h4_d: 'Paste the cURL, hit Import, check the calls you want and pick your language. You get a client with credentials already embedded, ready to run.',
    h5_t: 'Why is it better than a scraper?', h5_d: 'A scraper reads the page design and breaks when a button changes. This client uses the same API the website itself uses: even after a full redesign, your code keeps working.',
    toast_imported: n => `Imported ${n} calls. Go to Curate.`,
    toast_parse_err: 'Could not parse the input. Check the format.',
    toast_saved: 'Project saved.',
    toast_copied: 'Copied to clipboard.',
    toast_downloaded: 'Download started.',
    toast_need_calls: 'Import some calls first (step 1).',
    toast_need_sel: 'Check at least one call in Curate.',
    toast_cleared: 'All clear.',
    toast_no_server: 'Set the capture server URL first.',
    toast_cap_started: sid => `Capture started (${sid}). Traffic will show up here on its own.`,
    toast_cap_done: n => `Capture finished: ${n} calls. Go to Curate.`,
    toast_cap_empty: 'The capture finished with no calls. The site may not make its own requests, or it blocks access.',
    toast_cap_blocked: 'This site blocks captures with an anti-bot wall (Cloudflare). Open it in your browser, pass the challenge and copy the requests as cURL.',
    toast_cap_err: 'Capture failed. Check the server URL and console.',
    toast_lang: 'Language switched.',
    empty_calls: 'No calls yet. Import a cURL or a HAR.',
    empty_saved: 'No saved projects yet.',
    saved_on: 'Created', saved_calls: 'calls',
    confirm_clear: 'Delete all calls of the current project?',
    confirm_delete_all: 'Delete ALL saved projects? This cannot be undone.',
    confirm_delete_proj: 'Delete this project?',
    status_live: 'Capturing…', status_done: 'Finished', status_error: 'Error',
    filter_api: '/api/|/v[0-9]|/graphql|json',
  },
};

function t(key) {
  const v = I18N[state.lang][key];
  return typeof v === 'function' ? v : (v ?? key);
}

function applyI18n() {
  $$('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    const v = I18N[state.lang][key];
    if (typeof v === 'string') el.textContent = v;
  });
  $$('[data-i18n-ph]').forEach(el => {
    const key = el.getAttribute('data-i18n-ph');
    const v = I18N[state.lang][key];
    if (typeof v === 'string') el.setAttribute('placeholder', v);
  });
  $('#app-sub').textContent = t('app_sub');
  document.documentElement.lang = state.lang;
  localStorage.setItem('rae-lang', state.lang);
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => el.remove(), 3000);
}

/* ------------------------------------------------------------------ */
/* Navegación                                                          */
/* ------------------------------------------------------------------ */

const SCREENS = ['capture', 'curate', 'generate', 'saved'];
let currentScreen = 'capture';

function nav(screen) {
  currentScreen = screen;
  SCREENS.forEach(s => {
    const el = $(`#screen-${s}`);
    if (el) el.classList.toggle('active', s === screen);
  });
  $$('.bottom-bar [data-nav]').forEach(b => {
    b.classList.toggle('primary', b.dataset.nav === screen && screen === 'generate');
  });
  if (screen === 'curate') renderCalls();
  if (screen === 'saved') renderSaved();
  window.scrollTo({ top: 0 });
}

/* ------------------------------------------------------------------ */
/* Importación                                                         */
/* ------------------------------------------------------------------ */

function importResult(res) {
  if (!res.calls.length || res.errors.length) {
    toast(t('toast_parse_err'), 'err');
    (res.errors || ['?']).forEach(e => console.warn('[rae]', e));
    return;
  }
  for (const w of res.warnings || []) console.info('[rae]', w);
  state.project.calls = state.project.calls.concat(res.calls);
  if (!state.project.name) {
    try { state.project.name = new URL(res.calls[0].url).hostname; } catch { state.project.name = 'Mi API'; }
  }
  $('#project-meta').hidden = false;
  $('#project-name').value = state.project.name;
  toast(t('toast_imported')(res.calls.length), 'ok');
  nav('curate');
}

/* ------------------------------------------------------------------ */
/* Render de llamadas (curación)                                       */
/* ------------------------------------------------------------------ */

function callFilterRe() {
  const raw = t('filter_api');
  try { return new RegExp(raw, 'i'); } catch { return /./; }
}

function renderCalls() {
  const list = $('#calls-list');
  const filter = ($('#call-filter').value || '').toLowerCase();
  const apiRe = callFilterRe();
  list.innerHTML = '';
  if (!state.project.calls.length) {
    list.innerHTML = `<div class="cap-status">${t('empty_calls')}</div>`;
    return;
  }
  for (const c of state.project.calls) {
    if (filter && !(`${c.method} ${c.url}`.toLowerCase().includes(filter))) continue;
    const item = document.createElement('div');
    item.className = `call-item ${c.selected ? 'sel' : ''}`;
    const sc = c.status ?? 0;
    const scClass = sc >= 500 ? 's5' : sc >= 400 ? 's4' : sc >= 300 ? 's3' : 's2';
    const mClass = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(c.method) ? c.method : 'OTHER';
    item.innerHTML = `
      <div class="call-row">
        <div class="call-check">${c.selected ? '✓' : ''}</div>
        <span class="method ${mClass}">${c.method}</span>
        <span class="call-path">${escapeHtml(c.path)}</span>
        <span class="call-status ${scClass}">${c.status ?? '?'}</span>
      </div>
      <div class="call-detail">
        <div class="kv"><b>URL</b><div style="font-family:var(--mono);font-size:.76rem;word-break:break-all">${escapeHtml(c.url)}</div></div>
        <div class="kv"><b>${state.lang === 'es' ? 'Nombre de la función' : 'Function name'}</b>
          <input type="text" class="name-input" value="${escapeAttr(c.endpointName || c.defaultEndpointName)}">
        </div>
        <div class="kv"><b>Headers</b><pre>${escapeHtml(JSON.stringify(c.headers, null, 2))}</pre></div>
        ${c.requestBody ? `<div class="kv"><b>Body</b><pre>${escapeHtml(String(c.requestBody).slice(0, 1500))}</pre></div>` : ''}
        ${c.responseBody ? `<div class="kv"><b>Response</b><pre>${escapeHtml(String(c.responseBody).slice(0, 1500))}</pre></div>` : ''}
      </div>`;
    // eventos: tap único alterna selección SIN re-render (para que el
    // doble tap conserve el DOM y pueda abrir el detalle); doble tap abre detalle
    const row = item.querySelector('.call-row');
    let lastTap = 0;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.name-input')) return;
      const now = Date.now();
      if (now - lastTap < 350) {
        // doble tap: abrir/cerrar detalle (la selección se alterna 2 veces = sin cambio neto)
        const d = item.querySelector('.call-detail');
        d.classList.toggle('open');
        lastTap = 0;
        return;
      }
      lastTap = now;
      c.selected = !c.selected;
      item.classList.toggle('sel', c.selected);
      item.querySelector('.call-check').textContent = c.selected ? '✓' : '';
    });
    item.querySelector('.call-detail .name-input').addEventListener('input', (e) => {
      c.endpointName = e.target.value;
    });
    // long-press (contextmenu) también abre el detalle en Android
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      item.querySelector('.call-detail').classList.toggle('open');
    });
    list.appendChild(item);
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function escapeAttr(s) { return escapeHtml(s); }

/* ------------------------------------------------------------------ */
/* Generación                                                          */
/* ------------------------------------------------------------------ */

function renderLangChips() {
  const box = $('#lang-chips');
  box.innerHTML = '';
  for (const g of Object.values(GENERATORS)) {
    const chip = document.createElement('button');
    chip.className = 'chip' + (state.currentLangId === g.id ? ' active' : '');
    chip.textContent = g.label;
    chip.addEventListener('click', () => {
      state.currentLangId = g.id;
      renderLangChips();
    });
    box.appendChild(chip);
  }
}

function generate() {
  if (!state.project.calls.length) { toast(t('toast_need_calls'), 'err'); return; }
  if (!state.project.selectedCalls.length) { toast(t('toast_need_sel'), 'err'); return; }
  const langId = state.currentLangId || 'python';
  const g = GENERATORS[langId];
  const files = [...g.gen(state.project), ...genReadme(state.project, langId)];
  state.currentFiles = files;
  state.activeFileIdx = 0;
  renderGenerated();
  $('#gen-output').hidden = false;
  toast(`${files.length} ${state.lang === 'es' ? 'archivo(s) generado(s)' : 'file(s) generated'}`, 'ok');
}

function renderGenerated() {
  const box = $('#gen-files');
  box.innerHTML = '';
  state.currentFiles.forEach((f, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'code-block';
    wrap.innerHTML = `
      <div class="code-header">
        <span class="code-name">${escapeHtml(f.name)}</span>
        <button class="btn small copy-btn">${t('btn_copy')}</button>
      </div>
      <pre>${escapeHtml(f.content)}</pre>`;
    wrap.querySelector('.copy-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(f.content);
        toast(t('toast_copied'), 'ok');
      } catch {
        // fallback textarea
        const ta = document.createElement('textarea');
        ta.value = f.content;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        toast(t('toast_copied'), 'ok');
      }
    });
    box.appendChild(wrap);
  });
}

function download(filename, content, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(t('toast_downloaded'), 'ok');
}

async function downloadZip() {
  if (!state.currentFiles.length) { toast(t('toast_need_sel'), 'err'); return; }
  const zip = await makeZip(state.currentFiles);
  const base = (state.project.name || 'rae-web').replace(/[^a-z0-9_-]+/gi, '_');
  download(`${base}.zip`, zip, 'application/zip');
}

/* ------------------------------------------------------------------ */
/* Proyectos guardados                                                 */
/* ------------------------------------------------------------------ */

const LS_KEY = 'rae-projects';

function loadProjects() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
}
function saveProjects(list) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

function saveProject() {
  if (!state.project.calls.length) { toast(t('toast_need_calls'), 'err'); return; }
  state.project.name = $('#project-name').value || state.project.name || 'Mi API';
  const list = loadProjects();
  const idx = list.findIndex(p => p.id === state.project.id);
  const data = state.project.toJSON();
  if (idx >= 0) list[idx] = data; else list.push(data);
  saveProjects(list);
  toast(t('toast_saved'), 'ok');
}

function renderSaved() {
  const box = $('#saved-list');
  box.innerHTML = '';
  const list = loadProjects();
  if (!list.length) {
    box.innerHTML = `<div class="cap-status">${t('empty_saved')}</div>`;
    return;
  }
  for (const p of list) {
    const el = document.createElement('div');
    el.className = 'proj-item';
    el.innerHTML = `
      <div class="meta">
        <div class="name">${escapeHtml(p.name)}</div>
        <div class="info">${escapeHtml(p.baseUrl || '')} · ${p.calls?.length || 0} ${t('saved_calls')} · ${new Date(p.createdAt).toLocaleString()}</div>
      </div>
      <button class="btn small open-btn">${state.lang === 'es' ? 'Abrir' : 'Open'}</button>
      <button class="btn small danger del-btn">✕</button>`;
    el.querySelector('.open-btn').addEventListener('click', () => {
      state.project = new Project(p);
      $('#project-name').value = state.project.name;
      $('#project-meta').hidden = false;
      nav('curate');
    });
    el.querySelector('.del-btn').addEventListener('click', () => {
      if (!confirm(t('confirm_delete_proj'))) return;
      saveProjects(loadProjects().filter(x => x.id !== p.id));
      renderSaved();
    });
    box.appendChild(el);
  }
}

/* ------------------------------------------------------------------ */
/* Captura con servidor opcional                                       */
/* ------------------------------------------------------------------ */

async function startCapture() {
  const server = ($('#server-url').value || '').trim().replace(/\/+$/, '');
  const target = ($('#capture-url').value || '').trim();
  if (!server) { toast(t('toast_no_server'), 'err'); return; }
  localStorage.setItem('rae-server', server);
  state.serverUrl = server;
  if (!target) { toast(t('toast_cap_err'), 'err'); return; }
  stopAutoRefresh();
  closeBrowserView();
  state.seenCallIds = new Set();
  const interactive = state.engineMode === 'interactive';
  try {
    const resp = await fetch(`${server}/api/capture/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target, engine: interactive ? 'interactive' : 'auto', wait_ms: 6000 }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    state.sessionId = data.session_id;
    setCapStatus('live');
    logLine('sys', `${state.sessionId} → ${target}${interactive ? ' · interactivo' : ''}`);
    if (interactive) openBrowserView(server, target);
    startAutoRefresh();
  } catch (e) {
    console.error(e);
    toast(t('toast_cap_err'), 'err');
    setCapStatus('error');
  }
}

/* Auto-refresh: mientras la sesión esté activa, poll cada 3 s y log de
   llamadas NUEVAS (por id). El botón "Actualizar" sigue ahí para forzar. */
function startAutoRefresh() {
  stopAutoRefresh();
  state.pollTimer = setInterval(async () => {
    if (!state.sessionId) { stopAutoRefresh(); return; }
    const keep = await pollCapture(true);
    if (!keep) stopAutoRefresh();
  }, 3000);
}

function stopAutoRefresh() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
}

async function pollCapture(auto = false) {
  if (!state.sessionId) { toast(t('toast_no_server'), 'err'); return false; }
  const server = state.serverUrl || $('#server-url').value.trim().replace(/\/+$/, '');
  try {
    const resp = await fetch(`${server}/api/capture/${state.sessionId}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    // log incremental: solo las llamadas que no habíamos visto
    if (Array.isArray(data.calls)) {
      for (const c of data.calls) {
        if (!state.seenCallIds.has(c.id)) {
          state.seenCallIds.add(c.id);
          logLine('req', `${c.method} ${c.url}`);
        }
      }
    }
    logLine('sys', `${data.status} · ${data.calls?.length || 0} llamadas`, !auto);
    if (data.status === 'done' || data.status === 'error') {
      setCapStatus(data.status);
      stopAutoRefresh();
      closeBrowserView(data.status);
      if (data.status === 'error' && data.error) {
        if (data.error.startsWith('blocked:')) {
          toast(t('toast_cap_blocked'), 'err');
          logLine('sys', t('toast_cap_blocked'));
        } else {
          toast(t('toast_cap_err'), 'err');
          logLine('sys', data.error);
        }
      }
      if (data.status === 'done' && data.calls?.length) {
        const res = { calls: data.calls.map(c => ({ ...c, selected: true })), errors: [], warnings: [] };
        importResult(res);
      }
      if (data.status === 'done' && !data.calls?.length) {
        toast(t('toast_cap_empty'), 'err');
      }
      return false;   // fin: no seguir refrescando
    }
    setCapStatus('live');
    return true;      // sigue viva: continuar auto-refresh
  } catch (e) {
    console.error(e);
    toast(t('toast_cap_err'), 'err');
    setCapStatus('error');
    stopAutoRefresh();
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Navegador embebido (motor interactivo)                              */
/* ------------------------------------------------------------------ */

/* El servidor abre Chrome con la web objetivo y nos envía frames JPEG.
   Los pintamos en un canvas y devolvemos clics/scroll/teclado por el
   mismo WebSocket: así el usuario puede pasar desafíos de Cloudflare
   con su propio dedo mientras el servidor graba el tráfico. */
function openBrowserView(server, target) {
  const view = $('#browser-view');
  const canvas = $('#bv-canvas');
  const hint = $('#bv-hint');
  view.hidden = false;
  $('#bv-url').textContent = target;
  hint.classList.remove('hide');
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const proto = server.startsWith('https') ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${server.replace(/^https?:\/\//, '')}/ws/capture/${state.sessionId}`);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;
  state.wsAlive = false;

  ws.onopen = () => { state.wsAlive = true; };
  ws.onclose = () => { state.wsAlive = false; };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') return;
    const blob = new Blob([ev.data], { type: 'image/jpeg' });
    const img = new Image();
    img.onload = () => {
      if (canvas.width !== img.width || canvas.height !== img.height) {
        canvas.width = img.width;
        canvas.height = img.height;
      }
      ctx.drawImage(img, 0, 0);
      hint.classList.add('hide');
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(blob);
  };

  // input: clic -> coordenadas de página escaladas al canvas
  const sendInput = (obj) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };
  const toPage = (evx, evy) => {
    const r = canvas.getBoundingClientRect();
    const x = Math.round((evx - r.left) / r.width * canvas.width);
    const y = Math.round((evy - r.top) / r.height * canvas.height);
    return { x, y };
  };
  canvas.onpointerdown = (e) => {
    e.preventDefault();
    const { x, y } = toPage(e.clientX, e.clientY);
    sendInput({ type: 'click', x, y });
  };
  // scroll con rueda o dedo (touchmove vertical -> wheel)
  canvas.onwheel = (e) => {
    e.preventDefault();
    sendInput({ type: 'scroll', deltaY: Math.sign(e.deltaY) * 240 });
  };
  let touchStartY = null;
  canvas.ontouchstart = (e) => { touchStartY = e.touches[0].clientY; };
  canvas.ontouchmove = (e) => {
    if (touchStartY === null) return;
    e.preventDefault();
    const dy = touchStartY - e.touches[0].clientY;
    if (Math.abs(dy) > 28) {
      sendInput({ type: 'scroll', deltaY: Math.round(dy) });
      touchStartY = e.touches[0].clientY;
    }
  };
  canvas.ontouchend = () => { touchStartY = null; };
  // teclado: una barra de URL sencilla para navegar dentro de la vista
  $('#btn-bv-refresh').onclick = () => sendInput({ type: 'goto', url: $('#capture-url').value.trim() });
  $('#btn-bv-stop').onclick = async () => {
    try { await fetch(`${server}/api/capture/${state.sessionId}/stop`, { method: 'POST' }); } catch { /* ignore */ }
    pollCapture();
  };
}

function closeBrowserView(status = '') {
  if (state.ws) {
    try { state.ws.close(); } catch { /* ignore */ }
    state.ws = null;
  }
  const view = $('#browser-view');
  if (view) view.hidden = true;
  state.wsAlive = false;
  // si terminó bien, quitar listeners del canvas para no seguir mandando input
  const canvas = $('#bv-canvas');
  if (canvas) { canvas.onpointerdown = null; canvas.onwheel = null; canvas.ontouchstart = null; canvas.ontouchmove = null; canvas.ontouchend = null; }
  if (status) logLine('sys', status);
}

function setCapStatus(kind) {
  const box = $('#cap-status-box');
  const dot = $('#cap-dot');
  const text = $('#cap-status-text');
  box.hidden = false;
  $('#cap-log').hidden = false;
  dot.className = 'dot' + (kind === 'live' ? ' live' : '');
  text.textContent = kind === 'live' ? t('status_live') : kind === 'done' ? t('status_done') : kind === 'error' ? t('status_error') : t('cap_idle');
}

function logLine(kind, msg, show = true) {
  if (!show) return;
  const box = $('#cap-log');
  const line = document.createElement('div');
  line.className = `log-line ${kind}`;
  line.textContent = msg;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

/* ------------------------------------------------------------------ */
/* Eventos                                                             */
/* ------------------------------------------------------------------ */

function bindEvents() {
  // tabs
  $$('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.tab').forEach(x => x.classList.remove('active'));
      tab.classList.add('active');
      $$('.tab-panel').forEach(p => { p.hidden = p.dataset.panel !== tab.dataset.tab; });
    });
  });
  // navegación inferior
  $$('.bottom-bar [data-nav]').forEach(b => b.addEventListener('click', () => nav(b.dataset.nav)));
  // ayuda
  $('#btn-help').addEventListener('click', () => $('#modal-help').classList.add('open'));
  $('#btn-close-help').addEventListener('click', () => $('#modal-help').classList.remove('open'));
  $('#modal-help').addEventListener('click', (e) => {
    if (e.target.id === 'modal-help') $('#modal-help').classList.remove('open');
  });
  // idioma
  $('#btn-lang').addEventListener('click', () => {
    state.lang = state.lang === 'es' ? 'en' : 'es';
    applyI18n();
    if (currentScreen === 'curate') renderCalls();
    if (currentScreen === 'saved') renderSaved();
    renderLangChips();
    toast(t('toast_lang'), 'ok');
  });
  // importar cURL
  $('#btn-parse-curl').addEventListener('click', () => {
    const text = $('#curl-input').value;
    importResult(parseCurl(text));
  });
  $('#btn-demo-curl').addEventListener('click', () => {
    $('#curl-input').value = `curl 'https://api.tienda.dev/v1/products?limit=5&category=tools' \\\n  -H 'Authorization: Bearer demo-token-123' \\\n  -H 'Accept: application/json' \\\n  --compressed`;
    toast(state.lang === 'es' ? 'Ejemplo cargado. Pulsa Importar.' : 'Example loaded. Press Import.', 'ok');
  });
  // HAR
  $('#btn-load-har').addEventListener('click', () => {
    const f = $('#har-file').files[0];
    if (!f) { toast(t('toast_parse_err'), 'err'); return; }
    const reader = new FileReader();
    reader.onload = () => importResult(parseHar(reader.result));
    reader.readAsText(f);
  });
  $('#btn-paste-har').addEventListener('click', () => {
    $('#har-text').hidden = false;
    $('#har-paste-row').hidden = false;
  });
  $('#btn-import-har-text').addEventListener('click', () => {
    importResult(parseHar($('#har-text').value));
  });
  // captura
  $('#btn-start-capture').addEventListener('click', startCapture);
  $('#btn-poll-capture').addEventListener('click', () => pollCapture());
  $('#server-url').value = state.serverUrl;
  // selector de motor: rápido vs interactivo
  $('#chip-engine-auto').addEventListener('click', () => {
    state.engineMode = 'auto';
    $('#chip-engine-auto').classList.add('active');
    $('#chip-engine-interactive').classList.remove('active');
  });
  $('#chip-engine-interactive').addEventListener('click', () => {
    state.engineMode = 'interactive';
    $('#chip-engine-interactive').classList.add('active');
    $('#chip-engine-auto').classList.remove('active');
  });
  // proyecto
  $('#btn-save-project').addEventListener('click', saveProject);
  $('#btn-clear-all').addEventListener('click', () => {
    if (!confirm(t('confirm_clear'))) return;
    state.project = new Project({ name: '' });
    $('#project-meta').hidden = true;
    $('#curl-input').value = '';
    nav('capture');
    toast(t('toast_cleared'), 'ok');
  });
  // curación
  $('#call-filter').addEventListener('input', renderCalls);
  $('#btn-select-all').addEventListener('click', () => {
    state.project.calls.forEach(c => c.selected = true); renderCalls();
  });
  $('#btn-select-none').addEventListener('click', () => {
    state.project.calls.forEach(c => c.selected = false); renderCalls();
  });
  $('#btn-select-api').addEventListener('click', () => {
    const re = callFilterRe();
    state.project.calls.forEach(c => c.selected = re.test(c.url));
    renderCalls();
  });
  // generación
  $('#btn-generate').addEventListener('click', generate);
  $('#btn-copy-code').addEventListener('click', async () => {
    if (!state.currentFiles.length) return;
    try {
      await navigator.clipboard.writeText(state.currentFiles.map(f => `/* ===== ${f.name} ===== */\n${f.content}`).join('\n\n'));
      toast(t('toast_copied'), 'ok');
    } catch { toast(t('toast_parse_err'), 'err'); }
  });
  $('#btn-download-code').addEventListener('click', () => {
    const f = state.currentFiles[0];
    if (!f) { toast(t('toast_need_sel'), 'err'); return; }
    download(f.name, f.content);
  });
  $('#btn-download-zip').addEventListener('click', downloadZip);
  // guardados
  $('#btn-export-all').addEventListener('click', () => {
    download('rae-web-projects.json', JSON.stringify(loadProjects(), null, 2), 'application/json');
  });
  $('#btn-delete-all').addEventListener('click', () => {
    if (!confirm(t('confirm_delete_all'))) return;
    saveProjects([]);
    renderSaved();
  });
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

function init() {
  applyI18n();
  bindEvents();
  renderLangChips();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();

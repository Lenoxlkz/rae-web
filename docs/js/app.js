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
};

/* ------------------------------------------------------------------ */
/* i18n                                                                */
/* ------------------------------------------------------------------ */

const I18N = {
  es: {
    app_sub: 'API desde cualquier web · modo manual',
    tab_curl: 'cURL', tab_har: 'HAR',
    cap1_title: 'Consigue el tráfico', cap1_hint: 'Pega un comando cURL de DevTools o un archivo HAR',
    curl_label: 'Comando cURL (copiar como cURL desde DevTools)',
    har_label: 'Archivo HAR (JSON exportado del navegador)',
    btn_import: 'Importar', btn_demo: 'Probar con ejemplo', btn_load_har: 'Cargar HAR',
    btn_paste_har: 'Pegar texto HAR',
    proj_title: 'Proyecto', proj_hint: 'Nombre y origen del tráfico',
    proj_name: 'Nombre del proyecto', btn_save: 'Guardar proyecto', btn_clear: 'Limpiar todo',
    cur_title: 'Curar el tráfico', cur_hint: 'Elige qué llamadas se convierten en funciones de tu cliente',
    cur_filter_ph: 'Filtrar por texto…', btn_all: 'Todas', btn_none: 'Ninguna', btn_api_only: 'Solo API',
    hosts_title: 'Dominios en el tráfico',
    hosts_hint: 'Las webs ocultan peticiones en iframes o servidores externos: si un dominio sirve datos que ves en la página, marca también sus llamadas — rae genera una función por dominio y cada una apunta a su servidor real.',
    host_badge: host => `otro dominio: ${host}`,
    toast_api_other_hosts: (n, hosts) => `Solo API marcó ${n} llamadas, pero hay ${hosts} de otros dominios (iframes/servidores externos) que NO calzan el filtro. Si la web reproduce contenido (vídeo, capítulos) desde otros dominios, marca también esas llamadas: el cliente generado apuntará a cada servidor real.`,
    toast_api_single_host: 'Solo API aplicado. Todo el tráfico es del mismo dominio.',
    gen_title: 'Generar el cliente', gen_hint: 'Elige lenguaje y descarga el código',
    gen_lang: 'Lenguaje de salida', btn_gen: 'Generar código',
    out_title: 'Resultado', out_hint: 'Copia o descarga tus archivos',
    btn_copy: 'Copiar', btn_download: 'Descargar', btn_zip: 'Descargar ZIP',
    saved_title: 'Proyectos guardados', saved_hint: 'Se almacenan en tu dispositivo (localStorage)',
    btn_export_all: 'Exportar todo (JSON)', btn_delete_all: 'Borrar todo',
    help_title: 'Cómo usar rae-web', help_hint: 'De la web al cliente API en 4 pasos, sin conocimientos avanzados',
    nav_cap: 'Importar', nav_cur: 'Curar', nav_gen: 'Generar', nav_saved: 'Guardados',
    modal_help_t: 'Inicio rápido', modal_help_s: 'De la web al cliente API sin conocimientos avanzados',
    m1_t: 'Copiar como cURL', m1_d: 'En PC: F12 → Red → clic derecho en la petición → Copiar → Copiar como cURL (bash). En Android: Kiwi o Lemur traen DevTools en el propio móvil.',
    m2_t: 'Pegar e importar', m2_d: 'Pantalla Importar → cURL → pega (toque largo → Pegar) → Importar. Verás la llamada desglosada.',
    m3_t: 'Curar', m3_d: 'Marca las llamadas que quieres como funciones. Ponles nombre.',
    m4_t: 'Generar y descargar', m4_d: 'Elige lenguaje (Python, JS, Go…) y descarga tu cliente o el ZIP completo.',
    btn_got_it: 'Entendido',
    h1_t: 'Abre la web que te interesa', h1_d: 'Entra a la página que quieres convertir en API, en el navegador que sueles usar.',
    h2_t: 'Abre las herramientas de desarrollador (DevTools)', h2_d: 'En PC con Chrome, Brave, Edge o Vivaldi: pulsa F12 (o Ctrl+Shift+I) y ve a la pestaña Red/Network. En Mac con Safari: activa "Mostrar menú Desarrollo" en Ajustes → Avanzado, luego Desarrollo → Mostrar inspector web → Red. En Android: usa Kiwi o Lemur (navegadores con DevTools en pantalla: menú ⋮ → Herramientas para desarrolladores).',
    h3_t: 'Copia la petición que te interesa', h3_d: 'Recarga la página con la pestaña Red abierta (si no, la lista sale vacía), activa el filtro Fetch/XHR para ver solo llamadas de datos, haz clic derecho sobre una → Copiar → Copiar como cURL (bash). Pégalo aquí con toque largo → Pegar. ¿Quieres todo el flujo de la página de una vez? Clic derecho → Guardar todo como HAR y súbelo en la pestaña HAR.',
    h4_t: 'Importa, cura y genera', h4_d: 'Pega el cURL, dale a Importar, marca las llamadas que quieras y elige tu lenguaje. Obtendrás un cliente saneado: las credenciales se leen de variables de entorno, nunca se incrustan.',
    h5_t: '¿Por qué es mejor que un scraper?', h5_d: 'Un scraper lee el diseño de la página y se rompe si cambian un botón. Este cliente usa la misma API que usa la propia web: aunque la rediseñen por completo, tu código sigue funcionando.',
    toast_imported: n => `Importadas ${n} llamadas. Ve a Curar.`,
    toast_parse_err: 'No se pudo interpretar la entrada. Revisa el formato.',
    toast_too_big: 'La entrada es demasiado grande para procesarla en el móvil. Exporta un HAR más pequeño o importa por partes.',
    toast_update: 'Hay una versión nueva de rae-web.', btn_update: 'Actualizar',
    toast_saved: 'Proyecto guardado.',
    toast_save_err: 'No se pudo guardar el proyecto (¿almacenamiento lleno?). Libera espacio y prueba de nuevo.',
    toast_copied: 'Copiado al portapapeles.',
    toast_downloaded: 'Descarga iniciada.',
    toast_need_calls: 'Primero importa llamadas (paso 1).',
    toast_need_sel: 'Marca al menos una llamada en Curar.',
    toast_cleared: 'Todo limpio.',
    toast_lang: 'Idioma cambiado.',
    empty_calls: 'Todavía no hay llamadas. Importa un cURL o un HAR.',
    empty_saved: 'Sin proyectos guardados todavía.',
    saved_on: 'Creado', saved_calls: 'llamadas',
    confirm_clear: '¿Borrar todas las llamadas del proyecto actual?',
    confirm_delete_all: '¿Borrar TODOS los proyectos guardados? Esta acción no se puede deshacer.',
    confirm_delete_proj: '¿Borrar este proyecto?',
    filter_api: '/api/|/v[0-9]|/graphql|json',
  },
  en: {
    app_sub: 'API from any website · manual mode',
    tab_curl: 'cURL', tab_har: 'HAR',
    cap1_title: 'Get the traffic', cap1_hint: 'Paste a DevTools cURL command or a HAR file',
    curl_label: 'cURL command (Copy as cURL from DevTools)',
    har_label: 'HAR file (JSON exported from the browser)',
    btn_import: 'Import', btn_demo: 'Try an example', btn_load_har: 'Load HAR',
    btn_paste_har: 'Paste HAR text',
    proj_title: 'Project', proj_hint: 'Name and traffic source',
    proj_name: 'Project name', btn_save: 'Save project', btn_clear: 'Clear all',
    cur_title: 'Curate the traffic', cur_hint: 'Choose which calls become functions in your client',
    cur_filter_ph: 'Filter by text…', btn_all: 'All', btn_none: 'None', btn_api_only: 'API only',
    hosts_title: 'Domains in the traffic',
    hosts_hint: 'Websites hide requests in iframes or external servers: if a domain serves data you see on the page, check its calls too — rae generates one function per domain and each one targets its real server.',
    host_badge: host => `other domain: ${host}`,
    toast_api_other_hosts: (n, hosts) => `API only checked ${n} calls, but ${hosts} from other domains (iframes/external servers) do NOT match the filter. If the site plays content (video, chapters) from other domains, check those calls too: the generated client will target each real server.`,
    toast_api_single_host: 'API only applied. All traffic is from the same domain.',
    gen_title: 'Generate the client', gen_hint: 'Pick a language and download the code',
    gen_lang: 'Output language', btn_gen: 'Generate code',
    out_title: 'Result', out_hint: 'Copy or download your files',
    btn_copy: 'Copy', btn_download: 'Download', btn_zip: 'Download ZIP',
    saved_title: 'Saved projects', saved_hint: 'Stored on your device (localStorage)',
    btn_export_all: 'Export all (JSON)', btn_delete_all: 'Delete all',
    help_title: 'How to use rae-web', help_hint: 'From website to API client in 4 steps, no advanced skills needed',
    nav_cap: 'Import', nav_cur: 'Curate', nav_gen: 'Generate', nav_saved: 'Saved',
    modal_help_t: 'Quick start', modal_help_s: 'From website to API client without advanced skills',
    m1_t: 'Copy as cURL', m1_d: 'On PC: F12 → Network → right-click the request → Copy → Copy as cURL (bash). On Android: Kiwi or Lemur bring DevTools to your phone.',
    m2_t: 'Paste and import', m2_d: 'Import screen → cURL → long-press to paste → Import. You will see the call broken down.',
    m3_t: 'Curate', m3_d: 'Check the calls you want as functions. Name them.',
    m4_t: 'Generate and download', m4_d: 'Pick a language (Python, JS, Go…) and download your client or the full ZIP.',
    btn_got_it: 'Got it',
    h1_t: 'Open the website you want', h1_d: 'Go to the page you want to turn into an API, in the browser you usually use.',
    h2_t: 'Open the developer tools (DevTools)', h2_d: 'On PC with Chrome, Brave, Edge or Vivaldi: press F12 (or Ctrl+Shift+I) and open the Network tab. On Mac with Safari: enable "Show Develop menu" in Settings → Advanced, then Develop → Show Web Inspector → Network. On Android: use Kiwi or Lemur (browsers with on-screen DevTools: menu ⋮ → Developer tools).',
    h3_t: 'Copy the request you want', h3_d: 'Reload the page with the Network tab open (otherwise the list is empty), enable the Fetch/XHR filter to see only data calls, right-click one → Copy → Copy as cURL (bash). Long-press here to paste. Want the whole page flow at once? Right-click → Save all as HAR and upload it in the HAR tab.',
    h4_t: 'Import, curate and generate', h4_d: 'Paste the cURL, hit Import, check the calls you want and pick your language. You get a sanitized client: credentials are read from environment variables, never embedded.',
    h5_t: 'Why is it better than a scraper?', h5_d: 'A scraper reads the page design and breaks when a button changes. This client uses the same API the website itself uses: even after a full redesign, your code keeps working.',
    toast_imported: n => `Imported ${n} calls. Go to Curate.`,
    toast_parse_err: 'Could not parse the input. Check the format.',
    toast_too_big: 'The input is too large to process on this phone. Export a smaller HAR or import it in parts.',
    toast_update: 'A new version of rae-web is available.', btn_update: 'Update',
    toast_saved: 'Project saved.',
    toast_save_err: 'Could not save the project (storage full?). Free up space and try again.',
    toast_copied: 'Copied to clipboard.',
    toast_downloaded: 'Download started.',
    toast_need_calls: 'Import some calls first (step 1).',
    toast_need_sel: 'Check at least one call in Curate.',
    toast_cleared: 'All clear.',
    toast_lang: 'Language switched.',
    empty_calls: 'No calls yet. Import a cURL or a HAR.',
    empty_saved: 'No saved projects yet.',
    saved_on: 'Created', saved_calls: 'calls',
    confirm_clear: 'Delete all calls of the current project?',
    confirm_delete_all: 'Delete ALL saved projects? This cannot be undone.',
    confirm_delete_proj: 'Delete this project?',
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
    // U-2: siempre un indicador de la pantalla actual, no solo en Generar
    b.classList.toggle('active', b.dataset.nav === screen);
    if (b.dataset.nav === screen) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (screen === 'curate') renderCalls();
  if (screen === 'saved') renderSaved();
  window.scrollTo({ top: 0 });
}

/* ------------------------------------------------------------------ */
/* Importación                                                         */
/* ------------------------------------------------------------------ */

const MAX_INPUT_CHARS = 20_000_000; // ~20 MB de texto: más que eso congela el móvil

function tooBig(text) {
  if (typeof text === 'string' && text.length > MAX_INPUT_CHARS) {
    toast(t('toast_too_big'), 'err');
    return true;
  }
  return false;
}

function importResult(res) {
  if (!res.calls.length) {
    // error concreto del parser (ya saneado), no un genérico que no ayuda
    const detail = (res.errors || []).find(Boolean);
    toast(detail ? String(detail).slice(0, 180) : t('toast_parse_err'), 'err');
    (res.errors || []).forEach(e => console.warn('[rae]', e));
    return;
  }
  if (res.errors.length) {
    // éxito parcial (p. ej. varios cURL y uno roto): se importa lo bueno
    toast(String(res.errors[0]).slice(0, 180), 'warn');
    res.errors.forEach(e => console.warn('[rae]', e));
  }
  for (const w of res.warnings || []) console.info('[rae]', w);
  // A-1: hidratar TODO a HttpCall en este único punto (cURL/HAR/servidor).
  // Las llamadas del servidor llegan como objetos planos: sin hidratar,
  // saveProject lanza "c.toJSON is not a function" y los generadores
  // producen funciones "item"/"item_2".
  const calls = res.calls.map(c => (c instanceof HttpCall ? c : new HttpCall(c)));
  state.project.calls = state.project.calls.concat(calls);
  if (!state.project.name) {
    try { state.project.name = new URL(calls[0].url).hostname; } catch { state.project.name = 'Mi API'; }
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

/** R9: dominios presentes en el tráfico (iframes/CDN/external). */
function hostCounts() {
  const counts = new Map();
  for (const c of state.project.calls) {
    try { const h = new URL(c.url).host; counts.set(h, (counts.get(h) || 0) + 1); } catch {}
  }
  return counts;
}

/** R9: chips por dominio con conteo; pulsar uno selecciona SOLO ese dominio. */
function renderHostsPanel() {
  const panel = $('#hosts-panel');
  if (!panel) return;
  const counts = hostCounts();
  if (counts.size < 2) { panel.hidden = true; return; } // un solo dominio: nada que avisar
  panel.hidden = false;
  const chips = $('#hosts-chips');
  chips.innerHTML = '';
  for (const [h, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    const b = document.createElement('button');
    b.className = 'host-chip' + (state.project.calls.some(c => c.selected && (() => { try { return new URL(c.url).host === h; } catch { return false; } })()) ? ' on' : '');
    b.innerHTML = `${escapeHtml(h)}<span class="n">${n}</span>`;
    b.title = state.lang === 'es' ? 'Marcar solo las llamadas de este dominio' : 'Check only this domain\'s calls';
    b.addEventListener('click', () => {
      state.project.calls.forEach(c => {
        try { c.selected = new URL(c.url).host === h; } catch { c.selected = false; }
      });
      renderCalls();
    });
    chips.appendChild(b);
  }
}

function renderCalls() {
  const list = $('#calls-list');
  const filter = ($('#call-filter').value || '').toLowerCase();
  const apiRe = callFilterRe();
  list.innerHTML = '';
  renderHostsPanel();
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
    // R9: badge de dominio en las llamadas de OTRO host (iframes/CDN)
    let hostBadge = '';
    try {
      const h = new URL(c.url).host;
      const dom = [...hostCounts().entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (dom && h !== dom) hostBadge = `<span class="call-host-badge">${escapeHtml(t('host_badge')(h))}</span>`;
    } catch {}
    item.innerHTML = `
      <div class="call-row">
        <div class="call-check">${c.selected ? '✓' : ''}</div>
        <span class="method ${mClass}">${escapeHtml(c.method)}</span>
        <span class="call-path">${escapeHtml(c.path)}</span>${hostBadge}
        <span class="call-status ${scClass}">${escapeHtml(c.status ?? '?')}</span>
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
    let selBeforeTap = c.selected;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.name-input')) return;
      const now = Date.now();
      if (now - lastTap < 350) {
        // doble tap: abrir/cerrar detalle. U-5: se RESTAURA la selección
        // previa al primer tap (antes alternaba 2 veces y un re-render a
        // medias dejaba la llamada desmarcada sin querer).
        c.selected = selBeforeTap;
        item.classList.toggle('sel', c.selected);
        item.querySelector('.call-check').textContent = c.selected ? '✓' : '';
        const d = item.querySelector('.call-detail');
        d.classList.toggle('open');
        lastTap = 0;
        return;
      }
      lastTap = now;
      selBeforeTap = c.selected;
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
  // U-6: sin elección previa, Python queda marcado desde el principio
  if (!state.currentLangId) state.currentLangId = 'python';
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
  // L-9: QuotaExceededError (storage lleno / modo privado) sin capturar
  // perdía el proyecto en silencio; ahora se avisa y se devuelve false.
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list));
    return true;
  } catch (e) {
    console.error('[rae] no se pudo guardar en localStorage:', e);
    toast(t('toast_save_err'), 'err');
    return false;
  }
}

function saveProject() {
  if (!state.project.calls.length) { toast(t('toast_need_calls'), 'err'); return; }
  state.project.name = $('#project-name').value || state.project.name || 'Mi API';
  // U-9: baseUrl calculado al guardar para distinguir proyectos con el
  // mismo nombre (antes la línea de info en Guardados quedaba vacía)
  if (!state.project.baseUrl) state.project.baseUrl = state.project.guessBaseUrl();
  const list = loadProjects();
  const idx = list.findIndex(p => p.id === state.project.id);
  const data = state.project.toJSON();
  if (idx >= 0) list[idx] = data; else list.push(data);
  if (!saveProjects(list)) return;   // L-9: sin guardar, no seguir como éxito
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
        <div class="info">${escapeHtml(p.baseUrl || '')} · ${escapeHtml(p.calls?.length || 0)} ${t('saved_calls')} · ${new Date(p.createdAt).toLocaleString()}</div>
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
/* Eventos                                                             */
/* ------------------------------------------------------------------ */

function bindEvents() {
  // tabs
  $$('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.tab').forEach(x => { x.classList.remove('active'); x.setAttribute('aria-selected', 'false'); });
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');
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
    if (tooBig(text)) return;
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
    if (f.size > MAX_INPUT_CHARS) { toast(t('toast_too_big'), 'err'); return; }
    const reader = new FileReader();
    reader.onload = () => importResult(parseHar(reader.result));
    reader.readAsText(f);
  });
  $('#btn-paste-har').addEventListener('click', () => {
    $('#har-text').hidden = false;
    $('#har-paste-row').hidden = false;
  });
  $('#btn-import-har-text').addEventListener('click', () => {
    if (tooBig($('#har-text').value)) return;
    importResult(parseHar($('#har-text').value));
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
    // R9: el filtro Solo API no ve las peticiones que la web hace desde OTROS
    // dominios (iframes, servidores de medios): avisar en vez de descartarlas
    // en silencio — el usuario decide si marcarlas también.
    const outCalls = state.project.calls.filter(c => !c.selected);
    if (outCalls.length) {
      const outHosts = new Set();
      for (const c of outCalls) { try { outHosts.add(new URL(c.url).host); } catch {} }
      toast(t('toast_api_other_hosts')(state.project.calls.filter(c => c.selected).length, [...outHosts].join(', ')), 'warn');
    } else {
      toast(t('toast_api_single_host'), 'ok');
    }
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
  localStorage.removeItem('rae-server'); // migración: captura por servidor retirada
  applyI18n();
  bindEvents();
  renderLangChips();
  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let updateShown = false;
    const showUpdate = () => {
      // Sin este aviso, la PWA abierta seguía con assets viejos en memoria
      // aunque el servidor ya sirviera la versión nueva (confusión real).
      if (!hadController || updateShown) return;
      updateShown = true;
      const el = document.createElement('div');
      el.className = 'toast ok';
      el.textContent = `${t('toast_update')} `;
      const btn = document.createElement('button');
      btn.className = 'btn small primary';
      btn.textContent = t('btn_update');
      btn.addEventListener('click', () => location.reload());
      el.appendChild(btn);
      $('#toasts').appendChild(el);
    };
    navigator.serviceWorker.addEventListener('controllerchange', showUpdate);
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed') showUpdate();
        });
      });
    }).catch(() => {});
  }
}

init();

// Regenera el proyecto equivalente al ZIP "Sin_nombre (1)" (16 operaciones)
// y compila con tsc --strict. Los cuerpos de las 4 ops sin SHAPE en el ZIP
// ({}) aquí se reproducen para validar el fix del bloqueante.
const { Project, HttpCall } = await import(new URL('../docs/js/core/model.js', import.meta.url).href);
const WORKDIR = process.argv[2];
const cg = await import(new URL('../docs/js/core/codegen.js', import.meta.url).href);
const fs = await import('node:fs');

const base = 'https://visors.lectortmo.online';
const listShape = JSON.stringify({ data: [{ id: 1, slug: 's', title: 'T', cover: 'u', type: 'manga', synopsis: 'x', status: 'ongoing', views: 1, views_today: 1, views_week: 1, views_month: 1, total_chapters: 1, last_updated: 'd', adult: false, genres: [{ id: 1, name: 'Drama' }] }], links: { first: 'f', last: 'l', next: 'n' }, meta: { current_page: 1, from: 1, last_page: 3, links: [{ label: '&laquo; Anterior', active: false }], path: 'p', per_page: 14, to: 14, total: 37 } });
const chapterShape = JSON.stringify({ data: [{ id: 1, slug: 'c', title: 'Cap 1', number: 1, size: 3.2, created_at: 'd', manga_slug: 's', manga_title: 'T', manga_cover: 'u' }], links: { first: 'f' }, meta: { current_page: 1, total: 37 } });
const detailShape = JSON.stringify({ data: [{ id: 1, slug: 'la-historia-de-un-villano-boys-love', title: 'T', cover: 'u', type: 'manga', synopsis: 's', status: 'ongoing', views: 1, views_today: 1, views_week: 1, views_month: 1, total_chapters: 24, last_updated: 'd', adult: true, genres: [{ id: 1, name: 'Yaoi' }], user_list: null }] });
const reviewShape = JSON.stringify({ data: [{ id: 1, user: 'u', text: 'bueno', score: 4 }], meta: { current_page: 1, total: 1 } });
const listStatsShape = JSON.stringify({ score: 4.33, users: 125, lists: { reading: 50, completed: 30, on_hold: 3, dropped: 2, plan_to_read: 40 } });
const reportShape = JSON.stringify({ success: true, message: 'ok' });
const EMPTY = JSON.stringify({});

const mk = (method, path, q, resp, body = null, st = null) => new HttpCall({
  method, url: base + path + (q ? '?' + Object.entries(q).map(([k, v]) => k + '=' + v).join('&') : ''),
  query: q || {}, status: resp ? (st || 200) : 204, mimeType: resp ? 'application/json' : null,
  responseBody: resp, requestBody: body, requestBodyType: body ? 'json' : null,
});

const calls = [];
// 1. GET /api/mangas (variantes order/per_page/lang/genre)
const orders = ['new', 'views', 'views_today', 'views_week', 'views_month'];
const perPages = ['12', '14', '24', '30'];
for (let i = 0; i < 12; i++) calls.push(mk('GET', '/api/mangas', { order: orders[i % 5], per_page: perPages[i % 4], lang: 'es' }, listShape));
// 2. GET /api/chapters/latest
for (let i = 1; i <= 5; i++) calls.push(mk('GET', '/api/chapters/latest', { lang: 'es', type: 'manga', page: String((i % 3) + 1) }, chapterShape));
// 3. GET /api/ranking
for (let i = 0; i < 6; i++) calls.push(mk('GET', '/api/ranking', { type: 'manga', lang: 'es', page: String((i % 4) + 1) }, detailShape));
// 4. GET /api/genres
for (let i = 0; i < 3; i++) calls.push(mk('GET', '/api/genres', { lang: 'es' }, JSON.stringify({ data: [{ id: 1, name: 'Drama', slug: 'drama', count: 100 }] })));
// 5. GET /api/chapters/{chapter} — slug de capítulo
calls.push(mk('GET', '/api/chapters/la-historia-de-un-villano-boys-love-capitulo-1', {}, chapterShape));
// 6. GET /api/mangas/nova… (subsección fija "nova": endpoint nuevo del ZIP)
calls.push(mk('GET', '/api/mangas/nova', { lang: 'es' }, listShape));
calls.push(mk('GET', '/api/mangas/nova/reviews', { page: '1' }, reviewShape));
calls.push(mk('GET', '/api/mangas/nova/read-chapters', {}, EMPTY));      // cuerpo {} → bloqueante
calls.push(mk('GET', '/api/mangas/nova/reactions', {}, EMPTY));          // cuerpo {} → bloqueante
calls.push(mk('GET', '/api/mangas/nova/list-stats', {}, listStatsShape));
// 7. GET /api/mangas/{manga}… (3 slugs reales del ZIP)
for (const slug of ['la-historia-de-un-villano-boys-love', 'consorte-genio-del-veneno-novela', 'pure-pure-devil-akumyon-san']) {
  calls.push(mk('GET', '/api/mangas/' + slug, {}, detailShape));
  calls.push(mk('GET', '/api/mangas/' + slug + '/reviews', { page: '1' }, reviewShape));
  calls.push(mk('GET', '/api/mangas/' + slug + '/read-chapters', {}, EMPTY));  // cuerpo {} → bloqueante
  calls.push(mk('GET', '/api/mangas/' + slug + '/reactions', {}, EMPTY));      // cuerpo {} → bloqueante
  calls.push(mk('GET', '/api/mangas/' + slug + '/list-stats', {}, listStatsShape));
  calls.push(mk('GET', '/api/mangas/' + slug + '/comments', { page: '1' }, EMPTY)); // cuerpo {} → bloqueante
}
// 8. POST /api/views (7 slugs)
for (const slug of ['la-historia-de-un-villano-boys-love', 'consorte-genio-del-veneno-novela', 'a', 'b', 'c', 'd', 'e'])
  calls.push(mk('POST', '/api/views', null, null, JSON.stringify({ type: 'manga', slug })));
// 9. POST /api/{api}/public (chapter-reports)
calls.push(mk('POST', '/api/chapter-reports/public', null, reportShape, JSON.stringify({ chapter_slug: 'mi-benefactor-no-es-un-buen-escritor-capitulo-1-xcfg', type: 'images', auto: true })));

// R10: escritura a host EXTERNO (patrón iframes/gymnite) para los pasos 17/17b
calls.push(new HttpCall({
  method: 'POST', url: 'https://external-demo.dev/gd/1', query: { md: 'tok', fc: 'f' },
  status: 200, mimeType: 'application/json', responseBody: EMPTY,
  requestBody: JSON.stringify({ a: 1 }), requestBodyType: 'json',
}));

const p = new Project({ name: 'LectorTMO', calls });
fs.mkdirSync(WORKDIR, { recursive: true });
const files = cg.GENERATORS.typescript.gen(p);
for (const f of files) fs.writeFileSync(WORKDIR + '/' + f.name, f.content);
const code = files[0].content;
const ifaces = (code.match(/export (interface|type) \w+Response/g) || []).length;



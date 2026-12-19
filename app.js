/* ======================================================================
   iurtyt.github.io — SPA
   Все данные — публичные JSON из raw.githubusercontent.com.
   Запись — только через GitHub Actions (workflow_dispatch).
   ====================================================================== */

const CFG = {
  RAW:   'https://raw.githubusercontent.com/iurtyt/iurtyt.github.io/main/',
  API:   'https://api.github.com/repos/iurtyt/iurtyt.github.io/',
  OWNER: 'iurtyt',
  REPO:  'iurtyt.github.io'
};

/* ---------- утилиты ---------- */
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function getDeviceId() {
  let id = localStorage.getItem('device_id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : 'dev_' + Math.random().toString(36).slice(2);
    localStorage.setItem('device_id', id);
  }
  return id;
}

function getDispatchToken() { return localStorage.getItem('gh_dispatch_token') || ''; }
function setDispatchToken(t) { localStorage.setItem('gh_dispatch_token', t || ''); }
function getSession() { try { return JSON.parse(localStorage.getItem('admin_session') || 'null'); } catch { return null; } }
function setSession(s) { localStorage.setItem('admin_session', JSON.stringify(s)); }
function clearSession() { localStorage.removeItem('admin_session'); }

/* ---------- чтение данных ---------- */
async function fetchData(path) {
  const res = await fetch(CFG.RAW + path + '?t=' + Date.now(), { cache: 'no-store' });
  if (!res.ok) return null;
  return res.json();
}

async function fetchFresh(path) {
  const token = getDispatchToken();
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  const res = await fetch(CFG.API + 'contents/' + path + '?ref=main&t=' + Date.now(), { headers, cache: 'no-store' });
  if (!res.ok) return null;
  const data = await res.json();
  try {
    const binary = atob(data.content.replace(/\s/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch { return null; }
}

/* ---------- вызов workflow ---------- */
async function dispatchWorkflow(action, payload, sessionToken) {
  const token = getDispatchToken();
  if (!token) throw new Error('Не задан dispatch-токен (задайте в админке → Настройки)');
  const request_id = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const body = {
    ref: 'main',
    inputs: {
      action,
      payload: JSON.stringify({ ...payload, request_id, device_id: getDeviceId() }),
      session_token: sessionToken || (getSession()?.token || '')
    }
  };
  const res = await fetch(CFG.API + 'actions/workflows/admin.yml/dispatches', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error('Не удалось запустить workflow (' + res.status + ')');
  return request_id;
}

async function waitForResult(requestId, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(1000);
    const r = await fetchFresh('data/last_action.json');
    if (r && r.request_id === requestId) return r;
  }
  throw new Error('Таймаут ожидания результата workflow');
}
/* ---------- батчинг просмотров ---------- */
const VIEW_BATCH_KEY = 'view_batch';
let viewTimer = null;

function queueView(section, id) {
  const key = section + ':' + id;
  const batch = JSON.parse(localStorage.getItem(VIEW_BATCH_KEY) || '{}');
  batch[key] = (batch[key] || 0) + 1;
  localStorage.setItem(VIEW_BATCH_KEY, JSON.stringify(batch));
  if (!viewTimer) viewTimer = setTimeout(flushViews, 15000);
}

async function flushViews() {
  clearTimeout(viewTimer); viewTimer = null;
  const batch = JSON.parse(localStorage.getItem(VIEW_BATCH_KEY) || '{}');
  const entries = Object.entries(batch);
  if (!entries.length) return;
  localStorage.removeItem(VIEW_BATCH_KEY);

  const events = entries.map(([k, n]) => {
    const [section, id] = k.split(':');
    return { section, id, count: n };
  });

  try {
    await dispatchWorkflow('view_batch', { events });
  } catch (e) {
    const cur = JSON.parse(localStorage.getItem(VIEW_BATCH_KEY) || '{}');
    entries.forEach(([k, n]) => cur[k] = (cur[k] || 0) + n);
    localStorage.setItem(VIEW_BATCH_KEY, JSON.stringify(cur));
  }
}

window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushViews();
});

/* ======================================================================
   Роутер
   ====================================================================== */
const routes = [
  { re: /^\/?$/,                    render: () => renderHome() },
  { re: /^\/blog$/,                 render: () => renderBlogList() },
  { re: /^\/blog\/([^/]+)$/,        render: (m) => renderBlogPost(m[1]) },
  { re: /^\/rent$/,                 render: () => renderRentList() },
  { re: /^\/rent\/([^/]+)$/,        render: (m) => renderRentObject(m[1]) },
  { re: /^\/services$/,             render: () => renderServices() },
  { re: /^\/shop$/,                 render: () => renderShop() },
  { re: /^\/status$/,               render: () => renderStatus() },
  { re: /^\/privacy$/,              render: () => renderPrivacy() },
  { re: /^\/reset$/,                render: () => renderReset() },
  { re: /^\/admin$/,                render: () => renderAdmin() }
];

async function router() {
  const path = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const root = document.getElementById('app');
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) {
      try {
        const html = await r.render(m);
        root.innerHTML = html;
        window.scrollTo(0, 0);
        // делегирование
        bindDynamicEvents();
        return;
      } catch (e) {
        console.error(e);
        root.innerHTML = `<div class="page page-neutral"><div class="container"><h1>Ошибка</h1><p>${esc(e.message)}</p></div></div>`;
        return;
      }
    }
  }
  root.innerHTML = `<div class="page page-neutral"><div class="container"><h1>404</h1><p>Страница не найдена. <a href="#/">На главную</a></p></div></div>`;
}

/* ---------- шапка ---------- */
function topbar() {
  const path = (location.hash.replace(/^#/, '') || '/');
  const link = (href, text) => `<a href="#${href}" class="${path.startsWith(href) && href !== '/' ? 'active' : ''}">${text}</a>`;
  return `
  <header class="topbar">
    <div class="logo" id="logo-btn" title="iurtyt">iurtyt</div>
    <nav class="menu">
      ${link('/blog', 'Блог')}
      ${link('/rent', 'Аренда')}
      ${link('/services', 'Услуги')}
      ${link('/shop', 'Продаю')}
      ${link('/status', 'Статус')}
    </nav>
  </header>`;
}

/* ======================================================================
   ПУБЛИЧНЫЕ РАЗДЕЛЫ
   ====================================================================== */

async function renderHome() {
  return `<div class="page page-neutral"><div class="container">
    ${topbar()}
    <div class="card">
      <h1>Добро пожаловать</h1>
      <p>Четыре раздела: <a href="#/blog">Блог</a>, <a href="#/rent">Аренда</a>, <a href="#/services">Услуги</a>, <a href="#/shop">Продаю</a>.</p>
      <p class="hint">Проверка статуса заявки — <a href="#/status">/status</a>. Политика — <a href="#/privacy">/privacy</a>.</p>
    </div>
  </div></div>`;
}

/* ----- БЛОГ ----- */
async function renderBlogList() {
  const posts = (await fetchData('data/posts.json')) || [];
  const cards = posts.map(p => `
    <div class="card">
      ${p.cover_url ? `<img class="thumb" src="${esc(p.cover_url)}" alt="">` : ''}
      <h3><a href="#/blog/${esc(p.id)}">${esc(p.title)}</a></h3>
      <div class="meta">${esc(p.date || '')} · ${esc(p.author || '')} · просмотров: ${p.view_count || 0}</div>
      <p>${esc((p.body || '').slice(0, 180))}${(p.body || '').length > 180 ? '…' : ''}</p>
    </div>`).join('');
  return `<div class="page page-blog"><div class="container">
    ${topbar()}
    <h1>Профессиональный блог</h1>
    <div class="grid">${cards || '<p class="hint">Пока пусто.</p>'}</div>
  </div></div>`;
}

async function renderBlogPost(id) {
  const posts = (await fetchData('data/posts.json')) || [];
  const p = posts.find(x => String(x.id) === String(id));
  if (!p) return `<div class="page page-blog"><div class="container">${topbar()}<p>Пост не найден.</p></div></div>`;
  const files = (await fetchData('data/files.json')) || [];
  const pfiles = files.filter(f => f.section === 'blog' && String(f.record_id) === String(id));

  // отправляем событие view (не блокируем)
  dispatchWorkflow('view', { section: 'blog', id: p.id }).catch(() => {});

  const subscribed = localStorage.getItem('sub_blog') === '1';
  return `<div class="page page-blog"><div class="container">
    ${topbar()}
    <h1>${esc(p.title)}</h1>
    <p class="meta">${esc(p.date || '')} · ${esc(p.author || '')} · просмотров: ${p.view_count || 0}</p>
    ${p.cover_url ? `<img class="thumb" src="${esc(p.cover_url)}" alt="">` : ''}
    <div class="card"><p>${esc(p.body || '').replace(/\n/g, '<br>')}</p></div>
    <div class="card">
      <b>Подписчики блога:</b> <span id="subcount">${p.subscriber_count || 0}</span>
      <button id="sub-btn" class="primary" ${subscribed ? 'disabled' : ''}>${subscribed ? 'Вы подписаны' : 'Подписаться'}</button>
    </div>
    ${pfiles.length ? `<div class="card"><b>Файлы:</b><ul>${pfiles.map(f => `
      <li><a href="${esc(f.file_url)}" download data-file-id="${esc(f.id)}">${esc(f.file_url.split('/').pop())}</a></li>`).join('')}</ul></div>` : ''}
  </div></div>`;
}

/* ----- АРЕНДА ----- */
async function renderRentList() {
  const objects = (await fetchData('data/objects.json')) || [];
  const active = objects.filter(o => o.active !== false);
  const cards = active.map(o => `
    <div class="card">
      ${(o.gallery_urls && o.gallery_urls[0]) ? `<img class="thumb" src="${esc(o.gallery_urls[0])}" alt="">` : ''}
      <h3><a href="#/rent/${esc(o.id)}">${esc(o.name)}</a></h3>
      <div class="meta">${o.price_per_night ?? '—'} ₽/сутки · ${o.area ?? '—'} м² · ${o.rooms ?? '—'} комн.</div>
      <p>${esc((o.description || '').slice(0, 150))}…</p>
    </div>`).join('');
  return `<div class="page page-rent"><div class="container">
    ${topbar()}
    <h1>Посуточная аренда жилья</h1>
    <p class="hint">Минимум 4 суток.</p>
    <div class="grid">${cards || '<p class="hint">Нет объектов.</p>'}</div>
  </div></div>`;
}

function nextDays(n) {
  const out = [];
  const now = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

async function renderRentObject(id) {
  const objects = (await fetchData('data/objects.json')) || [];
  const o = objects.find(x => String(x.id) === String(id));
  if (!o) return `<div class="page page-rent"><div class="container">${topbar()}<p>Не найдено.</p></div></div>`;
  const avail = (await fetchData('data/availability.json')) || [];
  const occupied = new Set(avail.filter(a => String(a.object_id) === String(id) && a.status === 'booked').map(a => a.date));

  dispatchWorkflow('view', { section: 'rent', id: o.id }).catch(() => {});

  // календарь на 60 дней
  const days = nextDays(60);
  const calDays = days.map(d => {
    const bk = occupied.has(d);
    return `<div class="d ${bk ? 'booked' : ''}" data-date="${d}">${d.slice(8)}</div>`;
  }).join('');

  return `<div class="page page-rent"><div class="container">
    ${topbar()}
    <h1>${esc(o.name)}</h1>
    <div class="card">
      <div class="meta">${o.price_per_night} ₽/сутки · ${o.area || '—'} м² · ${o.rooms || '—'} комн. · спальных мест: ${o.beds || '—'}</div>
      <p>${esc(o.description || '')}</p>
      <p><b>Мебель:</b> ${(o.furniture || []).join(', ') || '—'}</p>
      <p><b>Техника:</b> ${(o.appliances || []).join(', ') || '—'}</p>
      ${(o.gallery_urls || []).map(u => `<img class="thumb" src="${esc(u)}">`).join('')}
    </div>
    <div class="card">
      <h2>Календарь занятости</h2>
      <div class="cal">
        ${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(x => `<div class="d head">${x}</div>`).join('')}
        ${calDays}
      </div>
      <div class="row mt">
        <div><label>Заезд</label><input type="date" id="ci"></div>
        <div><label>Выезд</label><input type="date" id="co"></div>
      </div>
      <div id="rent-sum" class="hint mt"></div>
      <div class="row mt">
        <div><label>Имя</label><input id="r_name"></div>
        <div><label>Телефон</label><input id="r_phone"></div>
        <div><label>Почта</label><input id="r_email" type="email"></div>
      </div>
      <label><input type="checkbox" id="r_pdn"> Согласен на обработку ПДн (<a href="#/privacy">политика</a>)</label>
      <button id="r_book" class="primary">Забронировать</button>
      <div id="r_result" class="hint mt"></div>
    </div>
  </div></div>`;
}

/* ----- УСЛУГИ ----- */
async function renderServices() {
  const services = (await fetchData('data/services.json')) || [];
  const active = services.filter(s => s.active !== false);
  const cards = active.map(s => `
    <div class="card">
      <h3>${esc(s.name)}</h3>
      <div class="meta">${s.price} ₽ · ${esc(s.duration || '')}</div>
      <p>${esc(s.description || '')}</p>
      <button class="primary svc-book" data-id="${esc(s.id)}">Записаться</button>
    </div>`).join('');
  return `<div class="page page-services"><div class="container">
    ${topbar()}
    <h1>Услуги</h1>
    <div class="grid">${cards || '<p class="hint">Пока нет услуг.</p>'}</div>
    <div id="svc-form"></div>
  </div></div>`;
}

/* ----- ПРОДАЮ ----- */
async function renderShop() {
  const products = (await fetchData('data/products.json')) || [];
  const active = products.filter(p => p.active !== false && p.stock > 0);
  const cards = active.map(p => `
    <div class="card">
      ${p.photo_url ? `<img class="thumb" src="${esc(p.photo_url)}" alt="">` : ''}
      <h3>${esc(p.name)}</h3>
      <div class="meta">${p.price} ₽ · просмотров: ${p.view_count || 0}</div>
      <p>${esc(p.description || '')}</p>
      <button class="primary buy-btn" data-id="${esc(p.id)}">Купить</button>
    </div>`).join('');
  return `<div class="page page-shop"><div class="container">
    ${topbar()}
    <h1>Продаю</h1>
    <div class="grid">${cards || '<p class="hint">Нет товаров в наличии.</p>'}</div>
    <div id="shop-form"></div>
  </div></div>`;
}

/* ----- /status ----- */
async function renderStatus() {
  const code = new URLSearchParams(location.hash.split('?')[1] || '').get('code') || '';
  return `<div class="page page-neutral"><div class="container">
    ${topbar()}
    <h1>Проверка статуса заявки</h1>
    <div class="card">
      <label>Код заявки (8 символов)</label>
      <input id="st_code" value="${esc(code)}" maxlength="8">
      <button id="st_check" class="primary mt">Проверить</button>
      <div id="st_result" class="mt"></div>
    </div>
  </div></div>`;
}

async function checkStatus(code) {
  const result = document.getElementById('st_result');
  result.innerHTML = '<em>Проверяем…</em>';
  try {
    const [bookings, appointments] = await Promise.all([
      fetchData('data/bookings.json'),
      fetchData('data/appointments.json')
    ]);
    const b = (bookings || []).find(x => x.code === code);
    const a = (appointments || []).find(x => x.code === code);
    const it = b || a;
    if (!it) { result.innerHTML = '<p>Заявка не найдена.</p>'; return; }
    result.innerHTML = `
      <div class="card">
        <p><b>Тип:</b> ${b ? 'Бронь аренды' : 'Запись на услугу'}</p>
        <p><b>Код:</b> ${esc(it.code)}</p>
        <p><b>Статус:</b> <span class="badge ${esc(it.status)}">${esc(it.status)}</span></p>
        <p><b>Создано:</b> ${esc(it.created_at || '')}</p>
        ${b ? `<p><b>Даты:</b> ${esc(b.check_in)} → ${esc(b.check_out)}</p>` : `<p><b>Дата/время:</b> ${esc(a.date_time)}</p>`}
      </div>`;
  } catch (e) { result.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

/* ----- /privacy ----- */
function renderPrivacy() {
  return `<div class="page page-neutral"><div class="container">
    ${topbar()}
    <h1>Политика конфиденциальности</h1>
    <div class="card">
      <p>Данные: имя, телефон, почта, даты. Цель — обработка заявки. Срок — до исполнения или удаления по запросу.</p>
      <p>Контакт: <a href="mailto:jijov@yandex.ru">jijov@yandex.ru</a>.</p>
      <p>Данные хранятся в репозитории GitHub (инфраструктура GitHub).</p>
    </div>
  </div></div>`;
}

/* ======================================================================
   АДМИН-ПАНЕЛЬ
   ====================================================================== */

function showLoginModal() {
  const root = document.getElementById('modal-root');
  if (!root) { alert('Не найден #modal-root'); return; }

  const hasToken = !!getDispatchToken();

  root.innerHTML = `
    <div class="modal-bg" id="login-bg">
      <div class="modal">
        <h2>Вход</h2>
        ${!hasToken ? `
          <label>Dispatch-токен GitHub (PAT: Actions — Read and write)</label>
          <input id="lg_token" type="password" placeholder="github_pat_...">
          <div class="hint" style="margin-bottom:8px">Сохранится в этом браузере.</div>
        ` : ''}
        <label>Email</label>
        <input id="lg_email" type="email" placeholder="jijov@yandex.ru">
        <label>Пароль</label>
        <input id="lg_pass" type="password" placeholder="пароль">
        <div class="actions">
          <button id="lg_forgot">Забыли пароль?</button>
          <button id="lg_cancel">Отмена</button>
          <button id="lg_go" class="primary">Войти</button>
        </div>
        <div class="error" id="lg_error"></div>
      </div>
    </div>`;

  const byId = (id) => document.getElementById(id);

  if (byId('lg_cancel')) byId('lg_cancel').onclick = () => { root.innerHTML = ''; };
  if (byId('login-bg')) byId('login-bg').onclick = (e) => {
    if (e.target.id === 'login-bg') root.innerHTML = '';
  };
  if (byId('lg_go')) byId('lg_go').onclick = doLogin;
  if (byId('lg_forgot')) byId('lg_forgot').onclick = () => {
    root.innerHTML = '';
    location.hash = '#/reset';
  };
  if (byId('lg_pass')) byId('lg_pass').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doLogin();
  });
}

async function doLogin() {
  const email = document.getElementById('lg_email').value.trim();
  const pass = document.getElementById('lg_pass').value;
  const err = document.getElementById('lg_error');
  err.textContent = '';

  const tokEl = document.getElementById('lg_token');
  if (tokEl) {
    const tok = tokEl.value.trim();
    if (!tok) { err.textContent = 'Вставьте Dispatch-токен GitHub'; return; }
    setDispatchToken(tok);
  }

  if (!email || !pass) { err.textContent = 'Заполните оба поля'; return; }

  try {
    const reqId = await dispatchWorkflow('login', { email, password: pass }, '');
    err.textContent = 'Проверяем…';
    const r = await waitForResult(reqId, 60000);

    if (r.error) { err.textContent = r.error; return; }
    if (!r.session_token) { err.textContent = 'Неверный email или пароль'; return; }

    setSession({ token: r.session_token, expires: r.session_expires });
    document.getElementById('modal-root').innerHTML = '';
    location.hash = '#/admin';
    router();
  } catch (e) {
    err.textContent = e.message;
  }
}

async function doLogin() {
  const email = $('#lg_email').value.trim();
  const pass = $('#lg_pass').value;
  const err = $('#lg_error');
  err.textContent = '';
  if (!email || !pass) { err.textContent = 'Заполните оба поля'; return; }
  try {
    const reqId = await dispatchWorkflow('login', { email, password: pass }, '');
    err.textContent = 'Проверяем…';
    const r = await waitForResult(reqId, 60000);
    if (r.error) { err.textContent = r.error; return; }
    if (!r.session_token) { err.textContent = 'Неверный email или пароль'; return; }
    setSession({ token: r.session_token, expires: r.session_expires });
    document.getElementById('modal-root').innerHTML = '';
    location.hash = '#/admin';
    router();
  } catch (e) { err.textContent = e.message; }
}

function renderReset() {
  return `<div class="page page-neutral"><div class="container">
    ${topbar()}
    <h1>Сброс пароля</h1>
    <div class="card">
      <label>Email администратора</label>
      <input id="rs_email" type="email">
      <button id="rs_go" class="primary mt">Отправить ссылку</button>
      <div id="rs_result" class="mt hint"></div>
    </div>
  </div></div>`;
}

async function doRequestReset() {
  const email = $('#rs_email').value.trim();
  const res = $('#rs_result');
  res.textContent = 'Отправляем…';
  try {
    const reqId = await dispatchWorkflow('request_reset', { email }, '');
    await waitForResult(reqId, 60000).catch(() => null);
    res.textContent = 'Если адрес зарегистрирован — письмо отправлено.';
  } catch (e) { res.textContent = e.message; }
}

async function renderAdmin() {
  const s = getSession();
  if (!s || !s.token) return `<div class="page page-admin"><div class="container">${topbar()}<p>Требуется вход. Нажмите Alt+B.</p></div></div>`;

  const posts = (await fetchData('data/posts.json')) || [];
  const objects = (await fetchData('data/objects.json')) || [];
  const services = (await fetchData('data/services.json')) || [];
  const products = (await fetchData('data/products.json')) || [];
  const bookings = (await fetchData('data/bookings.json')) || [];
  const appointments = (await fetchData('data/appointments.json')) || [];
  const contacts = (await fetchData('data/contacts.json')) || {};
  const tokenOk = getDispatchToken();

  return `<div class="page page-admin"><div class="container">
    ${topbar()}
    <h1>Админ-панель</h1>
    <div class="card">
      <b>Настройки</b>
      <label>Dispatch-токен GitHub (PAT с правом actions:write)</label>
      <input id="ad_token" type="password" placeholder="ghp_..." value="${esc(tokenOk ? '***' : '')}">
      <button id="ad_save_token" class="primary mt">Сохранить токен</button>
      <button id="ad_logout" class="danger mt">Выйти</button>
      <div class="hint mt">Токен хранится в localStorage этого браузера. Нужен только для вызова workflow.</div>
    </div>

    <div class="admin-tabs">
      <button data-tab="posts" class="active">Посты (${posts.length})</button>
      <button data-tab="objects">Объекты (${objects.length})</button>
      <button data-tab="services">Услуги (${services.length})</button>
      <button data-tab="products">Товары (${products.length})</button>
      <button data-tab="bookings">Брони (${bookings.filter(b => b.status === 'new').length})</button>
      <button data-tab="appointments">Записи (${appointments.filter(a => a.status === 'new').length})</button>
      <button data-tab="contacts">Контакты</button>
    </div>

    <div id="admin-panel"></div>
  </div></div>`;
}

/* ----- вкладки админки ----- */
async function renderAdminTab(tab) {
  const root = document.getElementById('admin-panel');
  if (!root) return;
  root.innerHTML = '<p class="hint">Загрузка…</p>';
  if (tab === 'posts')    return adminTabPosts(root);
  if (tab === 'objects')  return adminTabObjects(root);
  if (tab === 'services') return adminTabServices(root);
  if (tab === 'products') return adminTabProducts(root);
  if (tab === 'bookings') return adminTabBookings(root);
  if (tab === 'appointments') return adminTabAppointments(root);
  if (tab === 'contacts') return adminTabContacts(root);
}

async function adminTabPosts(root) {
  const posts = (await fetchData('data/posts.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Новый пост</h2>
      <div class="row">
        <div><label>Заголовок</label><input id="p_title"></div>
        <div><label>Автор</label><input id="p_author"></div>
      </div>
      <label>Дата</label><input id="p_date" type="date">
      <label>Обложка (URL)</label><input id="p_cover">
      <label>Текст</label><textarea id="p_body"></textarea>
      <button id="p_add" class="primary mt">Создать</button>
    </div>
    <div class="card">
      <h2>Посты</h2>
      <table class="table">
        <tr><th>Заголовок</th><th>Просмотры</th><th></th></tr>
        ${posts.map(p => `<tr>
          <td>${esc(p.title)}</td>
          <td>${p.view_count || 0}</td>
          <td>
            <button class="danger p-del" data-id="${esc(p.id)}">Удалить</button>
          </td>
        </tr>`).join('')}
      </table>
    </div>`;
  $('#p_add').onclick = async () => {
    const payload = {
      title: $('#p_title').value.trim(),
      author: $('#p_author').value.trim(),
      date: $('#p_date').value || new Date().toISOString().slice(0, 10),
      cover_url: $('#p_cover').value.trim(),
      body: $('#p_body').value
    };
    if (!payload.title) return alert('Заголовок обязателен');
    try {
      const req = await dispatchWorkflow('posts_add', payload);
      await waitForResult(req);
      alert('Пост добавлен');
      renderAdminTab('posts');
    } catch (e) { alert(e.message); }
  };
  $$('.p-del').forEach(b => b.onclick = async () => {
    if (!confirm('Удалить пост?')) return;
    try {
      const req = await dispatchWorkflow('posts_delete', { id: b.dataset.id });
      await waitForResult(req);
      renderAdminTab('posts');
    } catch (e) { alert(e.message); }
  });
}

async function adminTabObjects(root) {
  const objects = (await fetchData('data/objects.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Новый объект аренды</h2>
      <div class="row">
        <div><label>Название</label><input id="o_name"></div>
        <div><label>Цена/сутки</label><input id="o_price" type="number"></div>
        <div><label>Площадь м²</label><input id="o_area" type="number"></div>
        <div><label>Комнат</label><input id="o_rooms" type="number"></div>
        <div><label>Спальных мест</label><input id="o_beds" type="number"></div>
      </div>
      <label>Описание</label><textarea id="o_desc"></textarea>
      <button id="o_add" class="primary mt">Создать</button>
    </div>
    <div class="card">
      <h2>Объекты</h2>
      <table class="table">
        <tr><th>Название</th><th>Цена</th><th>Просм.</th><th></th></tr>
        ${objects.map(o => `<tr>
          <td>${esc(o.name)}</td><td>${o.price_per_night} ₽</td><td>${o.view_count || 0}</td>
          <td><button class="danger o-del" data-id="${esc(o.id)}">Удалить</button></td>
        </tr>`).join('')}
      </table>
    </div>`;
  $('#o_add').onclick = async () => {
    const payload = {
      name: $('#o_name').value.trim(),
      price_per_night: Number($('#o_price').value),
      area: Number($('#o_area').value),
      rooms: Number($('#o_rooms').value),
      beds: Number($('#o_beds').value),
      description: $('#o_desc').value,
      furniture: [], appliances: [], gallery_urls: [], active: true
    };
    if (!payload.name || !payload.price_per_night) return alert('Название и цена обязательны');
    try {
      const req = await dispatchWorkflow('objects_add', payload);
      await waitForResult(req);
      renderAdminTab('objects');
    } catch (e) { alert(e.message); }
  };
  $$('.o-del').forEach(b => b.onclick = async () => {
    if (!confirm('Удалить объект?')) return;
    const req = await dispatchWorkflow('objects_delete', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('objects');
  });
}

async function adminTabServices(root) {
  const services = (await fetchData('data/services.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Новая услуга</h2>
      <div class="row">
        <div><label>Название</label><input id="s_name"></div>
        <div><label>Цена</label><input id="s_price" type="number"></div>
        <div><label>Длительность</label><input id="s_dur" placeholder="напр. 60 мин"></div>
      </div>
      <label>Описание</label><textarea id="s_desc"></textarea>
      <button id="s_add" class="primary mt">Создать</button>
    </div>
    <div class="card">
      <h2>Услуги</h2>
      <table class="table">
        <tr><th>Название</th><th>Цена</th><th>Просм.</th><th></th></tr>
        ${services.map(s => `<tr>
          <td>${esc(s.name)}</td><td>${s.price} ₽</td><td>${s.view_count || 0}</td>
          <td><button class="danger s-del" data-id="${esc(s.id)}">Удалить</button></td>
        </tr>`).join('')}
      </table>
    </div>`;
  $('#s_add').onclick = async () => {
    const payload = {
      name: $('#s_name').value.trim(),
      price: Number($('#s_price').value),
      duration: $('#s_dur').value.trim(),
      description: $('#s_desc').value,
      active: true
    };
    if (!payload.name) return alert('Название обязательно');
    try {
      const req = await dispatchWorkflow('services_add', payload);
      await waitForResult(req);
      renderAdminTab('services');
    } catch (e) { alert(e.message); }
  };
  $$('.s-del').forEach(b => b.onclick = async () => {
    if (!confirm('Удалить услугу?')) return;
    const req = await dispatchWorkflow('services_delete', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('services');
  });
}

async function adminTabProducts(root) {
  const products = (await fetchData('data/products.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Новый товар</h2>
      <div class="row">
        <div><label>Название</label><input id="pr_name"></div>
        <div><label>Цена</label><input id="pr_price" type="number"></div>
      </div>
      <label>Описание</label><textarea id="pr_desc"></textarea>
      <label>Фото (URL)</label><input id="pr_photo">
      <button id="pr_add" class="primary mt">Создать</button>
    </div>
    <div class="card">
      <h2>Товары</h2>
      <table class="table">
        <tr><th>Название</th><th>Цена</th><th>Stock</th><th>Sold</th><th></th></tr>
        ${products.map(p => `<tr>
          <td>${esc(p.name)}</td><td>${p.price} ₽</td><td>${p.stock}</td><td>${p.sold ? 'да' : ''}</td>
          <td><button class="danger pr-del" data-id="${esc(p.id)}">Удалить</button></td>
        </tr>`).join('')}
      </table>
    </div>`;
  $('#pr_add').onclick = async () => {
    const payload = {
      name: $('#pr_name').value.trim(),
      price: Number($('#pr_price').value),
      description: $('#pr_desc').value,
      photo_url: $('#pr_photo').value.trim(),
      stock: 1, sold: false, active: true
    };
    if (!payload.name) return alert('Название обязательно');
    try {
      const req = await dispatchWorkflow('products_add', payload);
      await waitForResult(req);
      renderAdminTab('products');
    } catch (e) { alert(e.message); }
  };
  $$('.pr-del').forEach(b => b.onclick = async () => {
    if (!confirm('Удалить товар?')) return;
    const req = await dispatchWorkflow('products_delete', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('products');
  });
}

async function adminTabBookings(root) {
  const bookings = (await fetchData('data/bookings.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Брони</h2>
      <table class="table">
        <tr><th>Код</th><th>Объект</th><th>Гость</th><th>Даты</th><th>Статус</th><th></th></tr>
        ${bookings.map(b => `<tr>
          <td>${esc(b.code)}</td>
          <td>${esc(b.object_id)}</td>
          <td>${esc(b.guest_name)}<br><span class="hint">${esc(b.phone)}</span></td>
          <td>${esc(b.check_in)} → ${esc(b.check_out)}</td>
          <td><span class="badge ${esc(b.status)}">${esc(b.status)}</span></td>
          <td>
            ${b.status === 'new' ? `
              <button class="ok bk-confirm" data-id="${esc(b.id)}">Подтвердить</button>
              <button class="danger bk-reject" data-id="${esc(b.id)}">Отклонить</button>` : ''}
          </td>
        </tr>`).join('')}
      </table>
    </div>`;
  $$('.bk-confirm').forEach(b => b.onclick = async () => {
    const req = await dispatchWorkflow('bookings_confirm', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('bookings');
  });
  $$('.bk-reject').forEach(b => b.onclick = async () => {
    const req = await dispatchWorkflow('bookings_reject', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('bookings');
  });
}

async function adminTabAppointments(root) {
  const appointments = (await fetchData('data/appointments.json')) || [];
  root.innerHTML = `
    <div class="card">
      <h2>Записи на услуги</h2>
      <table class="table">
        <tr><th>Код</th><th>Услуга</th><th>Гость</th><th>Дата</th><th>Статус</th><th>Source</th><th></th></tr>
        ${appointments.map(a => `<tr>
          <td>${esc(a.code)}</td>
          <td>${esc(a.service_id)}</td>
          <td>${esc(a.guest_name)}</td>
          <td>${esc(a.date_time)}</td>
          <td><span class="badge ${esc(a.status)}">${esc(a.status)}</span></td>
          <td>${esc(a.source)}</td>
          <td>
            ${a.status === 'new' ? `
              <button class="ok ap-confirm" data-id="${esc(a.id)}">Подтвердить</button>
              <button class="danger ap-reject" data-id="${esc(a.id)}">Отклонить</button>` : ''}
          </td>
        </tr>`).join('')}
      </table>
    </div>`;
  $$('.ap-confirm').forEach(b => b.onclick = async () => {
    const req = await dispatchWorkflow('appointments_confirm', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('appointments');
  });
  $$('.ap-reject').forEach(b => b.onclick = async () => {
    const req = await dispatchWorkflow('appointments_reject', { id: b.dataset.id });
    await waitForResult(req);
    renderAdminTab('appointments');
  });
}

async function adminTabContacts(root) {
  const c = (await fetchData('data/contacts.json')) || {};
  const secs = ['blog', 'rent', 'services', 'shop'];
  const labels = { blog: 'Блог', rent: 'Аренда', services: 'Услуги', shop: 'Продаю' };
  root.innerHTML = `
    <div class="card">
      <h2>Контакты по разделам</h2>
      ${secs.map(s => `
        <div class="card">
          <b>${labels[s]}</b>
          <div class="row">
            <div><label>Телефон</label><input id="c_${s}_phone" value="${esc(c[s]?.phone || '')}"></div>
            <div><label>Почта</label><input id="c_${s}_email" value="${esc(c[s]?.email || '')}"></div>
          </div>
          <button class="primary mt c-save" data-sec="${s}">Сохранить</button>
        </div>`).join('')}
    </div>`;
  $$('.c-save').forEach(b => b.onclick = async () => {
    const sec = b.dataset.sec;
    const payload = {
      section: sec,
      phone: $('#c_' + sec + '_phone').value.trim(),
      email: $('#c_' + sec + '_email').value.trim()
    };
    const req = await dispatchWorkflow('contacts_upsert', payload);
    await waitForResult(req);
    alert('Сохранено');
  });
}

/* ======================================================================
   Делегирование событий после рендера
   ====================================================================== */
function bindDynamicEvents() {
  // Alt+B → форма входа (единый обработчик на window, см. ниже)
  // Логотип — долгий тап 3с
  const logo = document.getElementById('logo-btn');
  if (logo) {
    let timer = null;
    const start = () => { timer = setTimeout(showLoginModal, 3000); };
    const stop = () => { clearTimeout(timer); timer = null; };
    logo.addEventListener('touchstart', start, { passive: true });
    logo.addEventListener('touchend', stop);
    logo.addEventListener('touchcancel', stop);
    logo.addEventListener('mousedown', start);
    logo.addEventListener('mouseup', stop);
    logo.addEventListener('mouseleave', stop);
  }

  // Блог: подписка
  const subBtn = document.getElementById('sub-btn');
  if (subBtn) {
    subBtn.onclick = async () => {
      if (localStorage.getItem('sub_blog') === '1') return;
      localStorage.setItem('sub_blog', '1');
      subBtn.disabled = true;
      subBtn.textContent = 'Вы подписаны';
      try { await dispatchWorkflow('subscriber_add', {}); } catch (e) { console.warn(e); }
    };
  }

  // Файлы: скачивание → view
  $$('[data-file-id]').forEach(a => a.addEventListener('click', () => {
    dispatchWorkflow('view', { section: 'files', id: a.dataset.fileId }).catch(() => {});
  }));

  // Аренда: бронь
  const rbook = document.getElementById('r_book');
  if (rbook) {
    rbook.onclick = async () => {
      const out = document.getElementById('r_result');
      const ci = $('#ci').value, co = $('#co').value;
      const name = $('#r_name').value.trim();
      const phone = $('#r_phone').value.trim();
      const email = $('#r_email').value.trim();
      const pdn = $('#r_pdn').checked;
      if (!ci || !co) return out.textContent = 'Укажите даты';
      if (!pdn) return out.textContent = 'Нужно согласие на обработку ПДн';
      if (!name || !phone || !email) return out.textContent = 'Заполните контактные поля';
      const days = Math.round((new Date(co) - new Date(ci)) / 86400000);
      if (days < 4) return out.textContent = 'Минимум 4 суток';
      out.textContent = 'Отправляем…';
      const objectId = (location.hash.match(/rent\/([^/?]+)/) || [])[1];
      try {
        const req = await dispatchWorkflow('bookings_new', {
          object_id: objectId, guest_name: name, phone, email,
          check_in: ci, check_out: co
        });
        const r = await waitForResult(req);
        if (r.error) { out.textContent = r.error; return; }
        out.innerHTML = `Бронь создана. Код: <b>${esc(r.code)}</b>. Проверить: <a href="#/status?code=${esc(r.code)}">/status</a>`;
      } catch (e) { out.textContent = e.message; }
    };
  }

  // Услуги: форма записи
  $$('.svc-book').forEach(btn => btn.onclick = () => {
    const id = btn.dataset.id;
    const root = document.getElementById('svc-form');
    root.innerHTML = `
      <div class="card">
        <h2>Запись на услугу</h2>
        <div class="row">
          <div><label>Имя</label><input id="sv_name"></div>
          <div><label>Телефон</label><input id="sv_phone"></div>
          <div><label>Почта</label><input id="sv_email" type="email"></div>
          <div><label>Дата и время</label><input id="sv_dt" type="datetime-local"></div>
        </div>
        <label><input type="checkbox" id="sv_pdn"> Согласен на обработку ПДн (<a href="#/privacy">политика</a>)</label>
        <button id="sv_submit" class="primary mt">Записаться</button>
        <div id="sv_result" class="hint mt"></div>
      </div>`;
    document.getElementById('sv_submit').onclick = async () => {
      const out = document.getElementById('sv_result');
      if (!document.getElementById('sv_pdn').checked) return out.textContent = 'Нужно согласие';
      out.textContent = 'Отправляем…';
      try {
        const req = await dispatchWorkflow('appointments_new', {
          service_id: id,
          guest_name: document.getElementById('sv_name').value.trim(),
          phone: document.getElementById('sv_phone').value.trim(),
          email: document.getElementById('sv_email').value.trim(),
          date_time: document.getElementById('sv_dt').value
        });
        const r = await waitForResult(req);
        if (r.error) { out.textContent = r.error; return; }
        out.innerHTML = `Запись создана. Код: <b>${esc(r.code)}</b>. <a href="#/status?code=${esc(r.code)}">/status</a>`;
      } catch (e) { out.textContent = e.message; }
    };
  });

  // Продаю: покупка
  $$('.buy-btn').forEach(btn => btn.onclick = () => {
    const id = btn.dataset.id;
    const root = document.getElementById('shop-form');
    root.innerHTML = `
      <div class="card">
        <h2>Оформление покупки</h2>
        <div class="row">
          <div><label>Имя</label><input id="sh_name"></div>
          <div><label>Телефон</label><input id="sh_phone"></div>
          <div><label>Почта</label><input id="sh_email" type="email"></div>
        </div>
        <label><input type="checkbox" id="sh_pdn"> Согласен на обработку ПДн (<a href="#/privacy">политика</a>)</label>
        <button id="sh_submit" class="primary mt">Купить</button>
        <div id="sh_result" class="hint mt"></div>
      </div>`;
    document.getElementById('sh_submit').onclick = async () => {
      const out = document.getElementById('sh_result');
      if (!document.getElementById('sh_pdn').checked) return out.textContent = 'Нужно согласие';
      out.textContent = 'Отправляем…';
      try {
        const req = await dispatchWorkflow('products_buy', {
          product_id: id,
          guest_name: document.getElementById('sh_name').value.trim(),
          phone: document.getElementById('sh_phone').value.trim(),
          email: document.getElementById('sh_email').value.trim()
        });
        const r = await waitForResult(req);
        if (r.error) { out.textContent = r.error; return; }
        out.innerHTML = `Заявка создана. Код: <b>${esc(r.code)}</b>. <a href="#/status?code=${esc(r.code)}">/status</a>`;
      } catch (e) { out.textContent = e.message; }
    };
  });

  // /status проверка
  const stBtn = document.getElementById('st_check');
  if (stBtn) stBtn.onclick = () => checkStatus(document.getElementById('st_code').value.trim());

  // /reset
  const rsBtn = document.getElementById('rs_go');
  if (rsBtn) rsBtn.onclick = doRequestReset;

  // Админка: вкладки
  $$('.admin-tabs button').forEach(b => b.onclick = () => {
    $$('.admin-tabs button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    renderAdminTab(b.dataset.tab);
  });

  // Админка: токен
  const saveTok = document.getElementById('ad_save_token');
  if (saveTok) saveTok.onclick = () => {
    const v = document.getElementById('ad_token').value.trim();
    if (v && v !== '***') { setDispatchToken(v); alert('Токен сохранён'); }
  };
  const logoutBtn = document.getElementById('ad_logout');
  if (logoutBtn) logoutBtn.onclick = async () => {
    try { await dispatchWorkflow('logout', {}); } catch (e) {}
    clearSession();
    location.hash = '#/';
    router();
  };
}

/* ======================================================================
   Alt+B → форма входа
   ====================================================================== */
window.addEventListener('keydown', (e) => {
  if (e.altKey && (e.code === 'KeyB' || e.key === 'b' || e.key === 'B' || e.key === 'и' || e.key === 'И')) {
    e.preventDefault();
    showLoginModal();
  }
});

/* ======================================================================
   Роутер + запуск
   ====================================================================== */
window.addEventListener('hashchange', router);
window.addEventListener('DOMContentLoaded', async () => {
  await router();
  // После первого рендера — если открыта админка, показать первую вкладку
  if (location.hash.startsWith('#/admin')) setTimeout(() => renderAdminTab('posts'), 100);
});

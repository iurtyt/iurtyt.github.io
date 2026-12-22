// =========================================================================
// app.js — публичная часть (v3: оптимизированная + mailto fallback)
// =========================================================================

const REPO = 'iurtyt/iurtyt.github.io';
const DATA_URL = `https://raw.githubusercontent.com/${REPO}/main/data`;

// ─── Утилиты ─────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const hasToken = () => !!localStorage.getItem('gh_token');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleDateString('ru-RU');
}
function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? iso :
    d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit' });
}
const nightsBetween = (a, b) =>
  Math.round((new Date(b) - new Date(a)) / 86400000);
function listDates(startIso, endIso) {
  const out = [], d = new Date(startIso), end = new Date(endIso);
  while (d < end) { out.push(d.toISOString().slice(0, 10)); d.setDate(d.getDate() + 1); }
  return out;
}
function deviceId() {
  let id = localStorage.getItem('device_id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() :
      'dev-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('device_id', id);
  }
  return id;
}

// ─── mailto fallback ─────────────────────────────────────────────────────
function openMailto(email, subject, body) {
  const to = email || 'jijov@yandex.ru';
  const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  window.location.href = url;
}

// ─── TTL-кэш ─────────────────────────────────────────────────────────────
const _cache = {};
const CACHE_TTL = 5 * 60 * 1000;
const _forceFreshOnce = new Set();

async function fetchJSON(name, opts = {}) {
  const now = Date.now();
  const cached = _cache[name];
  const forceFresh = opts.fresh || _forceFreshOnce.has(name);

  if (!forceFresh && cached && now - cached.ts < CACHE_TTL) return cached.data;

  const url = forceFresh
    ? `${DATA_URL}/${name}.json?t=${now}`
    : `${DATA_URL}/${name}.json`;

  try {
    const res = await fetch(url, { cache: forceFresh ? 'no-store' : 'default' });
    if (!res.ok) return cached?.data || null;
    const data = await res.json();
    _cache[name] = { data, ts: now };
    _forceFreshOnce.delete(name);
    return data;
  } catch (e) {
    console.warn('[fetchJSON]', name, e.message || e);
    return cached?.data || null;
  }
}

function invalidateCache(...names) {
  if (names.length === 0) {
    Object.keys(_cache).forEach(k => delete _cache[k]);
  } else {
    names.forEach(k => { delete _cache[k]; _forceFreshOnce.add(k); });
  }
}

// ─── Очередь просмотров (батчинг) ────────────────────────────────────────
const _viewQueue = { posts: [], objects: [], services: [], products: [], files: [] };
let _viewTimer = null;
const VIEW_BATCH_SIZE = 20;
const VIEW_BATCH_WINDOW = 5000;

function queueView(entity, id) {
  if (!_viewQueue[entity]) return;
  if (!hasToken()) return; // [mailto fallback] без токена просмотры не отправляем
  _viewQueue[entity].push(id);
  const total = Object.values(_viewQueue).reduce((s, a) => s + a.length, 0);
  if (total >= VIEW_BATCH_SIZE) {
    flushViews();
  } else if (!_viewTimer) {
    _viewTimer = setTimeout(flushViews, VIEW_BATCH_WINDOW);
  }
}

async function flushViews() {
  if (_viewTimer) { clearTimeout(_viewTimer); _viewTimer = null; }
  if (!hasToken()) return; // [mailto fallback]
  const batch = {};
  let hasAny = false;
  for (const [entity, arr] of Object.entries(_viewQueue)) {
    if (arr.length > 0) {
      batch[entity] = arr.slice();
      arr.length = 0;
      hasAny = true;
    }
  }
  if (!hasAny) return;
  try {
    await dispatchAction('view_batch', { batch });
  } catch (e) {
    console.warn('[view_batch]', e.message || e);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && _viewTimer) flushViews();
});

// ─── Отправка действий в workflow (с retry) ──────────────────────────────
function b64encode(str) {
  return btoa(unescape(encodeURIComponent(str)));
}

async function dispatchAction(action, payload, requestId, opts = {}) {
  const maxRetries = opts.retries ?? 2;
  const token = localStorage.getItem('gh_token');
  if (!token) throw new Error('Нет GitHub Token (настройте через Alt+B)');

  const body = JSON.stringify({
    ref: 'main',
    inputs: {
      action,
      payload: b64encode(JSON.stringify(payload || {})),
      session_token: localStorage.getItem('admin_session') || '',
      request_id: requestId || ''
    }
  });
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/admin.yml/dispatches`;

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body
      });
    } catch (networkErr) {
      if (attempt >= maxRetries) throw networkErr;
      await sleep(1000 * Math.pow(2, attempt));
      continue;
    }
    if (res.ok) return;
    const text = await res.text().catch(() => '');
    const err = new Error(`Dispatch failed: ${res.status} ${text}`);
    if (res.status >= 400 && res.status < 500) throw err;
    if (attempt >= maxRetries) throw err;
    await sleep(1000 * Math.pow(2, attempt));
  }
}

async function pollResponse(requestId, timeoutMs = 90000) {
  const start = Date.now();
  let delay = 1000;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${DATA_URL}/responses/${requestId}.json?t=${Date.now()}`);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(Math.min(delay, 3000));
    delay *= 1.2;
  }
  throw new Error('Превышено время ожидания ответа от Actions');
}

// ─── Роутер ──────────────────────────────────────────────────────────────
const SECTION_CLASS = {
  '': 'page-services', 'blog': 'page-blog', 'rent': 'page-rent',
  'services': 'page-services', 'shop': 'page-shop',
  'status': 'page-status', 'privacy': 'page-services',
  'admin': 'page-admin', 'reset': 'page-login', 'login': 'page-login'
};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  return {
    parts: path.split('/').filter(Boolean),
    query: Object.fromEntries(new URLSearchParams(query || ''))
  };
}

function setActiveNav(section) {
  document.querySelectorAll('nav a').forEach(a =>
    a.classList.toggle('active', a.dataset.section === section));
}

async function render() {
  const { parts, query } = parseHash();
  const section = parts[0] || '';
  const id = parts[1] || '';
  document.body.className = SECTION_CLASS[section] || 'page-services';
  setActiveNav(section);
  const main = document.getElementById('main');
  main.innerHTML = '<div class="loading">Загрузка…</div>';

  try {
    if (section === 'blog')      await renderBlog(main, id);
    else if (section === 'rent') await renderRent(main, id, query);
    else if (section === 'services') await renderServices(main);
    else if (section === 'shop') await renderShop(main);
    else if (section === 'status') await renderStatus(main, query);
    else if (section === 'privacy') renderPrivacy(main);
    else if (section === 'admin')   await renderAdminStub();
    else if (section === 'reset')   renderReset(main, query);
    else await renderHome(main);
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="card error">Ошибка: ${esc(e.message)}</div>`;
  }
}

// ─── Главная ─────────────────────────────────────────────────────────────
async function renderHome(main) {
  main.innerHTML = `
    <div class="card">
      <h1>Добро пожаловать</h1>
      <p>Выберите раздел:</p>
      <ul>
        <li><a href="#/blog">Профессиональный блог</a></li>
        <li><a href="#/rent">Посуточная аренда жилья</a></li>
        <li><a href="#/services">Услуги</a></li>
        <li><a href="#/shop">Продаю</a></li>
      </ul>
    </div>`;
}

// ─── Блог ────────────────────────────────────────────────────────────────
async function renderBlog(main, id) {
  if (id) {
    const [posts, contacts] = await Promise.all([
      fetchJSON('posts'), fetchJSON('contacts')
    ]);
    const post = (posts || []).find(p => p.id === id);
    if (!post) { main.innerHTML = '<div class="card">Пост не найден</div>'; return; }
    const ct = contacts || {};

    main.innerHTML = `
      <div class="card">
        <h1>${esc(post.title)}</h1>
        <p class="muted">${fmtDate(post.date)} · ${esc(post.author || '')}</p>
        ${post.cover_url ? `<img src="${esc(post.cover_url)}" alt="" loading="eager" decoding="async" style="max-width:100%;border-radius:6px">` : ''}
        <div style="margin-top:12px">${esc(post.body || '').replace(/\n/g, '<br>')}</div>
        <p class="muted" style="margin-top:16px">Просмотров: <span id="view-count">${post.view_count || 0}</span></p>
      </div>
      <div class="card">
        <p>Подписчиков блога: <strong id="sub-count">${post.subscriber_count || 0}</strong></p>
        <button id="subscribe-btn">Подписаться</button>
      </div>
      ${renderContactsBlock(ct.blog)}`;

    queueView('posts', post.id);
    const vc = document.getElementById('view-count');
    if (vc) vc.textContent = (post.view_count || 0) + 1;

    const btn = document.getElementById('subscribe-btn');
    const subKey = 'subscribed_blog_' + post.id;
    if (localStorage.getItem(subKey)) { btn.disabled = true; btn.textContent = 'Вы подписаны'; }
    btn.addEventListener('click', async () => {
      if (localStorage.getItem(subKey)) return;
      localStorage.setItem(subKey, '1');
      btn.disabled = true; btn.textContent = 'Вы подписаны';
      const sc = document.getElementById('sub-count');
      if (sc) sc.textContent = (post.subscriber_count || 0) + 1;

      if (!hasToken()) return; // [mailto fallback] без токена только локально

      try {
        await dispatchAction('subscriber_add', { post_id: post.id });
      } catch (e) {
        console.warn('[subscribe]', e.message || e);
        localStorage.removeItem(subKey);
        btn.disabled = false; btn.textContent = 'Подписаться';
        if (sc) sc.textContent = post.subscriber_count || 0;
      }
    });
    return;
  }

  const [posts, contacts] = await Promise.all([fetchJSON('posts'), fetchJSON('contacts')]);
  const ct = contacts || {};
  const list = posts || [];

  main.innerHTML = `
    <h1>Профессиональный блог</h1>
    ${list.length === 0 ? '<div class="card">Постов пока нет.</div>' :
      list.map(p => `
        <div class="card">
          <h2><a href="#/blog/${esc(p.id)}">${esc(p.title)}</a></h2>
          <p class="muted">${fmtDate(p.date)} · ${esc(p.author || '')} · просмотров: ${p.view_count || 0}</p>
        </div>`).join('')}
    ${renderContactsBlock(ct.blog)}`;
}

// ─── Аренда ──────────────────────────────────────────────────────────────
async function renderRent(main, id, query) {
  if (id) {
    const [objects, contacts, avail] = await Promise.all([
      fetchJSON('objects'), fetchJSON('contacts'), fetchJSON('availability')
    ]);
    const obj = (objects || []).find(o => o.id === id);
    if (!obj) { main.innerHTML = '<div class="card">Объект не найден</div>'; return; }
    const ct = contacts || {};
    const bookedDates = new Set(
      (avail || []).filter(a => a.object_id === obj.id && a.status === 'booked').map(a => a.date));

    main.innerHTML = `
      <div class="card">
        <h1>${esc(obj.name)}</h1>
        ${obj.gallery_urls?.length
          ? `<div style="display:flex;gap:8px;overflow-x:auto">
               ${obj.gallery_urls.map((u, i) => `<img src="${esc(u)}" alt="" loading="${i === 0 ? 'eager' : 'lazy'}" decoding="async" style="max-height:220px;border-radius:6px">`).join('')}
             </div>`
          : ''}
        <p>${esc(obj.description || '')}</p>
        <p><strong>${obj.price_per_night} ₽ / сутки</strong></p>
        <p class="muted">Площадь: ${obj.area || '—'} м² · комнат: ${obj.rooms || '—'} · спальных мест: ${obj.beds || '—'}</p>
        <p class="muted">Просмотров: ${obj.view_count || 0}</p>
      </div>
      <div class="card">
        <h2>Выберите даты (минимум 4 суток)</h2>
        <div id="calendar"></div>
        <div id="cal-summary" class="muted"></div>
        <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
        <form id="booking-form">
          <div class="form-row">
            <div class="form-group"><label>Имя</label><input name="guest_name" autocomplete="name" required></div>
            <div class="form-group"><label>Телефон</label><input name="phone" inputmode="tel" autocomplete="tel" required></div>
          </div>
          <div class="form-group"><label>Email</label><input name="email" type="email" inputmode="email" autocomplete="email" required></div>
          <div class="form-row">
            <div class="form-group"><label>Заезд</label><input name="check_in" type="date" readonly required></div>
            <div class="form-group"><label>Выезд</label><input name="check_out" type="date" readonly required></div>
          </div>
          <label class="hint"><input type="checkbox" name="consent" required> Согласен на обработку персональных данных, <a href="#/privacy">политика конфиденциальности</a></label>
          <div style="margin-top:12px"><button type="submit">Забронировать</button></div>
        </form>
        <div id="booking-result"></div>
      </div>
      ${renderContactsBlock(ct.rent)}`;

    queueView('objects', obj.id);

    let selIn = null, selOut = null;
    const form = document.getElementById('booking-form');

    (function initCalendar() {
      const now = new Date();
      let year = now.getFullYear(), month = now.getMonth();
      const calEl = document.getElementById('calendar');

      function draw() {
        const first = new Date(year, month, 1);
        const startDow = (first.getDay() + 6) % 7;
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const dowNames = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];

        let html = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <button type="button" class="ghost" id="cal-prev">←</button>
          <strong>${first.toLocaleString('ru-RU', { month: 'long', year: 'numeric' })}</strong>
          <button type="button" class="ghost" id="cal-next">→</button>
        </div><div class="cal">`;
        html += dowNames.map(d => `<div class="dow">${d}</div>`).join('');
        for (let i = 0; i < startDow; i++) html += '<div class="day empty"></div>';
        const todayIso = new Date().toISOString().slice(0, 10);
        for (let day = 1; day <= daysInMonth; day++) {
          const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const booked = bookedDates.has(iso);
          const past = iso < todayIso;
          let cls = 'day';
          if (booked) cls += ' booked';
          else if (past) cls += ' disabled';
          if (iso === selIn || iso === selOut) cls += ' selected';
          else if (selIn && selOut && iso > selIn && iso < selOut) cls += ' in-range';
          html += `<div class="${cls}" data-iso="${iso}">${day}</div>`;
        }
        html += '</div>';
        calEl.innerHTML = html;

        calEl.querySelector('#cal-prev').onclick = () => { month--; if (month < 0) { month = 11; year--; } draw(); };
        calEl.querySelector('#cal-next').onclick = () => { month++; if (month > 11) { month = 0; year++; } draw(); };
        calEl.querySelectorAll('.day:not(.empty):not(.booked):not(.disabled)').forEach(el => {
          el.onclick = () => onPick(el.dataset.iso);
        });
      }

      function onPick(iso) {
        if (!selIn || (selIn && selOut)) { selIn = iso; selOut = null; }
        else if (iso > selIn) {
          const range = listDates(selIn, iso);
          if (range.some(d => bookedDates.has(d))) { alert('Диапазон пересекает занятые даты'); return; }
          selOut = iso;
        } else { selIn = iso; selOut = null; }

        form.check_in.value = selIn || '';
        form.check_out.value = selOut || '';
        const sum = document.getElementById('cal-summary');
        if (selIn && selOut) {
          const n = nightsBetween(selIn, selOut);
          sum.innerHTML = n < 4
            ? `<span class="error">Минимум 4 суток (сейчас ${n})</span>`
            : `Выбрано ${n} суток · Итого: <strong>${n * obj.price_per_night} ₽</strong>`;
        } else {
          sum.textContent = selIn ? 'Теперь выберите дату выезда' : 'Выберите дату заезда';
        }
        draw();
      }
      draw();
    })();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (!data.check_in || !data.check_out) return alert('Выберите даты');
      const n = nightsBetween(data.check_in, data.check_out);
      if (n < 4) return alert('Минимум 4 суток');

      const resultEl = document.getElementById('booking-result');

      // [mailto fallback] без токена — открываем почтовый клиент
      if (!hasToken()) {
        const to = (ct.rent && ct.rent.email) || 'jijov@yandex.ru';
        const subject = `Бронь: ${obj.name} (${data.check_in} — ${data.check_out})`;
        const body = [
          `Объект: ${obj.name}`,
          `ID объекта: ${obj.id}`,
          `Даты: ${data.check_in} — ${data.check_out} (${n} суток)`,
          `Сумма: ${n * obj.price_per_night} ₽`,
          `Имя: ${data.guest_name}`,
          `Телефон: ${data.phone}`,
          `Email: ${data.email}`,
          '',
          'Согласие на обработку ПДн: да',
          'Отправлено с сайта iurtyt.github.io'
        ].join('\n');
        openMailto(to, subject, body);
        resultEl.innerHTML = `<div class="success">Открыт почтовый клиент. Отправьте письмо — мы свяжемся с вами. Если письмо не открылось, напишите на <a href="mailto:${esc(to)}">${esc(to)}</a>.</div>`;
        return;
      }

      resultEl.innerHTML = '<div class="loading">Отправка…</div>';
      try {
        const requestId = crypto.randomUUID();
        await dispatchAction('booking_create', {
          object_id: obj.id,
          guest_name: data.guest_name, phone: data.phone,
          email: data.email, check_in: data.check_in, check_out: data.check_out
        }, requestId);
        const resp = await pollResponse(requestId);
        if (resp.status === 'ok') {
          resultEl.innerHTML = `<div class="success">Заявка создана. Код: <strong>${esc(resp.result.code)}</strong>. <a href="#/status?code=${esc(resp.result.code)}">Проверить статус</a></div>`;
        } else {
          resultEl.innerHTML = `<div class="error">Ошибка: ${esc(resp.result?.error || 'неизвестно')}</div>`;
        }
      } catch (err) {
        resultEl.innerHTML = `<div class="error">${esc(err.message)}</div>`;
      }
    });
    return;
  }

  const [objects, contacts] = await Promise.all([fetchJSON('objects'), fetchJSON('contacts')]);
  const ct = contacts || {};
  const list = (objects || []).filter(o => o.active !== false);

  main.innerHTML = `
    <h1>Посуточная аренда жилья</h1>
    ${list.length === 0 ? '<div class="card">Объектов пока нет.</div>' :
      list.map(o => `
        <div class="card">
          <h2><a href="#/rent/${esc(o.id)}">${esc(o.name)}</a></h2>
          <p class="muted">${o.price_per_night} ₽ / сутки · просмотров: ${o.view_count || 0}</p>
        </div>`).join('')}
    ${renderContactsBlock(ct.rent)}`;
}

// ─── Услуги ──────────────────────────────────────────────────────────────
async function renderServices(main) {
  const [services, contacts] = await Promise.all([fetchJSON('services'), fetchJSON('contacts')]);
  const ct = contacts || {};
  const list = (services || []).filter(s => s.active !== false);
  const contactEmail = (ct.services && ct.services.email) || '';

  main.innerHTML = `
    <h1>Услуги</h1>
    ${list.length === 0 ? '<div class="card">Услуг пока нет.</div>' :
      list.map(s => `
        <div class="card">
          <h2>${esc(s.name)}</h2>
          <p>${esc(s.description || '')}</p>
          <p class="muted">${s.price} ₽ · ${s.duration || '—'} · просмотров: ${s.view_count || 0}</p>
          <button class="book-service"
                  data-id="${esc(s.id)}"
                  data-name="${esc(s.name)}"
                  data-contact="${esc(contactEmail)}">Записаться</button>
        </div>`).join('')}
    ${renderContactsBlock(ct.services)}`;

  list.forEach(s => queueView('services', s.id));
  main.querySelectorAll('.book-service').forEach(btn => {
    btn.addEventListener('click', () =>
      openServiceBooking(btn.dataset.id, btn.dataset.contact || '', btn.dataset.name || ''));
  });
}

function openServiceBooking(serviceId, contactEmail, serviceName) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>Запись на услугу</h2>
        <form id="svc-form">
          <div class="form-row">
            <div class="form-group"><label>Имя</label><input name="guest_name" autocomplete="name" required></div>
            <div class="form-group"><label>Телефон</label><input name="phone" inputmode="tel" autocomplete="tel" required></div>
          </div>
          <div class="form-group"><label>Email</label><input name="email" type="email" inputmode="email" autocomplete="email" required></div>
          <div class="form-group"><label>Дата и время</label><input name="date_time" type="datetime-local" required></div>
          <label class="hint"><input type="checkbox" required> Согласен на обработку ПДн, <a href="#/privacy">политика</a></label>
          <div id="svc-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="svc-cancel">Отмена</button>
            <button type="submit">Записаться</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('svc-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('modal-overlay').onclick = (e) => {
    if (e.target.id === 'modal-overlay') root.innerHTML = '';
  };
  document.getElementById('svc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    const resEl = document.getElementById('svc-result');

    // [mailto fallback]
    if (!hasToken()) {
      const to = contactEmail || 'jijov@yandex.ru';
      const subject = `Запись на услугу: ${serviceName || serviceId}`;
      const body = [
        `Услуга: ${serviceName || serviceId}`,
        `ID услуги: ${serviceId}`,
        `Дата и время: ${data.date_time}`,
        `Имя: ${data.guest_name}`,
        `Телефон: ${data.phone}`,
        `Email: ${data.email}`,
        '',
        'Согласие на обработку ПДн: да',
        'Отправлено с сайта iurtyt.github.io'
      ].join('\n');
      openMailto(to, subject, body);
      resEl.innerHTML = `<div class="success">Открыт почтовый клиент. Отправьте письмо — мы свяжемся с вами. Если письмо не открылось, напишите на <a href="mailto:${esc(to)}">${esc(to)}</a>.</div>`;
      return;
    }

    resEl.innerHTML = '<div class="loading">Отправка…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('appointment_create', { service_id: serviceId, ...data }, requestId);
      const resp = await pollResponse(requestId);
      resEl.innerHTML = resp.status === 'ok'
        ? `<div class="success">Запись создана. Код: <strong>${esc(resp.result.code)}</strong></div>`
        : `<div class="error">Ошибка: ${esc(resp.result?.error || '')}</div>`;
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ─── Продаю ──────────────────────────────────────────────────────────────
async function renderShop(main) {
  const [products, contacts] = await Promise.all([fetchJSON('products'), fetchJSON('contacts')]);
  const ct = contacts || {};
  const list = (products || []).filter(p => p.active !== false && p.sold !== true);
  const contactEmail = (ct.shop && ct.shop.email) || '';

  main.innerHTML = `
    <h1>Продаю</h1>
    ${list.length === 0 ? '<div class="card">Товаров пока нет.</div>' :
      list.map(p => `
        <div class="card">
          <h2>${esc(p.name)}</h2>
          ${p.photo_url ? `<img src="${esc(p.photo_url)}" alt="" loading="lazy" decoding="async" style="max-height:200px;border-radius:6px">` : ''}
          <p>${esc(p.description || '')}</p>
          <p><strong>${p.price} ₽</strong> · просмотров: ${p.view_count || 0}</p>
          <button class="buy-btn"
                  data-id="${esc(p.id)}"
                  data-name="${esc(p.name)}"
                  data-price="${esc(p.price)}"
                  data-contact="${esc(contactEmail)}">Купить</button>
        </div>`).join('')}
    ${renderContactsBlock(ct.shop)}`;

  list.forEach(p => queueView('products', p.id));
  main.querySelectorAll('.buy-btn').forEach(btn => {
    btn.addEventListener('click', () =>
      openProductBuy(btn.dataset.id, btn.dataset.contact || '', btn.dataset.name || '', btn.dataset.price || ''));
  });
}

function openProductBuy(productId, contactEmail, productName, productPrice) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>Оформление покупки</h2>
        <form id="buy-form">
          <div class="form-row">
            <div class="form-group"><label>Имя</label><input name="guest_name" autocomplete="name" required></div>
            <div class="form-group"><label>Телефон</label><input name="phone" inputmode="tel" autocomplete="tel" required></div>
          </div>
          <div class="form-group"><label>Email</label><input name="email" type="email" inputmode="email" autocomplete="email" required></div>
          <label class="hint"><input type="checkbox" required> Согласен на обработку ПДн, <a href="#/privacy">политика</a></label>
          <div id="buy-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="buy-cancel">Отмена</button>
            <button type="submit">Оформить</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('buy-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('modal-overlay').onclick = (e) => {
    if (e.target.id === 'modal-overlay') root.innerHTML = '';
  };
  document.getElementById('buy-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    const resEl = document.getElementById('buy-result');

    // [mailto fallback]
    if (!hasToken()) {
      const to = contactEmail || 'jijov@yandex.ru';
      const subject = `Покупка: ${productName || productId}`;
      const body = [
        `Товар: ${productName || productId}`,
        `ID товара: ${productId}`,
        `Цена: ${productPrice} ₽`,
        `Имя: ${data.guest_name}`,
        `Телефон: ${data.phone}`,
        `Email: ${data.email}`,
        '',
        'Согласие на обработку ПДн: да',
        'Отправлено с сайта iurtyt.github.io'
      ].join('\n');
      openMailto(to, subject, body);
      resEl.innerHTML = `<div class="success">Открыт почтовый клиент. Отправьте письмо — мы свяжемся с вами. Если письмо не открылось, напишите на <a href="mailto:${esc(to)}">${esc(to)}</a>.</div>`;
      return;
    }

    resEl.innerHTML = '<div class="loading">Отправка…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('purchase_create', { product_id: productId, ...data }, requestId);
      const resp = await pollResponse(requestId);
      resEl.innerHTML = resp.status === 'ok'
        ? `<div class="success">Заявка создана. Код: <strong>${esc(resp.result.code)}</strong></div>`
        : `<div class="error">Ошибка: ${esc(resp.result?.error || '')}</div>`;
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ─── Статус ──────────────────────────────────────────────────────────────
async function renderStatus(main, query) {
  const code = (query.code || '').toUpperCase();
  main.innerHTML = `
    <div class="card">
      <h1>Статус заявки</h1>
      <form id="status-form">
        <div class="form-row">
          <input name="code" placeholder="8-символьный код" value="${esc(code)}" required>
          <button type="submit">Проверить</button>
        </div>
      </form>
      <div id="status-result" style="margin-top:16px"></div>
    </div>`;
  document.getElementById('status-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await checkStatus(e.target.code.value.toUpperCase());
  });
  if (code) await checkStatus(code);
}

async function checkStatus(code) {
  const el = document.getElementById('status-result');
  el.innerHTML = '<div class="loading">Поиск…</div>';
  const [bookings, apps] = await Promise.all([fetchJSON('bookings'), fetchJSON('appointments')]);

  const b = (bookings || []).find(x => x.code === code);
  if (b) {
    el.innerHTML = `<p>Бронь: <strong>${esc(b.guest_name)}</strong></p>
      <p>Даты: ${esc(b.check_in)} → ${esc(b.check_out)}</p>
      <p>Статус: <span class="badge badge-${b.status}">${b.status}</span></p>`;
    return;
  }
  const a = (apps || []).find(x => x.code === code);
  if (a) {
    el.innerHTML = `<p>Запись на услугу: <strong>${esc(a.guest_name)}</strong></p>
      <p>Дата: ${fmtDateTime(a.date_time)}</p>
      <p>Статус: <span class="badge badge-${a.status}">${a.status}</span></p>`;
    return;
  }
  el.innerHTML = '<div class="error">Заявка с таким кодом не найдена</div>';
}

// ─── Политика ────────────────────────────────────────────────────────────
function renderPrivacy(main) {
  main.innerHTML = `
    <div class="card">
      <h1>Политика конфиденциальности</h1>
      <p>Мы обрабатываем персональные данные (имя, телефон, email, даты) для обработки вашей заявки.</p>
      <p>Срок хранения — до исполнения заявки или до удаления по запросу.</p>
      <p>Данные хранятся в репозитории iurtyt/iurtyt.github.io (инфраструктура GitHub).</p>
      <p>Контакты: <a href="mailto:jijov@yandex.ru">jijov@yandex.ru</a></p>
      <p class="hint">Отправляя форму, вы даёте согласие на обработку персональных данных (152-ФЗ).</p>
    </div>`;
}

// ─── Контакты ────────────────────────────────────────────────────────────
function renderContactsBlock(c) {
  if (!c || (!c.phone && !c.email)) return '';
  return `<div class="card">
    <strong>Связаться:</strong>
    ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}
    ${c.phone && c.email ? ' · ' : ''}
    ${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}
  </div>`;
}

// ─── Prefetch по hover ───────────────────────────────────────────────────
const PREFETCH_MAP = {
  blog: ['posts', 'contacts'],
  rent: ['objects', 'contacts'],
  services: ['services', 'contacts'],
  shop: ['products', 'contacts']
};

function prefetchSection(section) {
  const entities = PREFETCH_MAP[section];
  if (!entities) return;
  entities.forEach(e => fetchJSON(e).catch(() => {}));
}

function attachPrefetch() {
  document.querySelectorAll('nav a[data-section]').forEach(a => {
    let timer;
    a.addEventListener('mouseenter', () => {
      timer = setTimeout(() => prefetchSection(a.dataset.section), 100);
    });
    a.addEventListener('mouseleave', () => clearTimeout(timer));
  });
}

// ─── Точка входа ─────────────────────────────────────────────────────────
window.addEventListener('hashchange', render);
window.addEventListener('DOMContentLoaded', () => {
  // Alt+B (русская раскладка — по code)
  window.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'b' || e.key === 'B' || e.code === 'KeyB')) {
      e.preventDefault();
      if (window.openAdminModal) window.openAdminModal();
    }
  });

  // Долгий тап по логотипу
  const logo = document.getElementById('logo');
  if (logo) {
    let timer;
    const start = (e) => { e.preventDefault(); timer = setTimeout(() => window.openAdminModal && window.openAdminModal(), 3000); };
    const cancel = () => clearTimeout(timer);
    logo.addEventListener('touchstart', start, { passive: false });
    logo.addEventListener('touchend', cancel);
    logo.addEventListener('touchmove', cancel);
    logo.addEventListener('touchcancel', cancel);
  }

  attachPrefetch();
  render();
});

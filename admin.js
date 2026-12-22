// =========================================================================
// admin.js — админ-панель (Alt+B), сессия, CRUD через workflow
// =========================================================================

function isAdminLoggedIn() {
  const tok = localStorage.getItem('admin_session');
  const exp = parseInt(localStorage.getItem('admin_session_expires') || '0', 10);
  return !!tok && Date.now() < exp;
}

// Открытие модалки входа
function openAdminModal() {
  if (isAdminLoggedIn()) { location.hash = '#/admin'; return; }
  const root = document.getElementById('modal-root');
  const ghToken = localStorage.getItem('gh_token') || '';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>Вход администратора</h2>
        <form id="login-form">
          <div class="form-group">
            <label>Email</label>
            <input name="email" type="email" value="jijov@yandex.ru" autocomplete="username" required>
          </div>
          <div class="form-group">
            <label>Пароль</label>
            <input name="password" type="password" autocomplete="current-password" required>
          </div>
          <div class="form-group">
            <label>GitHub Token (PAT с actions:write и contents:read)</label>
            <input name="gh_token" type="password" value="${esc(ghToken)}" required>
            <div class="hint">Хранится только в localStorage браузера. Не передаётся третьим лицам.</div>
          </div>
          <div id="login-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="login-forgot">Забыли пароль?</button>
            <button type="button" class="ghost" id="login-cancel">Отмена</button>
            <button type="submit">Войти</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('login-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('modal-overlay').onclick = (e) => {
    if (e.target.id === 'modal-overlay') root.innerHTML = '';
  };
  document.getElementById('login-forgot').onclick = () => openForgotPassword();

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { email, password, gh_token } = Object.fromEntries(fd);
    const resEl = document.getElementById('login-result');
    resEl.innerHTML = '<div class="loading">Проверка…</div>';
    localStorage.setItem('gh_token', gh_token.trim());
    try {
      const requestId = crypto.randomUUID();
      const deviceKey = btoa(deviceId()).slice(0, 32);
      await dispatchAction('login', { email, password, device_key: deviceKey }, requestId);
      const resp = await pollResponse(requestId);
      if (resp.status === 'ok') {
        localStorage.setItem('admin_session', resp.result.session_token);
        localStorage.setItem('admin_session_expires', String(resp.result.expires_at || (Date.now() + 8 * 3600 * 1000)));
        document.getElementById('modal-root').innerHTML = '';
        location.hash = '#/admin';
      } else {
        resEl.innerHTML = `<div class="error">${esc(resp.result?.error || 'Ошибка входа')}</div>`;
      }
    } catch (err) {
      resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  });
}
window.openAdminModal = openAdminModal;

// ─── Сброс пароля ────────────────────────────────────────────────────────
function openForgotPassword() {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>Восстановление пароля</h2>
        <p class="hint">На указанный адрес (если он зарегистрирован) будет отправлено письмо со ссылкой на сброс.</p>
        <form id="forgot-form">
          <div class="form-group"><label>Email</label><input name="email" type="email" autocomplete="email" required></div>
          <div id="forgot-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="forgot-cancel">Отмена</button>
            <button type="submit">Отправить</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('forgot-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('forgot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = e.target.email.value;
    const resEl = document.getElementById('forgot-result');
    resEl.innerHTML = '<div class="loading">Отправка…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('request_reset', { email }, requestId);
      await new Promise(r => setTimeout(r, 1500));
      resEl.innerHTML = '<div class="success">Если адрес зарегистрирован — письмо отправлено.</div>';
    } catch (err) {
      resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  });
}

// ─── Страница сброса пароля (/#/reset?token=...) ─────────────────────────
function renderReset(main, query) {
  const token = query.token || '';
  document.body.className = 'page-login';
  if (!token) {
    main.innerHTML = '<div class="card"><h1>Ссылка недействительна</h1></div>';
    return;
  }
  main.innerHTML = `
    <div class="card">
      <h1>Установка нового пароля</h1>
      <form id="reset-form">
        <div class="form-group"><label>Новый пароль (мин. 8 символов)</label>
          <input name="password" type="password" minlength="8" autocomplete="new-password" required></div>
        <div class="form-group"><label>Повторите пароль</label>
          <input name="password2" type="password" minlength="8" autocomplete="new-password" required></div>
        <div id="reset-result"></div>
        <button type="submit">Сохранить</button>
      </form>
    </div>`;
  document.getElementById('reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { password, password2 } = Object.fromEntries(new FormData(e.target));
    const resEl = document.getElementById('reset-result');
    if (password !== password2) { resEl.innerHTML = '<div class="error">Пароли не совпадают</div>'; return; }
    if (password.length < 8) { resEl.innerHTML = '<div class="error">Минимум 8 символов</div>'; return; }
    resEl.innerHTML = '<div class="loading">Сохранение…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('set_password', { token, password }, requestId);
      const resp = await pollResponse(requestId);
      if (resp.status === 'ok') {
        resEl.innerHTML = '<div class="success">Пароль изменён. <a href="#/blog">На главную</a></div>';
      } else {
        resEl.innerHTML = `<div class="error">${esc(resp.result?.error || 'Ошибка')}</div>`;
      }
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ─── Админ-панель ────────────────────────────────────────────────────────
const ADMIN_TYPES = {
  posts: {
    title: 'Посты', entity: 'posts',
    fields: [
      { name: 'title', label: 'Заголовок', type: 'text' },
      { name: 'author', label: 'Автор', type: 'text' },
      { name: 'date', label: 'Дата', type: 'date' },
      { name: 'cover_url', label: 'URL обложки', type: 'text' },
      { name: 'body', label: 'Текст', type: 'textarea' }
    ]
  },
  objects: {
    title: 'Объекты аренды', entity: 'objects',
    fields: [
      { name: 'name', label: 'Название', type: 'text' },
      { name: 'description', label: 'Описание', type: 'textarea' },
      { name: 'price_per_night', label: 'Цена/сутки', type: 'number' },
      { name: 'area', label: 'Площадь', type: 'number' },
      { name: 'rooms', label: 'Комнат', type: 'number' },
      { name: 'beds', label: 'Спальных мест', type: 'number' }
    ]
  },
  services: {
    title: 'Услуги', entity: 'services',
    fields: [
      { name: 'name', label: 'Название', type: 'text' },
      { name: 'description', label: 'Описание', type: 'textarea' },
      { name: 'price', label: 'Цена', type: 'number' },
      { name: 'duration', label: 'Длительность', type: 'text' }
    ]
  },
  products: {
    title: 'Товары', entity: 'products',
    fields: [
      { name: 'name', label: 'Название', type: 'text' },
      { name: 'description', label: 'Описание', type: 'textarea' },
      { name: 'price', label: 'Цена', type: 'number' },
      { name: 'photo_url', label: 'URL фото', type: 'text' }
    ]
  }
};

async function renderAdminStub() {
  const main = document.getElementById('main');
  document.body.className = 'page-admin';
  if (!isAdminLoggedIn()) {
    main.innerHTML = '<div class="card"><h2>Требуется вход</h2><p>Нажмите Alt+B для входа.</p></div>';
    openAdminModal();
    return;
  }
  await renderAdminPanel(main, 'bookings');
}

function renderAdminPanel(main, tab) {
  main.innerHTML = `
    <h1>Администрирование</h1>
    <div class="admin-tabs" id="admin-tabs">
      ${['bookings','appointments','posts','objects','services','products','contacts','settings']
        .map(t => `<button data-tab="${t}" class="${t === tab ? 'active' : ''}">
          ${({bookings:'Брони',appointments:'Записи',posts:'Посты',objects:'Объекты',
             services:'Услуги',products:'Товары',contacts:'Контакты',settings:'Настройки'})[t]}
        </button>`).join('')}
    </div>
    <div id="admin-content"><div class="loading">Загрузка…</div></div>`;
  document.querySelectorAll('#admin-tabs button').forEach(b => {
    b.onclick = () => renderAdminPanel(main, b.dataset.tab);
  });
  return loadAdminTab(tab);
}

async function loadAdminTab(tab) {
  const el = document.getElementById('admin-content');
  try {
    if (tab === 'settings') return renderAdminSettings(el);
    if (tab === 'contacts') return renderAdminContacts(el);
    if (tab === 'bookings') return renderAdminBookings(el);
    if (tab === 'appointments') return renderAdminAppointments(el);
    if (ADMIN_TYPES[tab]) return renderAdminCrud(el, ADMIN_TYPES[tab]);
  } catch (e) {
    el.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}

// ─── Настройки ───────────────────────────────────────────────────────────
function renderAdminSettings(el) {
  el.innerHTML = `
    <div class="card">
      <h2>Смена пароля</h2>
      <p class="hint">Для смены пароля выполните «Забыли пароль?» — придёт письмо на jijov@yandex.ru.</p>
    </div>
    <div class="card">
      <h2>Сессия</h2>
      <p>Токен сессии хранится в localStorage. Выход сбрасывает его.</p>
      <button id="logout-btn" class="danger">Выйти</button>
    </div>`;
  document.getElementById('logout-btn').onclick = async () => {
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('logout', {}, requestId);
      await pollResponse(requestId).catch(() => {});
    } catch (e) { console.warn(e); }
    localStorage.removeItem('admin_session');
    localStorage.removeItem('admin_session_expires');
    location.hash = '#/';
    location.reload();
  };
}

// ─── Контакты ────────────────────────────────────────────────────────────
async function renderAdminContacts(el) {
  const c = (await fetchJSON('contacts')) || { blog:{}, rent:{}, services:{}, shop:{} };
  el.innerHTML = `<div class="card">
    <h2>Контакты по разделам</h2>
    <form id="contacts-form">
      ${['blog','rent','services','shop'].map(s => `
        <fieldset style="border:1px solid var(--border);border-radius:6px;padding:12px;margin-bottom:12px">
          <legend><strong>${{blog:'Блог',rent:'Аренда',services:'Услуги',shop:'Продаю'}[s]}</strong></legend>
          <div class="form-row">
            <div class="form-group"><label>Телефон</label><input name="${s}_phone" inputmode="tel" value="${esc(c[s]?.phone || '')}"></div>
            <div class="form-group"><label>Email</label><input name="${s}_email" type="email" inputmode="email" value="${esc(c[s]?.email || '')}"></div>
          </div>
        </fieldset>`).join('')}
      <button type="submit">Сохранить</button>
      <div id="contacts-result"></div>
    </form>
  </div>`;
  document.getElementById('contacts-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const data = {};
    ['blog','rent','services','shop'].forEach(s => {
      data[s] = { phone: fd.get(s + '_phone') || '', email: fd.get(s + '_email') || '' };
    });
    const resEl = document.getElementById('contacts-result');
    resEl.innerHTML = '<div class="loading">Сохранение…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('contacts_upsert', data, requestId);
      const r = await pollResponse(requestId);
      invalidateCache('contacts');
      resEl.innerHTML = r.status === 'ok' ? '<div class="success">Сохранено</div>'
        : `<div class="error">${esc(r.result?.error || 'Ошибка')}</div>`;
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ─── CRUD ────────────────────────────────────────────────────────────────
async function renderAdminCrud(el, def) {
  const items = (await fetchJSON(def.entity)) || [];
  el.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <h2>${def.title} (${items.length})</h2>
        <button id="add-btn">+ Добавить</button>
      </div>
      <div class="admin-list">
        ${items.map(it => `
          <div class="admin-item">
            <div class="title">${esc(it.title || it.name || it.id)}</div>
            <div class="actions">
              <button class="ghost" data-edit="${esc(it.id)}">✎</button>
              <button class="danger" data-del="${esc(it.id)}">✕</button>
            </div>
          </div>`).join('') || '<p class="muted">Нет записей.</p>'}
      </div>
    </div>`;
  document.getElementById('add-btn').onclick = () => openCrudForm(def, null);
  el.querySelectorAll('[data-edit]').forEach(b => {
    b.onclick = () => {
      const it = items.find(x => x.id === b.dataset.edit);
      openCrudForm(def, it);
    };
  });
  el.querySelectorAll('[data-del]').forEach(b => {
    b.onclick = async () => {
      if (!confirm('Удалить?')) return;
      try {
        const requestId = crypto.randomUUID();
        await dispatchAction('crud', { entity: def.entity, op: 'delete', data: { id: b.dataset.del } }, requestId);
        await pollResponse(requestId);
        invalidateCache(def.entity);
        loadAdminTab(def.entity);
      } catch (e) { alert(e.message); }
    };
  });
}

function openCrudForm(def, item) {
  const root = document.getElementById('modal-root');
  const isEdit = !!item;
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>${isEdit ? 'Редактировать' : 'Добавить'} — ${esc(def.title)}</h2>
        <form id="crud-form">
          ${def.fields.map(f => {
            const v = item ? (item[f.name] ?? '') : '';
            if (f.type === 'textarea')
              return `<div class="form-group"><label>${f.label}</label><textarea name="${f.name}">${esc(v)}</textarea></div>`;
            return `<div class="form-group"><label>${f.label}</label><input name="${f.name}" type="${f.type}" value="${esc(v)}" ${f.type==='number'?'step="any"':''}></div>`;
          }).join('')}
          <div id="crud-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="crud-cancel">Отмена</button>
            <button type="submit">Сохранить</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('crud-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('crud-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const data = Object.fromEntries(fd);
    def.fields.filter(f => f.type === 'number').forEach(f => {
      if (data[f.name] !== '') data[f.name] = Number(data[f.name]);
    });
    if (isEdit) data.id = item.id;
    const resEl = document.getElementById('crud-result');
    resEl.innerHTML = '<div class="loading">Сохранение…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('crud', {
        entity: def.entity,
        op: isEdit ? 'update' : 'create',
        data
      }, requestId);
      const r = await pollResponse(requestId);
      if (r.status === 'ok') {
        invalidateCache(def.entity);
        document.getElementById('modal-root').innerHTML = '';
        loadAdminTab(def.entity);
      } else {
        resEl.innerHTML = `<div class="error">${esc(r.result?.error || 'Ошибка')}</div>`;
      }
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ─── Брони ───────────────────────────────────────────────────────────────
async function renderAdminBookings(el) {
  const bookings = (await fetchJSON('bookings')) || [];
  el.innerHTML = `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h2 style="margin:0">Брони (${bookings.length})</h2>
      ${bookings.length > 0 ? '<button id="bookings-clear" class="danger">Очистить все</button>' : ''}
    </div>
    ${bookings.length === 0 ? '<p class="muted">Нет броней.</p>' :
      bookings.map(b => `
        <div class="admin-item" style="flex-direction:column;align-items:flex-start">
          <div style="display:flex;gap:8px;width:100%;align-items:center">
            <div class="title">${esc(b.guest_name)} · ${esc(b.check_in)} → ${esc(b.check_out)}</div>
            <span class="badge badge-${b.status}">${b.status}</span>
          </div>
          <div class="muted">Код: ${esc(b.code)} · тел: ${esc(b.phone)} · email: ${esc(b.email)}</div>
          <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
            ${b.status === 'new' ? `
              <button class="ghost" data-confirm="${esc(b.id)}">Подтвердить</button>
              <button class="ghost" data-reject="${esc(b.id)}">Отклонить</button>` : ''}
            <button class="danger" data-delete="${esc(b.id)}">Удалить</button>
          </div>
        </div>`).join('')}
  </div>`;
  el.querySelectorAll('[data-confirm]').forEach(btn => {
    btn.onclick = () => bookingAction('booking_confirm', btn.dataset.confirm);
  });
  el.querySelectorAll('[data-reject]').forEach(btn => {
    btn.onclick = () => bookingAction('booking_reject', btn.dataset.reject);
  });
  el.querySelectorAll('[data-delete]').forEach(btn => {
    btn.onclick = () => bookingDelete(btn.dataset.delete);
  });
  const clearBtn = document.getElementById('bookings-clear');
  if (clearBtn) clearBtn.onclick = bookingsClear;
}

async function bookingAction(action, id) {
  try {
    const requestId = crypto.randomUUID();
    await dispatchAction(action, { id }, requestId);
    const r = await pollResponse(requestId);
    if (r.status === 'ok') { invalidateCache('bookings', 'availability'); loadAdminTab('bookings'); }
    else alert(r.result?.error || 'Ошибка');
  } catch (e) { alert(e.message); }
}

async function bookingDelete(id) {
  if (!confirm('Удалить бронь? Занятые даты (если были) освободятся.')) return;
  try {
    const requestId = crypto.randomUUID();
    await dispatchAction('booking_delete', { id }, requestId);
    const r = await pollResponse(requestId);
    if (r.status === 'ok') {
      invalidateCache('bookings', 'availability');
      loadAdminTab('bookings');
    } else {
      alert(r.result?.error || 'Ошибка удаления');
    }
  } catch (e) { alert(e.message); }
}

async function bookingsClear() {
  if (!confirm('Удалить ВСЕ брони и освободить все занятые даты? Действие необратимо.')) return;
  try {
    const requestId = crypto.randomUUID();
    await dispatchAction('bookings_clear', {}, requestId);
    const r = await pollResponse(requestId);
    if (r.status === 'ok') {
      invalidateCache('bookings', 'availability');
      loadAdminTab('bookings');
    } else {
      alert(r.result?.error || 'Ошибка очистки');
    }
  } catch (e) { alert(e.message); }
}

// ─── Записи на услуги ────────────────────────────────────────────────────
async function renderAdminAppointments(el) {
  const [apps, services] = await Promise.all([fetchJSON('appointments'), fetchJSON('services')]);
  const list = apps || [];
  const svcList = services || [];
  el.innerHTML = `<div class="card">
    <div style="display:flex;justify-content:space-between">
      <h2>Записи (${list.length})</h2>
      <button id="add-offline">+ Оффлайн-запись</button>
    </div>
    ${list.length === 0 ? '<p class="muted">Нет записей.</p>' :
      list.map(a => {
        const svc = svcList.find(s => s.id === a.service_id);
        return `<div class="admin-item" style="flex-direction:column;align-items:flex-start">
          <div style="display:flex;gap:8px;width:100%;align-items:center">
            <div class="title">${esc(a.guest_name)} · ${esc(svc?.name || a.service_id)} · ${fmtDateTime(a.date_time)}</div>
            <span class="badge badge-${a.status}">${a.status}</span>
            ${a.source === 'offline' ? '<span class="badge">оффлайн</span>' : ''}
          </div>
          <div class="muted">Код: ${esc(a.code)} · тел: ${esc(a.phone)}</div>
          <div style="margin-top:8px">
            ${a.status === 'new' ? `
              <button class="ghost" data-app-confirm="${esc(a.id)}">Подтвердить</button>
              <button class="danger" data-app-reject="${esc(a.id)}">Отклонить</button>` : ''}
          </div>
        </div>`;
      }).join('')}
  </div>`;
  el.querySelectorAll('[data-app-confirm]').forEach(btn => {
    btn.onclick = () => appointmentAction('appointment_confirm', btn.dataset.appConfirm);
  });
  el.querySelectorAll('[data-app-reject]').forEach(btn => {
    btn.onclick = () => appointmentAction('appointment_reject', btn.dataset.appReject);
  });
  document.getElementById('add-offline').onclick = () => openOfflineAppointment(svcList);
}

async function appointmentAction(action, id) {
  try {
    const requestId = crypto.randomUUID();
    await dispatchAction(action, { id }, requestId);
    const r = await pollResponse(requestId);
    if (r.status === 'ok') { invalidateCache('appointments'); loadAdminTab('appointments'); }
    else alert(r.result?.error || 'Ошибка');
  } catch (e) { alert(e.message); }
}

function openOfflineAppointment(services) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal">
        <h2>Оффлайн-запись (сразу confirmed)</h2>
        <form id="offline-form">
          <div class="form-group"><label>Услуга</label>
            <select name="service_id" required>
              ${services.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-row">
            <div class="form-group"><label>Имя</label><input name="guest_name" autocomplete="name" required></div>
            <div class="form-group"><label>Телефон</label><input name="phone" inputmode="tel" autocomplete="tel" required></div>
          </div>
          <div class="form-group"><label>Email</label><input name="email" type="email" inputmode="email" autocomplete="email" required></div>
          <div class="form-group"><label>Дата и время</label><input name="date_time" type="datetime-local" required></div>
          <div id="offline-result"></div>
          <div class="modal-actions">
            <button type="button" class="ghost" id="offline-cancel">Отмена</button>
            <button type="submit">Создать</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('offline-cancel').onclick = () => root.innerHTML = '';
  document.getElementById('offline-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    const resEl = document.getElementById('offline-result');
    resEl.innerHTML = '<div class="loading">Создание…</div>';
    try {
      const requestId = crypto.randomUUID();
      await dispatchAction('appointment_offline', data, requestId);
      const r = await pollResponse(requestId);
      if (r.status === 'ok') {
        invalidateCache('appointments');
        document.getElementById('modal-root').innerHTML = '';
        loadAdminTab('appointments');
      } else { resEl.innerHTML = `<div class="error">${esc(r.result?.error || '')}</div>`; }
    } catch (err) { resEl.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

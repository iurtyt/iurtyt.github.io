#!/usr/bin/env python3
"""
Обработчик действий админ-панели.
Вызывается из admin.yml. Все записи — коммитом в main.
"""
import os, sys, json, hashlib, smtplib, datetime, secrets, pathlib, traceback
from email.mime.text import MIMEText
import bcrypt

DATA = pathlib.Path('data')
ACTION = os.environ.get('ACTION', '')
PAYLOAD = json.loads(os.environ.get('PAYLOAD') or '{}')
SESSION_TOKEN = os.environ.get('SESSION_TOKEN', '')
SMTP_USER = os.environ.get('SMTP_USER', '')
SMTP_PASS = os.environ.get('SMTP_PASS', '')

REQUEST_ID = PAYLOAD.get('request_id', '')
DEVICE_ID  = PAYLOAD.get('device_id', '')

def now_iso():
    return datetime.datetime.utcnow().isoformat() + 'Z'

def parse_iso(s):
    if not s: return None
    try: return datetime.datetime.fromisoformat(s.replace('Z', ''))
    except Exception: return None

def load(p):
    fp = DATA / p
    if not fp.exists(): return []
    try: return json.loads(fp.read_text() or 'null')
    except Exception: return []

def save(p, data):
    fp = DATA / p
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(data, ensure_ascii=False, indent=2))

def result(resp):
    """Записать результат в last_action.json для polling."""
    save('last_action.json', {
        'request_id': REQUEST_ID,
        'at': now_iso(),
        'result': resp,
        'error': resp.get('error') if isinstance(resp, dict) else None,
        'code': resp.get('code') if isinstance(resp, dict) else None,
        'session_token': resp.get('session_token') if isinstance(resp, dict) else None,
        'session_expires': resp.get('session_expires') if isinstance(resp, dict) else None,
    })

def require_session():
    if ACTION in ('login', 'request_reset', 'confirm_reset', 'set_password'):
        return True
    admin = load('admin.json') or {}
    if not admin.get('session_token'): return False
    if admin.get('session_token') != SESSION_TOKEN: return False
    exp = parse_iso(admin.get('session_expires'))
    if not exp or exp < datetime.datetime.utcnow(): return False
    return True

def send_mail(subject, body):
    if not SMTP_USER or not SMTP_PASS:
        print('SMTP not configured'); return
    msg = MIMEText(body, 'plain', 'utf-8')
    msg['Subject'] = subject
    msg['From'] = SMTP_USER
    msg['To'] = SMTP_USER
    with smtplib.SMTP_SSL('smtp.yandex.ru', 465) as s:
        s.login(SMTP_USER, SMTP_PASS)
        s.send_message(msg)

def rate_check_and_update(admin):
    """Ограничение попыток входа: 5 за 15 мин по device_id."""
    key = hashlib.sha256((DEVICE_ID or 'unknown').encode()).hexdigest()
    rl = load('rate_limit.json') or []
    now = datetime.datetime.utcnow()
    # найти активное окно
    entry = None
    for r in rl:
        if r.get('key_hash') == key:
            ws = parse_iso(r.get('window_start'))
            if ws and (now - ws).total_seconds() < 900:
                entry = r; break
    if entry:
        if entry['attempts'] >= 5:
            return False, 'слишком много попыток, попробуйте через 15 минут'
        entry['attempts'] += 1
    else:
        rl.append({'key_hash': key, 'attempts': 1, 'window_start': now_iso()})
    save('rate_limit.json', rl)
    return True, None

# ======================================================================
# ДЕЙСТВИЯ
# ======================================================================

def do_login():
    email = (PAYLOAD.get('email') or '').strip().lower()
    password = PAYLOAD.get('password') or ''
    admin = load('admin.json') or {}

    ok, err = rate_check_and_update(admin)
    if not ok:
        return {'error': err}

    if email != (admin.get('email') or '').strip().lower():
        return {'error': 'неверный email или пароль'}

    ph = admin.get('password_hash') or ''
    if ph == 'PLACEHOLDER':
        # первый вход — принимаем любой пароль, устанавливаем хеш
        h = bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=10)).decode()
        admin['password_hash'] = h
    else:
        try:
            if not bcrypt.checkpw(password.encode(), ph.encode()):
                return {'error': 'неверный email или пароль'}
        except Exception:
            return {'error': 'неверный email или пароль'}

    st = secrets.token_urlsafe(48)
    exp = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
    admin['session_token'] = st
    admin['session_expires'] = exp.isoformat() + 'Z'
    save('admin.json', admin)
    return {'ok': True, 'session_token': st, 'session_expires': admin['session_expires']}

def do_logout():
    admin = load('admin.json') or {}
    admin['session_token'] = ''
    admin['session_expires'] = ''
    save('admin.json', admin)
    return {'ok': True}

def do_request_reset():
    email = (PAYLOAD.get('email') or '').strip().lower()
    admin = load('admin.json') or {}
    if email == (admin.get('email') or '').strip().lower():
        token = secrets.token_urlsafe(24)  # ~32 chars
        admin['reset_token'] = hashlib.sha256(token.encode()).hexdigest()
        exp = datetime.datetime.utcnow() + datetime.timedelta(minutes=30)
        admin['reset_expires'] = exp.isoformat() + 'Z'
        admin['token_used'] = False
        save('admin.json', admin)
        link = f'https://iurtyt.github.io/#/reset?token={token}'
        body = (f'Ссылка для сброса пароля: {link}\n\n'
                'Ссылка действительна 30 минут и одноразовая. '
                'Если вы не запрашивали сброс — не переходите, пароль не изменится.')
        try:
            send_mail('Сброс пароля — сайт iurtyt.github.io', body)
        except Exception as e:
            print('SMTP error:', e)
    return {'ok': True, 'message': 'если адрес зарегистрирован — письмо отправлено'}

def do_set_password():
    token = PAYLOAD.get('token') or ''
    password = PAYLOAD.get('password') or ''
    if len(password) < 8:
        return {'error': 'пароль короче 8 символов'}
    admin = load('admin.json') or {}
    if not token:
        return {'error': 'ссылка недействительна или уже использована'}
    th = hashlib.sha256(token.encode()).hexdigest()
    if admin.get('reset_token') != th:
        return {'error': 'ссылка недействительна или уже использована'}
    if admin.get('token_used'):
        return {'error': 'ссылка недействительна или уже использована'}
    exp = parse_iso(admin.get('reset_expires'))
    if not exp or exp < datetime.datetime.utcnow():
        return {'error': 'ссылка недействительна или уже использована'}
    admin['password_hash'] = bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=10)).decode()
    admin['token_used'] = True
    admin['session_token'] = ''
    admin['session_expires'] = ''
    save('admin.json', admin)
    try:
        send_mail('Пароль изменён — iurtyt.github.io',
                  'Пароль изменён. Если это были не вы — обратитесь к владельцу сайта.')
    except Exception as e:
        print('SMTP error:', e)
    return {'ok': True}

def do_confirm_reset():
    token = PAYLOAD.get('token') or ''
    admin = load('admin.json') or {}
    if not token: return {'error': 'ссылка недействительна или уже использована'}
    th = hashlib.sha256(token.encode()).hexdigest()
    if admin.get('reset_token') != th: return {'error': 'ссылка недействительна или уже использована'}
    if admin.get('token_used'): return {'error': 'ссылка недействительна или уже использована'}
    exp = parse_iso(admin.get('reset_expires'))
    if not exp or exp < datetime.datetime.utcnow(): return {'error': 'ссылка недействительна или уже использована'}
    return {'ok': True}

def _gen_id(prefix=''):
    return prefix + secrets.token_hex(6)

def _gen_code():
    return secrets.token_hex(4).upper()  # 8 символов

# ---------- посты ----------
def posts_add():
    items = load('posts.json') or []
    items.append({
        'id': _gen_id('p_'),
        'title': PAYLOAD.get('title', ''),
        'date': PAYLOAD.get('date', now_iso()[:10]),
        'author': PAYLOAD.get('author', ''),
        'body': PAYLOAD.get('body', ''),
        'cover_url': PAYLOAD.get('cover_url', ''),
        'view_count': 0,
        'subscriber_count': 0
    })
    save('posts.json', items)
    return {'ok': True}

def posts_delete():
    items = [x for x in (load('posts.json') or []) if x.get('id') != PAYLOAD.get('id')]
    save('posts.json', items)
    return {'ok': True}

# ---------- объекты ----------
def objects_add():
    items = load('objects.json') or []
    items.append({
        'id': _gen_id('o_'),
        'name': PAYLOAD.get('name', ''),
        'description': PAYLOAD.get('description', ''),
        'price_per_night': PAYLOAD.get('price_per_night', 0),
        'area': PAYLOAD.get('area', 0),
        'rooms': PAYLOAD.get('rooms', 0),
        'beds': PAYLOAD.get('beds', 0),
        'furniture': PAYLOAD.get('furniture') or [],
        'appliances': PAYLOAD.get('appliances') or [],
        'gallery_urls': PAYLOAD.get('gallery_urls') or [],
        'view_count': 0,
        'active': True
    })
    save('objects.json', items)
    return {'ok': True}

def objects_delete():
    items = [x for x in (load('objects.json') or []) if x.get('id') != PAYLOAD.get('id')]
    save('objects.json', items)
    return {'ok': True}

# ---------- услуги ----------
def services_add():
    items = load('services.json') or []
    items.append({
        'id': _gen_id('s_'),
        'name': PAYLOAD.get('name', ''),
        'description': PAYLOAD.get('description', ''),
        'price': PAYLOAD.get('price', 0),
        'duration': PAYLOAD.get('duration', ''),
        'view_count': 0,
        'active': True
    })
    save('services.json', items)
    return {'ok': True}

def services_delete():
    items = [x for x in (load('services.json') or []) if x.get('id') != PAYLOAD.get('id')]
    save('services.json', items)
    return {'ok': True}

# ---------- товары ----------
def products_add():
    items = load('products.json') or []
    items.append({
        'id': _gen_id('pr_'),
        'name': PAYLOAD.get('name', ''),
        'photo_url': PAYLOAD.get('photo_url', ''),
        'price': PAYLOAD.get('price', 0),
        'description': PAYLOAD.get('description', ''),
        'stock': 1, 'sold': False, 'view_count': 0, 'active': True
    })
    save('products.json', items)
    return {'ok': True}

def products_delete():
    items = [x for x in (load('products.json') or []) if x.get('id') != PAYLOAD.get('id')]
    save('products.json', items)
    return {'ok': True}

# ---------- брони ----------
def bookings_new():
    oid = PAYLOAD.get('object_id')
    ci = PAYLOAD.get('check_in'); co = PAYLOAD.get('check_out')
    try:
        d1 = datetime.date.fromisoformat(ci); d2 = datetime.date.fromisoformat(co)
    except Exception:
        return {'error': 'некорректные даты'}
    if (d2 - d1).days < 4:
        return {'error': 'минимум 4 суток'}
    # проверить занятость
    avail = load('availability.json') or []
    taken = {a['date'] for a in avail if a.get('object_id') == oid and a.get('status') == 'booked'}
    cur = d1
    while cur < d2:
        if cur.isoformat() in taken:
            return {'error': f'дата {cur.isoformat()} занята'}
        cur += datetime.timedelta(days=1)
    items = load('bookings.json') or []
    code = _gen_code()
    while any(b.get('code') == code for b in items):
        code = _gen_code()
    items.append({
        'id': _gen_id('b_'),
        'object_id': oid,
        'code': code,
        'guest_name': PAYLOAD.get('guest_name', ''),
        'phone': PAYLOAD.get('phone', ''),
        'email': PAYLOAD.get('email', ''),
        'check_in': ci, 'check_out': co,
        'status': 'new',
        'created_at': now_iso()
    })
    save('bookings.json', items)
    return {'ok': True, 'code': code}

def bookings_confirm():
    bid = PAYLOAD.get('id')
    items = load('bookings.json') or []
    booking = next((b for b in items if b.get('id') == bid), None)
    if not booking: return {'error': 'бронь не найдена'}
    if booking['status'] == 'new':
        booking['status'] = 'confirmed'
        avail = load('availability.json') or []
        d1 = datetime.date.fromisoformat(booking['check_in'])
        d2 = datetime.date.fromisoformat(booking['check_out'])
        cur = d1
        while cur < d2:
            avail.append({
                'id': _gen_id('a_'),
                'object_id': booking['object_id'],
                'date': cur.isoformat(),
                'status': 'booked'
            })
            cur += datetime.timedelta(days=1)
        save('availability.json', avail)
    save('bookings.json', items)
    return {'ok': True}

def bookings_reject():
    items = load('bookings.json') or []
    for b in items:
        if b.get('id') == PAYLOAD.get('id') and b['status'] == 'new':
            b['status'] = 'rejected'
    save('bookings.json', items)
    return {'ok': True}

# ---------- записи на услуги ----------
def appointments_new():
    items = load('appointments.json') or []
    code = _gen_code()
    while any(a.get('code') == code for a in items):
        code = _gen_code()
    items.append({
        'id': _gen_id('ap_'),
        'service_id': PAYLOAD.get('service_id'),
        'code': code,
        'guest_name': PAYLOAD.get('guest_name', ''),
        'phone': PAYLOAD.get('phone', ''),
        'email': PAYLOAD.get('email', ''),
        'date_time': PAYLOAD.get('date_time', ''),
        'status': 'new',
        'source': 'online',
        'created_at': now_iso()
    })
    save('appointments.json', items)
    return {'ok': True, 'code': code}

def appointments_confirm():
    items = load('appointments.json') or []
    for a in items:
        if a.get('id') == PAYLOAD.get('id') and a['status'] == 'new':
            a['status'] = 'confirmed'
    save('appointments.json', items)
    return {'ok': True}

def appointments_reject():
    items = load('appointments.json') or []
    for a in items:
        if a.get('id') == PAYLOAD.get('id') and a['status'] == 'new':
            a['status'] = 'rejected'
    save('appointments.json', items)
    return {'ok': True}

# ---------- покупка ----------
def products_buy():
    pid = PAYLOAD.get('product_id')
    products = load('products.json') or []
    prod = next((p for p in products if p.get('id') == pid), None)
    if not prod: return {'error': 'товар не найден'}
    if prod.get('stock', 0) <= 0 or prod.get('sold'):
        return {'error': 'товар уже продан'}
    # создаём бронь-заявку, при подтверждении обнуляем stock
    items = load('bookings.json') or []
    code = _gen_code()
    while any(b.get('code') == code for b in items):
        code = _gen_code()
    items.append({
        'id': _gen_id('b_'),
        'object_id': pid,  # используем как ссылку
        'code': code,
        'guest_name': PAYLOAD.get('guest_name', ''),
        'phone': PAYLOAD.get('phone', ''),
        'email': PAYLOAD.get('email', ''),
        'check_in': now_iso()[:10],
        'check_out': now_iso()[:10],
        'status': 'new',
        'type': 'product',
        'created_at': now_iso()
    })
    save('bookings.json', items)
    return {'ok': True, 'code': code}

# ---------- просмотры ----------
def view():
    sec = PAYLOAD.get('section'); id_ = PAYLOAD.get('id')
    files_map = {
        'blog': 'posts.json', 'rent': 'objects.json',
        'services': 'services.json', 'shop': 'products.json',
        'files': 'files.json'
    }
    fname = files_map.get(sec)
    if not fname: return {'error': 'неизвестный раздел'}
    items = load(fname) or []
    for it in items:
        if it.get('id') == id_:
            it['view_count'] = (it.get('view_count') or 0) + 1
            save(fname, items)
            return {'ok': True}
    return {'ok': True}

def subscriber_add():
    posts = load('posts.json') or []
    # одно число — глобальный счётчик блога (по первому посту)
    if posts:
        posts[0]['subscriber_count'] = (posts[0].get('subscriber_count') or 0) + 1
    save('posts.json', posts)
    return {'ok': True}

# ---------- контакты ----------
def contacts_upsert():
    sec = PAYLOAD.get('section')
    if sec not in ('blog', 'rent', 'services', 'shop'):
        return {'error': 'неизвестный раздел'}
    c = load('contacts.json') or {}
    c[sec] = {'phone': PAYLOAD.get('phone', ''), 'email': PAYLOAD.get('email', '')}
    save('contacts.json', c)
    return {'ok': True}

# ======================================================================
# ДИСПЕТЧЕР
# ======================================================================

HANDLERS = {
    'login': do_login,
    'logout': do_logout,
    'request_reset': do_request_reset,
    'confirm_reset': do_confirm_reset,
    'set_password': do_set_password,
    'posts_add': posts_add,
    'posts_delete': posts_delete,
    'objects_add': objects_add,
    'objects_delete': objects_delete,
    'services_add': services_add,
    'services_delete': services_delete,
    'products_add': products_add,
    'products_delete': products_delete,
    'bookings_new': bookings_new,
    'bookings_confirm': bookings_confirm,
    'bookings_reject': bookings_reject,
    'appointments_new': appointments_new,
    'appointments_confirm': appointments_confirm,
    'appointments_reject': appointments_reject,
    'products_buy': products_buy,
    'view': view,
    'subscriber_add': subscriber_add,
    'contacts_upsert': contacts_upsert,
}

def main():
    try:
        if not require_session():
            result({'error': 'не авторизован'})
            return
        fn = HANDLERS.get(ACTION)
        if not fn:
            result({'error': f'неизвестное действие: {ACTION}'})
            return
        resp = fn()
        result(resp)
    except Exception as e:
        print(traceback.format_exc())
        result({'error': 'внутренняя ошибка: ' + str(e)})

if __name__ == '__main__':
    main()

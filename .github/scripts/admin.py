#!/usr/bin/env python3
"""
admin.py — исполняется в GitHub Actions (workflow admin.yml).
Все операции записи идут через этот скрипт.
"""
import os, sys, json, base64, uuid, secrets as pysecrets, smtplib, hashlib
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.mime.text import MIMEText
import bcrypt

DATA_DIR = "data"
RESPONSE_DIR = os.path.join(DATA_DIR, "responses")


def now_utc():
    return datetime.now(timezone.utc)


def now_ms():
    return int(now_utc().timestamp() * 1000)


def now_iso():
    return now_utc().isoformat()


def load(name):
    path = os.path.join(DATA_DIR, name)
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save(name, data):
    path = os.path.join(DATA_DIR, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def write_response(req_id, status, result):
    if not req_id:
        return
    os.makedirs(RESPONSE_DIR, exist_ok=True)
    path = os.path.join(RESPONSE_DIR, f"{req_id}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(
            {"status": status, "result": result, "timestamp": now_iso()},
            f, ensure_ascii=False, indent=2,
        )


def gen_code():
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(pysecrets.choice(alphabet) for _ in range(8))


def gen_token(n=64):
    return pysecrets.token_hex(n // 2)


def verify_session(admin, token):
    if not token or not admin:
        return False
    if admin.get("session_token") != token:
        return False
    exp = admin.get("session_expires", 0)
    if exp and exp < now_ms():
        return False
    return True


def check_rate_limit(key_hash):
    rate = load("rate_limit.json") or []
    now = now_ms()
    window = 15 * 60 * 1000
    for entry in rate:
        if entry.get("key_hash") == key_hash:
            if now - entry.get("window_start", 0) < window:
                if entry.get("attempts", 0) >= 5:
                    return False
                entry["attempts"] = entry.get("attempts", 0) + 1
                save("rate_limit.json", rate)
                return True
            entry["attempts"] = 1
            entry["window_start"] = now
            save("rate_limit.json", rate)
            return True
    rate.append({"key_hash": key_hash, "attempts": 1, "window_start": now})
    save("rate_limit.json", rate)
    return True


def send_email(to_addr, subject, body):
    user = os.environ.get("SMTP_USER")
    pw = os.environ.get("SMTP_PASS")
    if not user or not pw:
        print("SMTP not configured")
        return False
    msg = MIMEText(body, "plain", "utf-8")
    msg["Subject"] = subject
    msg["From"] = user
    msg["To"] = to_addr
    try:
        with smtplib.SMTP_SSL("smtp.yandex.ru", 465) as s:
            s.login(user, pw)
            s.send_message(msg)
        return True
    except Exception as e:
        print("SMTP error:", e)
        return False


def list_dates(start_iso, end_iso):
    d = datetime.fromisoformat(start_iso).date()
    end = datetime.fromisoformat(end_iso).date()
    out = []
    while d < end:
        out.append(d.isoformat())
        d += timedelta(days=1)
    return out


# ─── Обработчики ─────────────────────────────────────────────────────────
def h_login(admin, payload, req_id):
    email = payload.get("email", "")
    password = payload.get("password", "")
    device_key = payload.get("device_key", "unknown")
    key_hash = hashlib.sha256(device_key.encode()).hexdigest()[:32]

    if not check_rate_limit(key_hash):
        write_response(req_id, "error", {"error": "слишком много попыток, попробуйте через 15 минут"})
        return

    ph = admin.get("password_hash", "")
    if email != admin.get("email") or not ph:
        write_response(req_id, "error", {"error": "неверный email или пароль"})
        return
    try:
        ok = bcrypt.checkpw(password.encode("utf-8"), ph.encode("utf-8"))
    except Exception:
        ok = False
    if not ok:
        write_response(req_id, "error", {"error": "неверный email или пароль"})
        return

    token = gen_token()
    expires = now_ms() + 8 * 3600 * 1000
    admin["session_token"] = token
    admin["session_expires"] = expires
    save("admin.json", admin)
    write_response(req_id, "ok", {"session_token": token, "expires_at": expires})


def h_logout(admin, session_token, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    admin["session_token"] = ""
    admin["session_expires"] = 0
    save("admin.json", admin)
    write_response(req_id, "ok", {})


def h_request_reset(admin, payload, req_id):
    email = payload.get("email", "")
    if email != admin.get("email"):
        write_response(req_id, "ok", {"sent": False})
        return
    token = pysecrets.token_hex(16)
    admin["reset_token"] = token
    admin["reset_expires"] = now_ms() + 30 * 60 * 1000
    admin["token_used"] = False
    save("admin.json", admin)

    site = os.environ.get("SITE_URL", "https://iurtyt.github.io")
    link = f"{site}/#/reset?token={token}"
    body = (
        f"Ссылка для сброса пароля:\n{link}\n\n"
        "Ссылка действительна 30 минут и одноразовая. "
        "Если вы не запрашивали сброс — не переходите, пароль не изменится."
    )
    send_email(admin["email"], "Сброс пароля — сайт iurtyt.github.io", body)
    write_response(req_id, "ok", {"sent": True})


def h_set_password(admin, payload, req_id):
    token = payload.get("token", "")
    password = payload.get("password", "")
    if len(password) < 8:
        write_response(req_id, "error", {"error": "минимум 8 символов"})
        return
    if not admin.get("reset_token") or admin.get("reset_token") != token:
        write_response(req_id, "error", {"error": "ссылка недействительна или уже использована"})
        return
    if admin.get("token_used") or admin.get("reset_expires", 0) < now_ms():
        write_response(req_id, "error", {"error": "ссылка недействительна или уже использована"})
        return
    new_hash = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")
    admin["password_hash"] = new_hash
    admin["token_used"] = True
    admin["session_token"] = ""
    admin["session_expires"] = 0
    save("admin.json", admin)

    send_email(
        admin["email"],
        "Пароль изменён — сайт iurtyt.github.io",
        "Пароль изменён. Если это были не вы — обратитесь к владельцу сайта.",
    )
    write_response(req_id, "ok", {})


def h_crud(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    entity = payload.get("entity")
    op = payload.get("op")
    data = payload.get("data", {})
    if entity not in ("posts", "objects", "services", "products"):
        write_response(req_id, "error", {"error": "неизвестная сущность"})
        return
    items = load(f"{entity}.json") or []
    if op == "create":
        data.setdefault("id", gen_code())
        data.setdefault("view_count", 0)
        data.setdefault("active", True)
        if entity == "posts":
            data.setdefault("subscriber_count", 0)
        items.append(data)
    elif op == "update":
        for i, it in enumerate(items):
            if it.get("id") == data.get("id"):
                items[i] = {**it, **data}
                break
    elif op == "delete":
        items = [it for it in items if it.get("id") != data.get("id")]
    else:
        write_response(req_id, "error", {"error": "неизвестная операция"})
        return
    save(f"{entity}.json", items)
    write_response(req_id, "ok", {"count": len(items)})


def h_view(payload, req_id):
    entity = payload.get("entity")
    item_id = payload.get("id")
    if entity not in ("posts", "objects", "services", "products", "files"):
        write_response(req_id, "ok", {})
        return
    items = load(f"{entity}.json") or []
    for it in items:
        if it.get("id") == item_id:
            it["view_count"] = (it.get("view_count") or 0) + 1
            break
    save(f"{entity}.json", items)
    write_response(req_id, "ok", {})


def h_view_batch(payload, req_id):
    batch = payload.get("batch", {})
    if not isinstance(batch, dict):
        write_response(req_id, "error", {"error": "bad batch"})
        return
    allowed = {"posts", "objects", "services", "products", "files"}
    changed = 0
    for entity, ids in batch.items():
        if entity not in allowed or not isinstance(ids, list):
            continue
        items = load(f"{entity}.json") or []
        counts = Counter(ids)
        for it in items:
            c = counts.get(it.get("id"), 0)
            if c > 0:
                it["view_count"] = (it.get("view_count") or 0) + c
                changed += c
        save(f"{entity}.json", items)
    write_response(req_id, "ok", {"incremented": changed})


def h_subscriber_add(payload, req_id):
    post_id = payload.get("post_id")
    posts = load("posts.json") or []
    for p in posts:
        if p.get("id") == post_id:
            p["subscriber_count"] = (p.get("subscriber_count") or 0) + 1
            break
    save("posts.json", posts)
    write_response(req_id, "ok", {})


def h_booking_create(payload, req_id):
    objects = load("objects.json") or []
    obj = next((o for o in objects if o.get("id") == payload.get("object_id")), None)
    if not obj:
        write_response(req_id, "error", {"error": "объект не найден"})
        return
    ci, co = payload.get("check_in"), payload.get("check_out")
    if not ci or not co:
        write_response(req_id, "error", {"error": "нужны даты"})
        return
    try:
        n = (datetime.fromisoformat(co).date() - datetime.fromisoformat(ci).date()).days
    except Exception:
        write_response(req_id, "error", {"error": "некорректные даты"})
        return
    if n < 4:
        write_response(req_id, "error", {"error": "минимум 4 суток"})
        return

    avail = load("availability.json") or []
    booked = {a["date"] for a in avail if a.get("object_id") == obj["id"] and a.get("status") == "booked"}
    for d in list_dates(ci, co):
        if d in booked:
            write_response(req_id, "error", {"error": f"дата {d} занята"})
            return

    bookings = load("bookings.json") or []
    code = gen_code()
    while any(b.get("code") == code for b in bookings):
        code = gen_code()
    booking = {
        "id": gen_code(),
        "object_id": obj["id"],
        "code": code,
        "guest_name": payload.get("guest_name", ""),
        "phone": payload.get("phone", ""),
        "email": payload.get("email", ""),
        "check_in": ci,
        "check_out": co,
        "status": "new",
        "created_at": now_iso(),
    }
    bookings.append(booking)
    save("bookings.json", bookings)
    write_response(req_id, "ok", {"code": code, "id": booking["id"]})


def h_booking_confirm(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    bookings = load("bookings.json") or []
    b = next((x for x in bookings if x.get("id") == payload.get("id")), None)
    if not b:
        write_response(req_id, "error", {"error": "бронь не найдена"})
        return
    b["status"] = "confirmed"
    save("bookings.json", bookings)
    avail = load("availability.json") or []
    avail = [a for a in avail if not (a.get("booking_id") == b["id"])]
    for d in list_dates(b["check_in"], b["check_out"]):
        avail.append({
            "id": gen_code(), "object_id": b["object_id"], "date": d,
            "status": "booked", "booking_id": b["id"],
        })
    save("availability.json", avail)
    write_response(req_id, "ok", {})


def h_booking_reject(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    bookings = load("bookings.json") or []
    b = next((x for x in bookings if x.get("id") == payload.get("id")), None)
    if not b:
        write_response(req_id, "error", {"error": "бронь не найдена"})
        return
    b["status"] = "rejected"
    save("bookings.json", bookings)
    avail = load("availability.json") or []
    avail = [a for a in avail if a.get("booking_id") != b["id"]]
    save("availability.json", avail)
    write_response(req_id, "ok", {})


def h_booking_delete(admin, session_token, payload, req_id):
    """Удалить бронь и её занятые даты из availability.json."""
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    bid = payload.get("id")
    if not bid:
        write_response(req_id, "error", {"error": "не указан id"})
        return
    bookings = load("bookings.json") or []
    before = len(bookings)
    bookings = [b for b in bookings if b.get("id") != bid]
    if len(bookings) == before:
        write_response(req_id, "error", {"error": "бронь не найдена"})
        return
    save("bookings.json", bookings)
    avail = load("availability.json") or []
    avail = [a for a in avail if a.get("booking_id") != bid]
    save("availability.json", avail)
    write_response(req_id, "ok", {"deleted": bid})


def h_bookings_clear(admin, session_token, payload, req_id):
    """Удалить все брони и освободить все даты."""
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    save("bookings.json", [])
    save("availability.json", [])
    write_response(req_id, "ok", {"cleared": True})


def h_appointment_create(payload, req_id):
    services = load("services.json") or []
    svc = next((s for s in services if s.get("id") == payload.get("service_id")), None)
    if not svc:
        write_response(req_id, "error", {"error": "услуга не найдена"})
        return
    apps = load("appointments.json") or []
    code = gen_code()
    while any(a.get("code") == code for a in apps):
        code = gen_code()
    app = {
        "id": gen_code(), "service_id": svc["id"], "code": code,
        "guest_name": payload.get("guest_name", ""),
        "phone": payload.get("phone", ""),
        "email": payload.get("email", ""),
        "date_time": payload.get("date_time", ""),
        "status": "new", "source": "online", "created_at": now_iso(),
    }
    apps.append(app)
    save("appointments.json", apps)
    write_response(req_id, "ok", {"code": code, "id": app["id"]})


def h_appointment_offline(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    services = load("services.json") or []
    svc = next((s for s in services if s.get("id") == payload.get("service_id")), None)
    if not svc:
        write_response(req_id, "error", {"error": "услуга не найдена"})
        return
    apps = load("appointments.json") or []
    code = gen_code()
    while any(a.get("code") == code for a in apps):
        code = gen_code()
    app = {
        "id": gen_code(), "service_id": svc["id"], "code": code,
        "guest_name": payload.get("guest_name", ""),
        "phone": payload.get("phone", ""),
        "email": payload.get("email", ""),
        "date_time": payload.get("date_time", ""),
        "status": "confirmed", "source": "offline", "created_at": now_iso(),
    }
    apps.append(app)
    save("appointments.json", apps)
    write_response(req_id, "ok", {"code": code, "id": app["id"]})


def h_appointment_confirm(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    apps = load("appointments.json") or []
    a = next((x for x in apps if x.get("id") == payload.get("id")), None)
    if not a:
        write_response(req_id, "error", {"error": "запись не найдена"})
        return
    a["status"] = "confirmed"
    save("appointments.json", apps)
    write_response(req_id, "ok", {})


def h_appointment_reject(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    apps = load("appointments.json") or []
    a = next((x for x in apps if x.get("id") == payload.get("id")), None)
    if not a:
        write_response(req_id, "error", {"error": "запись не найдена"})
        return
    a["status"] = "rejected"
    save("appointments.json", apps)
    write_response(req_id, "ok", {})


def h_purchase_create(payload, req_id):
    products = load("products.json") or []
    p = next((x for x in products if x.get("id") == payload.get("product_id")), None)
    if not p:
        write_response(req_id, "error", {"error": "товар не найден"})
        return
    if p.get("sold") or p.get("stock", 0) <= 0:
        write_response(req_id, "error", {"error": "товар уже продан"})
        return
    purchases = load("purchases.json") or []
    code = gen_code()
    while any(x.get("code") == code for x in purchases):
        code = gen_code()
    purchase = {
        "id": gen_code(), "product_id": p["id"], "code": code,
        "guest_name": payload.get("guest_name", ""),
        "phone": payload.get("phone", ""),
        "email": payload.get("email", ""),
        "status": "new", "created_at": now_iso(),
    }
    purchases.append(purchase)
    save("purchases.json", purchases)
    write_response(req_id, "ok", {"code": code, "id": purchase["id"]})


def h_purchase_confirm(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    purchases = load("purchases.json") or []
    pu = next((x for x in purchases if x.get("id") == payload.get("id")), None)
    if not pu:
        write_response(req_id, "error", {"error": "покупка не найдена"})
        return
    pu["status"] = "confirmed"
    save("purchases.json", purchases)
    products = load("products.json") or []
    for p in products:
        if p.get("id") == pu["product_id"]:
            p["stock"] = 0
            p["sold"] = True
            p["active"] = False
            break
    save("products.json", products)
    write_response(req_id, "ok", {})


def h_purchase_reject(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    purchases = load("purchases.json") or []
    pu = next((x for x in purchases if x.get("id") == payload.get("id")), None)
    if not pu:
        write_response(req_id, "error", {"error": "покупка не найдена"})
        return
    pu["status"] = "rejected"
    save("purchases.json", purchases)
    write_response(req_id, "ok", {})


def h_contacts_upsert(admin, session_token, payload, req_id):
    if not verify_session(admin, session_token):
        write_response(req_id, "error", {"error": "не авторизован"})
        return
    save("contacts.json", payload)
    write_response(req_id, "ok", {})


# ─── main ────────────────────────────────────────────────────────────────
def main():
    action = os.environ.get("ACTION", "")
    payload_b64 = os.environ.get("PAYLOAD_B64", "")
    session_token = os.environ.get("SESSION_TOKEN", "")
    req_id = os.environ.get("REQUEST_ID", "")
    payload = {}
    if payload_b64:
        try:
            payload = json.loads(base64.b64decode(payload_b64).decode("utf-8"))
        except Exception as e:
            write_response(req_id, "error", {"error": f"bad payload: {e}"})
            sys.exit(1)

    admin = load("admin.json")
    if admin is None:
        admin = {
            "email": "jijov@yandex.ru", "password_hash": "",
            "reset_token": "", "reset_expires": 0, "token_used": True,
            "session_token": "", "session_expires": 0,
        }

    try:
        if action == "login":
            h_login(admin, payload, req_id)
        elif action == "logout":
            h_logout(admin, session_token, req_id)
        elif action == "request_reset":
            h_request_reset(admin, payload, req_id)
        elif action == "set_password":
            h_set_password(admin, payload, req_id)
        elif action == "crud":
            h_crud(admin, session_token, payload, req_id)
        elif action == "view":
            h_view(payload, req_id)
        elif action == "view_batch":
            h_view_batch(payload, req_id)
        elif action == "subscriber_add":
            h_subscriber_add(payload, req_id)
        elif action == "booking_create":
            h_booking_create(payload, req_id)
        elif action == "booking_confirm":
            h_booking_confirm(admin, session_token, payload, req_id)
        elif action == "booking_reject":
            h_booking_reject(admin, session_token, payload, req_id)
        elif action == "booking_delete":
            h_booking_delete(admin, session_token, payload, req_id)
        elif action == "bookings_clear":
            h_bookings_clear(admin, session_token, payload, req_id)
        elif action == "appointment_create":
            h_appointment_create(payload, req_id)
        elif action == "appointment_offline":
            h_appointment_offline(admin, session_token, payload, req_id)
        elif action == "appointment_confirm":
            h_appointment_confirm(admin, session_token, payload, req_id)
        elif action == "appointment_reject":
            h_appointment_reject(admin, session_token, payload, req_id)
        elif action == "purchase_create":
            h_purchase_create(payload, req_id)
        elif action == "purchase_confirm":
            h_purchase_confirm(admin, session_token, payload, req_id)
        elif action == "purchase_reject":
            h_purchase_reject(admin, session_token, payload, req_id)
        elif action == "contacts_upsert":
            h_contacts_upsert(admin, session_token, payload, req_id)
        else:
            write_response(req_id, "error", {"error": f"unknown action: {action}"})
    except Exception as e:
        write_response(req_id, "error", {"error": str(e)})
        raise


if __name__ == "__main__":
    main()

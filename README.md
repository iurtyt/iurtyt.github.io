# iurtyt.github.io

Лёгкий статический сайт: Блог, Посуточная аренда, Услуги, Продаю.
Публикация — GitHub Pages. Все данные — JSON в этом же репозитории.
Запись — только через GitHub Actions (`workflow_dispatch`).

## 1. Развёртывание (по шагам)

1. **Создайте публичный репозиторий** `iurtyt/iurtyt.github.io` (имя строго `<account>.github.io`, ветка `main`).
2. **Загрузите файлы** из этой поставки: `index.html`, `styles.css`, `app.js`, `data/`, `.github/`.
3. **Pages:** Settings → Pages → Source: `main`, папка `/ (root)`. Через ~1–10 минут сайт будет на `https://iurtyt.github.io`.
4. **Secrets:** Settings → Secrets and variables → Actions → New repository secret:
   - `SMTP_USER` = `jijov@yandex.ru`
   - `SMTP_PASS` = пароль приложения Яндекс.Почты
   (Пароль приложения создаётся в Яндекс ID → Безопасность → Пароли приложений → Почта.)
5. **Actions:** в Settings → Actions → General разрешите `Read and write permissions` (workflow нужны для коммитов).
6. **Dispatch-токен (PAT):** Profile → Settings → Developer settings → Personal access tokens → Fine-grained tokens → New:
   - Repository access: `iurtyt/iurtyt.github.io`
   - Permissions: `Actions: Read and write`, `Contents: Read`
   - Скопируйте токен.
7. **Первый вход:**
   - Откройте сайт, нажмите **Alt+B** (или долгий тап 3 с по логотипу).
   - Email: `jijov@yandex.ru`, пароль: **любой** (первый вход: `password_hash = "PLACEHOLDER"` — любой пароль устанавливается как постоянный).
   - В админке → Настройки → вставьте dispatch-токен, сохраните.
   - Смените пароль: «Забыли пароль?» → письмо на `jijov@yandex.ru` → ссылка → новый пароль.

> ⚠️ Сразу после первого входа смените пароль через «Забыли пароль?» — временный пароль при первом входе становится постоянным.

## 2. Открытие админки

- **Alt+B** на любой странице — форма входа (кнопки «Вход» нет).
- Мобильные без клавиатуры: **долгий тап (3 с) по логотипу** в шапке.
- После входа — `/#/admin`.
- Прямой заход на `/#/admin` без сессии → форма входа.
- Выход — кнопка «Выйти» в админке.

## 3. Структура данных (`data/`)

| Файл | Назначение |
|------|-----------|
| `posts.json` | Посты блога |
| `objects.json` | Объекты аренды |
| `availability.json` | Занятость дат (booked/free) |
| `bookings.json` | Брони (аренда + покупки товаров) |
| `services.json` | Услуги |
| `appointments.json` | Записи на услуги |
| `products.json` | Товары «Продаю» |
| `files.json` | Прикреплённые файлы |
| `contacts.json` | Телефон/почта по разделам |
| `admin.json` | email, password_hash (bcrypt), reset_token, session_token |
| `rate_limit.json` | Ограничение попыток входа |
| `last_action.json` | Результат последнего вызова workflow |
| `ping.txt` | Активность (ping.yml) |

Файлы: `data/blog/files/`, `data/rent/files/`, `data/services/files/`, `data/shop/files/`.

## 4. Смена почты администратора

Отредактируйте `data/admin.json` → поле `email`, один коммит. Письма сброса всегда идут на этот email.

## 5. Смена пароля

1. Alt+B → «Забыли пароль?» → введите email.
2. На `jijov@yandex.ru` придёт письмо со ссылкой (действует 30 минут, одноразовая).
3. Перейдите по ссылке → введите новый пароль (мин. 8 символов).
4. Придёт подтверждение на тот же адрес.

## 6. Восстановление из git

История коммитов — единственная резервная копия. Откат:

```bash
git revert <commit>
# или вернуть файл из нужной версии:
git checkout <commit> -- data/posts.json
git commit -m "restore posts"
git push

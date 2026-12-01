# Разработка и локальный стенд

Команды выполняются из корня репозитория, за исключением примеров с `cd frontend`. Для полного локального запуска нужен Docker с Compose v2. Для разработки вне контейнеров используйте Python 3.12+ с `uv` и Node.js 22.12+.

## Управление Compose

```sh
docker compose up --build --wait
docker compose ps
docker compose logs --tail 100 api web
docker compose down
```

Caddy и API доступны только на локальном интерфейсе. По умолчанию веб-интерфейс слушает `127.0.0.1:8080`, API — `127.0.0.1:8000`. PostgreSQL доступен внутри сети Compose. `down` останавливает сервисы, том с данными сохраняется.

Для своих настроек скопируйте [`.env.example`](../.env.example) в `.env`. Можно задать `WEB_PORT`, `API_PORT`, реквизиты PostgreSQL и `POSTCODE_DEMO`. Миграции применяются при запуске API. При `POSTCODE_DEMO=1` загрузчик добавляет демо в базу, где ещё нет пользователей и отделений.

Отдельное имя проекта и свободные порты позволяют начать с чистой базы и сохранить существующий стенд.

```sh
POSTCODE_DEMO=0 WEB_PORT=18080 API_PORT=18000 docker compose -p energobalans-empty up --build --wait
docker compose -p energobalans-empty exec api python -m app.cli create-user admin
```

Команда создания администратора запросит пароль интерактивно. Откройте `http://localhost:18080/` и войдите под новой учётной записью. Если включить `POSTCODE_DEMO=0` в уже инициализированном проекте, данные и пользователи в томе сохранятся.

## Фронтенд с Vite

Поднимите API и PostgreSQL.

```sh
docker compose up --build --wait api
```

В другом терминале установите зависимости и запустите Vite.

```sh
cd frontend
npm ci
npm run dev
```

Vite выводит адрес в терминал. Обычно это `http://localhost:5173/`. Запросы к `/api` и `/healthz` проксируются на `http://127.0.0.1:8000`. Для другого порта задайте `POSTCODE_API_PROXY_TARGET`, например в `frontend/.env.local`.

```dotenv
POSTCODE_API_PROXY_TARGET=http://127.0.0.1:18000
```

В `frontend/` команда `npm run build` проверяет типы и собирает приложение, `npm run preview` запускает локальный предпросмотр сборки. Детальная карта использует тайлы OpenStreetMap. В сборку входят контуры регионов и обзорная подложка Natural Earth. При недоступности тайлов по точкам отделений по-прежнему можно открыть карточки. [Условия Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) · [Правила использования тайлов OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/)

## Тесты

Установите зависимости из lock-файла и запустите тесты Python.

```sh
uv sync --locked
uv run --locked python -m pytest -q
```

Интеграционным тестам нужна отдельная PostgreSQL 17 с правом создавать схемы. Задайте `TEST_DATABASE_URL` в формате `postgresql+psycopg://user:password@host:port/database` перед запуском. Без переменной проверки, требующие PostgreSQL, будут пропущены.

Проверки интерфейса выполняются из `frontend/`.

```sh
npm ci
npx playwright install chromium
npm test
```

Playwright сам запускает Vite на порту `5193` и подставляет ответы API. Для системного браузера укажите `POSTCODE_CHROMIUM_PATH`. Сценарий с реальным API и БД проверяйте на локальном стенде по [руководству пользователя](user-guide.md).

GitHub Actions запускает тесты Python с PostgreSQL, собирает Compose и проверяет `/healthz`, маршрутизацию интерфейса, авторизацию и демонстрационную сводку. Workflow запускается для PR и пушей в `main`, а также вручную. [Конфигурация CI](../.github/workflows/ci.yml)

## Диагностика

| Симптом | Что проверить |
| --- | --- |
| Compose сообщает, что не может подключиться к Docker | Запущен ли Docker Engine или Docker Desktop и есть ли доступ к сокету. |
| Порт занят | Укажите свободный `WEB_PORT` или `API_PORT` в `.env`. Для Vite при необходимости обновите адрес прокси. |
| Интерфейс не открывается | Выполните `docker compose ps` и `docker compose logs --tail 100 db api web`. Откройте `http://localhost:8080/healthz`. |
| Демо-логин не подходит | Проверьте `POSTCODE_DEMO` и выбранный проект Compose. В существующей базе загрузчик пропускает инициализацию. |
| В карточке есть учёт, а прогноза нет | Проверьте ресурс, период и статус расчёта. Пакетный импорт и правила актуальности описаны в [контракте аналитики](backend-contract.md#приём-результата-ds-и-аналитика-карточки). |

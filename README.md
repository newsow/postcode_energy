# Энергоэффективность отделений почтовой связи

## Запуск проекта

Понадобятся Docker с Compose и Node.js 22.12 или новее.

**Терминал 1. API и PostgreSQL**

В корне репозитория выполните:

```sh
docker compose up -d --build
curl -fsS http://localhost:8000/healthz
```

Ответ `{"status":"ok"}` означает, что API и база готовы. Если API ещё запускается, повторите проверку. Миграции применяются при старте. Данные сохраняются в Docker volume.

На первом запуске создайте администратора. Команда попросит ввести пароль и подтвердить его.

```sh
docker compose exec api python -m app.cli create-user admin
```

**Терминал 2. Фронтенд**

В корне репозитория выполните:

```sh
cd frontend
npm ci
npm run dev
```

Откройте [http://localhost:5173/](http://localhost:5173/) и войдите под созданным администратором. В «Карточках отделений» можно завести регион, тип, отделение и счётчик. В «Доступах» можно создать пользователей и назначить им роли.

На чистой базе реестр пуст. Если хотите сразу посмотреть готовую аналитику, загрузите [тестовые данные для отопления, электричества и воды](frontend/README.md#проверка-на-синтетических-данных) в отдельную локальную базу. [Подробности о ролях и фронтенде](frontend/README.md).

Для проверки интерфейса с данными на VM запустите [локальный фронтенд с API на VM](frontend/README.md#локальный-фронтенд-с-api-на-vm).

## API и обмен с DS

[Документация Swagger](http://localhost:8000/docs) доступна после запуска API. Для запросов используйте токен из `POST /api/v1/auth/login`. В Swagger его можно ввести через **Authorize**. Локальные настройки PostgreSQL, порта API и CORS можно задать в `.env` по примеру `.env.example`.

Выгрузите измеренные интервалы отделения для расчёта DS:

```sh
docker compose exec -T api python -m app.cli export-ds --office-id pilot-183038 > heating.jsonl
```

Идентификатор `pilot-183038` относится к тестовому набору отопления. Для своего отделения подставьте его идентификатор. Передайте выгрузку в DS и загрузите полученный JSON:

```sh
docker compose exec -T api python -m app.cli import-ds - < result.json
```

Результат доступен через `GET /api/v1/offices/{office_id}/analytics` с теми же параметрами периода и ресурса, что и у `/consumption`.

[Контракты HTTP и DS](docs/backend-contract.md) · [Контекст проекта](context.md)

## Деплой

[GitHub Actions и развёртывание на postcode-vm](deploy/README.md).

## Проверки

```sh
docker compose config --quiet
uv sync --locked
uv run python -m pytest
TEST_DATABASE_URL=postgresql+psycopg://user:password@localhost/test_db uv run python -m pytest
```

Интеграционные проверки используют отдельную PostgreSQL с правами на создание схемы и расширения `btree_gist`. Они создают уникальную схему на тест и удаляют её после проверки. Без `TEST_DATABASE_URL` тесты, которым нужна база, пропускаются.

# Энергоэффективность отделений почтовой связи

## Запуск backend

Требуются Docker и Docker Compose. Из корня репозитория:

```sh
docker compose up --build
```

API доступен по адресу `http://localhost:8000`, Swagger — по `/docs`, проверка готовности — по `/healthz`. Миграции применяются при запуске API. База хранится в именованном volume. Локальные настройки и адреса фронтенда можно задать в `.env` по примеру `.env.example`.

Создайте администратора с помощью интерактивной команды и загрузите демонстрационные данные:

```sh
docker compose exec api python -m app.cli create-user admin
docker compose exec api python -m app.cli seed-demo
```

Пароль задаётся при создании аккаунта. Другие роли можно создать той же командой с `--role` и соответствующим `--office-id` или `--region-id`. Для локальной проверки откройте Swagger, вызовите `POST /api/v1/auth/login` и введите полученный `access_token` через **Authorize**. Посмотрите январь 2025 года для `demo-145` и `demo-fixed` через `GET /api/v1/offices/{office_id}/consumption` с ресурсом `heat`.

Выгрузка физического расхода в пакет для аналитики:

```sh
docker compose exec -T api python -m app.cli export-ds --office-id demo-145 > heating.jsonl
```

Для обмена с DS повторите `seed-demo`, передайте свежую выгрузку и загрузите полученный JSON:

```sh
docker compose exec -T api python -m app.cli import-ds - < result.json
```

Результат доступен через `GET /api/v1/offices/{office_id}/analytics` с теми же параметрами периода и ресурса, что и у `/consumption`.

[Контракты HTTP и DS](docs/backend-contract.md) · [Контекст проекта](context.md)

## Проверки

```sh
docker compose config --quiet
uv sync --locked
uv run python -m pytest
TEST_DATABASE_URL=postgresql+psycopg://user:password@localhost/test_db uv run python -m pytest
```

Интеграционные проверки используют отдельную пустую PostgreSQL с правами на создание схемы и расширения `btree_gist`. Они создают уникальную схему на тест и удаляют её после проверки. Без `TEST_DATABASE_URL` выполняется проверка OpenAPI и авторизации без подключения к БД.

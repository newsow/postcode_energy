# Почта.Энерго — фронтенд

## Запуск

Нужны Node.js 22.12 или новее и запущенный backend. Поднимите API и PostgreSQL и создайте администратора по [инструкции проекта](../README.md#запуск-проекта).

```sh
cd frontend
npm ci
npm run dev
```

Откройте [http://localhost:5173/](http://localhost:5173/) и войдите под учётной записью backend. Vite проксирует `/api` на `http://127.0.0.1:8000`. При публикации настройте такой же прокси или передайте `VITE_API_URL` при сборке и разрешите origin в `CORS_ORIGINS`.

```sh
npm run build
npm run preview
```

## Кто что видит

| Роль | Что можно сделать |
| --- | --- |
| Администратор | Создавать пользователей, назначать роли, заводить отделения и счётчики, настраивать поля паспорта. |
| Руководитель сети | Смотреть карту и сводку по стране, открывать регионы и отделения, сравнивать показатели. |
| Руководитель региона | Смотреть карту и отделения своего региона, сравнивать показатели, назначать работы инженерам. |
| Руководитель отделения | Смотреть паспорт и аналитику своего отделения, назначать работы по нему. |
| Инженер | Видеть назначенные ему работы в календаре, открывать карточку выезда и записывать результат. |
| Оператор | Вносить показания счётчиков своего отделения. |

В разделе «Карточки отделений» сначала добавьте регион и тип отделения. Создайте карточку, подключите ресурс и счётчик. «Поля паспорта» позволяют добавить текстовые, числовые поля или даты. Поля появятся в паспорте каждого отделения. Затем создайте учётные записи. Расчёты появляются после обработки показаний и импорта результата DS.

Для отдельной учётной записи руководителя сети можно выполнить `docker compose exec api python -m app.cli create-user network-manager --role network_manager`. Для новых инженеров в «Доступах» выберите регион, в котором им назначают работы.

## Проверка на синтетических данных

Для этого примера запустите отдельный проект Compose. Он создаст свою базу и откроет API на порту 8001. Команды ниже выполняются из корня репозитория в Bash.

```sh
API_PORT=8001 docker compose -p postcode-demo up -d --build
curl -fsS http://localhost:8001/healthz
```

После ответа `{"status":"ok"}` создайте две учётные записи. Вы задаёте пароли при запуске команд.

```sh
docker compose -p postcode-demo exec api python -m app.cli create-user admin
docker compose -p postcode-demo exec api python -m app.cli create-user network-manager --role network_manager
```

Один раз загрузите реестр, приборы и показания из тестовых пакетов, затем импортируйте готовые расчёты.

```sh
(
set -euo pipefail
for seed in ds/card-handoff/seed.sql ds/expanded/handoff/seed.sql; do
  docker compose -p postcode-demo exec -T db sh -c \
    'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$seed"
done

for result in ds/card-handoff/analytics-2025-02.json ds/card-handoff/analytics-2025-03.json \
  ds/expanded/handoff/electricity-2025-06.json ds/expanded/handoff/water-2025-06.draft.json \
  ds/expanded/handoff/water-2025-07.draft.json; do
  docker compose -p postcode-demo exec -T api python -m app.cli import-ds - < "$result"
done

docker compose -p postcode-demo exec -T api python -c '
import json
import sys

result = json.load(sys.stdin)
result.update(data_status="unavailable", model_type="basic",
              model_version="pilot-heat-handoff", calculated_at="2026-11-26T12:00:00Z")
print(json.dumps(result))
' < ds/card-handoff/unavailable-2025-01.json |
  docker compose -p postcode-demo exec -T api python -m app.cli import-ds -
)
```

Запустите фронтенд с адресом тестового API и войдите как `network-manager`. При стандартных настройках CORS открывайте адрес с именем `localhost`.

```sh
cd frontend
npm ci
VITE_API_URL=http://localhost:8001 npm run dev
```

Откройте [http://localhost:5173/](http://localhost:5173/) и перейдите в «Отделения». Выберите ресурс и месяц в карточке.

| Отделение и период | Что проверить в карточке |
| --- | --- |
| `pilot-183038`, отопление, февраль и март 2025 | В феврале есть гипотеза перегрева. В марте расход в ожидаемом диапазоне. |
| `pilot-422540`, отопление, январь 2025 | Пояснение про общедомовой счётчик. |
| `pilot-184635`, электричество, июнь 2025 | Факт 3 373,99 кВт·ч, ожидание 3 354,12 кВт·ч, 8 аналогов и статус «Устойчиво выше аналогов». |
| `pilot-184635`, вода, июнь и июль 2025 | 16,72 и 22,12 м³, 3 026 и 4 155 посетителей, 5,53 и 5,32 л на посетителя. |

В тестовых пакетах отделения доступны через реестр. Для точки на карте нужны координаты в паспорте, а для привязки к контуру региона — название субъекта или его код в реестре. Источники данных и ожидаемые ответы описаны в [пакете отопления](../ds/card-handoff/README.md) и [пакете электричества и воды](../ds/expanded/handoff/README.md).

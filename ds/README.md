# Аналитика и воспроизведение

Здесь находятся расчёты ожидаемого расхода и сравнения с аналогами, синтетические данные для проверки и примеры обмена с API. Показания и условия оплаты хранятся в PostgreSQL. Пакетный расчёт получает готовые интервалы, а API сохраняет результаты и применяет действующие тарифы при выдаче. Границы интервалов, версии входов и причины недоступности описаны в [контракте API](../docs/backend-contract.md#пакетный-вход-ds).

| Материал | Что в нём |
| --- | --- |
| [Пилот на 20 отделениях](pilot/README.md) | Источники и сценарии генерации, выбор линейной модели отопления, пакетные расчёты и базовые модели электричества и воды. |
| [Пилот на 120 отделениях](expanded/README.md) | Оценка устойчивого перерасхода, сравнение с аналогами и проверка чувствительности к seed. |
| [Руководство пользователя](../docs/user-guide.md#расход-начисления-и-экономия) | Периоды и ожидаемые результаты на локальном демо. |

Метрики относятся к синтетическим показаниям. При разборе отклонений учитывайте границу учёта, полноту данных и сопоставимость периода. Денежная оценка зависит от условий оплаты, а сигнал модели даёт основание для проверки.

## Автономный пример отопления

Из корня репозитория запустите команду с Python 3.10 или новее. Используются только стандартная библиотека и сохранённые данные.

```sh
python ds/heat_demo.py --interval ds/examples/demo_145_interval.json
```

За январь 2025 года разность накопительных показаний даёт 26,8 Гкал. Условный расчёт с площадью 250 м², 800 градусо-сутками и коэффициентом 0,0001 Гкал/(м²·К·сут) даёт ожидание 20,0 Гкал и диапазон 16,5–23,5 Гкал. Эти параметры заданы для демонстрации метода. В выходном JSON `calculation` содержит промежуточные расчёты, `analytics` — результат для карточки. Запуск без аргументов читает [исходные показания](examples/demo_145.json).

## Обмен с API

Для этой проверки используйте [отдельный проект с пустой базой](../docs/development.md#управление-compose) с именем `energobalans-empty`. Миграции уже применены при запуске. Импорт через CLI принимает один JSON-объект на вызов.

```sh
workdir=$(mktemp -d)
docker compose -p energobalans-empty exec -T api python -m app.cli seed-demo
docker compose -p energobalans-empty exec -T api python -m app.cli export-ds --office-id demo-145 > "$workdir/heating.jsonl"
python ds/heat_from_export.py "$workdir/heating.jsonl" > "$workdir/analytics.json"
docker compose -p energobalans-empty exec -T api python -m app.cli import-ds - < "$workdir/analytics.json"
```

Адаптер читает факт, площадь и `input_version` из выгрузки, а погоду и внутренний замер берёт из сохранённого примера за январь. Прочитайте результат с токеном в [Swagger UI отдельного проекта](http://localhost:18080/docs) через `GET /api/v1/offices/demo-145/analytics` с `resource=heat`, `start=2025-01-01` и `end=2025-02-01`. Точный повтор импорта возвращает `already imported`.

## Данные локального демо

При первом [запуске Compose по умолчанию](../README.md#быстрый-старт) загрузчик [local_demo.py](../app/local_demo.py) использует два SQL-набора с показаниями, обновляет географию и сверяет версии входов перед импортом аналитики.

| Пакет | Примеры |
| --- | --- |
| [Данные отопления](card-handoff/seed.sql) | [`pilot-183038`, февраль](card-handoff/analytics-2025-02.json) и [март 2025](card-handoff/analytics-2025-03.json). [`pilot-422540`, январь](card-handoff/unavailable-2025-01.json) показывает недоступность сравнения по общедомовому счётчику. |
| [Данные электричества и воды](expanded/handoff/seed.sql) | [`pilot-184635`, электричество за июнь](expanded/handoff/electricity-2025-06.json), вода с посещаемостью за [июнь](expanded/handoff/water-2025-06.draft.json) и [июль](expanded/handoff/water-2025-07.draft.json). |

Для автономной проверки расширенной модели обработайте сохранённую выгрузку. Скрипт использует признаки и наблюдения, сохранённые в репозитории.

```sh
workdir=$(mktemp -d)
python ds/expanded/utilities_batch.py ds/expanded/handoff/export.jsonl --output "$workdir"
```

В `analytics.jsonl` попадают пригодные интервалы. Причины, по которым оценка недоступна, записываются в `unavailable.jsonl`. Один июньский период даёт сравнение электричества с аналогами. История с апреля по июнь позволяет проверить устойчивое превышение.

Для полного прогона на отдельной базе загрузите [исходные данные](expanded/handoff/seed.sql) и [историю](expanded/handoff/batch_history.sql) в проект `energobalans-empty`, затем рассчитайте и импортируйте пять результатов. Выполняйте команды на базе, куда эти SQL-файлы ещё не загружались.

```sh
set -e
workdir=$(mktemp -d)
for fixture in ds/expanded/handoff/seed.sql ds/expanded/handoff/batch_history.sql; do
  docker compose -p energobalans-empty exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$fixture"
done
docker compose -p energobalans-empty exec -T api python -m app.cli export-ds --office-id pilot-184635 > "$workdir/export.jsonl"
python ds/expanded/utilities_batch.py "$workdir/export.jsonl" --output "$workdir"
while IFS= read -r result; do
  printf '%s\n' "$result" | docker compose -p energobalans-empty exec -T api python -m app.cli import-ds -
done < "$workdir/analytics.jsonl"
```

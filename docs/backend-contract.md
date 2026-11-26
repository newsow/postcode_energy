# Контракты первого этапа

Контракт рабочего API и пакетного обмена для первого прогона. Контрольный пример основан на разделах 7.3 и 8 файла `context.md`.

## HTTP

Базовый путь `/api/v1`. Интерактивная схема доступна по `/docs`, OpenAPI по `/openapi.json`. У запросов с авторизацией заголовок `Authorization: Bearer <token>`. Списки возвращают массивы с параметрами `limit` (1–200, по умолчанию 50) и `offset` (по умолчанию 0).

- `POST /auth/login` принимает JSON с `login` и `password`.
- `/offices`, `/meters`, `/readings` предоставляют список, создание, чтение по ID, PATCH и DELETE. Фильтры реестра — `region_id`, `office_type_id`. Для приборов доступен `office_id`. Для журнала — `meter_id`, `start`, `end` в ISO 8601 со смещением. DELETE аннулирует показание с обязательным параметром `reason`, закрывает прибор по `closed_at` или архивирует отделение. `GET /readings/{id}/history` возвращает ревизии.
- `GET /offices/{id}/consumption?resource=heat&start=2025-01-01&end=2025-02-01` возвращает объёмы, начисление и исходные интервалы. Даты запроса относятся к локальному календарю отделения. Timestamp показаний и интервалов представлен в UTC. В OpenAPI описаны точные схемы записи и чтения.
- Маршруты справочников и условий — `/regions`, `/office-types`, `/resources`, `/office-resources`, `/contracts`, `/tariffs`. Запись доступна администратору. `POST /meters/{id}/resets` фиксирует сброс.
- Коды доступа и ошибок — 401 для отсутствующей или истёкшей сессии, 403 при недостаточных правах на действие, 404 для отсутствующего или недоступного объекта, 409 при конфликте, 422 для некорректного запроса.

Количество и деньги — десятичные строки. Поля `consumption` и `charge_rub` представляют итог при полном покрытии, поля `known_consumption` и `known_charge_rub` — доступный итог. Статусы расхода и начисления независимы: `complete`, `partial`, `unavailable`, `not_applicable`. Причины возвращаются машиночитаемыми кодами.

## Пакетный вход DS

Одна JSON-строка на пригодный интервал одного прибора. Формат версионируется полем `schema_version`. Время UTC позволяет точно сопоставить интервалы с локальными днями через `timezone`. `reading_revision_ids` и `reading_sources` перечислены в порядке от начала к концу. Граница измерения и состав нагрузки описывают область применимости модели. `weather_series_id` может быть пустым, готовность теплового сравнения DS проверяет по наличию нужных признаков и погоды. Версия входа идентифицирует содержимое записи и меняется при изменении её исходных данных. Тарифы в пакет не входят.

### Контрольные ответы

Для `demo-145` выбранный месяц возвращает, среди прочих полей:

```json
{
  "office_id": "demo-145",
  "resource": "heat",
  "unit": "Gcal",
  "timezone": "Europe/Moscow",
  "period_start": "2025-01-01",
  "period_end_exclusive": "2025-02-01",
  "consumption": "26.800000",
  "known_consumption": "26.800000",
  "data_status": "complete",
  "charge_rub": "80400.00",
  "known_charge_rub": "80400.00",
  "billing_status": "complete",
  "payment_type": "metered",
  "status_reasons": []
}
```

Для `demo-fixed` тот же запрос возвращает `"charge_rub": "60000.00"`, `"billing_status": "complete"`, `"consumption": null` и `"data_status": "unavailable"`. Применимое начисление определяется по договору. После закрытия тарифного периода через PATCH создайте новый тариф с нужной датой начала. PATCH условий оплаты обновляет только `valid_to`, прежние ставки и суммы доступны в истории периодов.

Для DS тот же месяц даёт одну строку JSONL. Здесь она отформатирована для чтения.

```json
{
  "meter_id": "heat-145",
  "period_start": "2024-12-31T21:00:00Z",
  "period_end_exclusive": "2025-01-31T21:00:00Z",
  "consumption": "26.800000",
  "reading_revision_ids": [
    "heat-145-jan-r1",
    "heat-145-feb-r1"
  ],
  "reading_sources": [
    "synthetic",
    "synthetic"
  ],
  "measurement_scope": "office",
  "heat_load_type": "heating",
  "schema_version": "1",
  "office_id": "demo-145",
  "resource": "heat",
  "unit": "Gcal",
  "timezone": "Europe/Moscow",
  "data_status": "complete",
  "provenance": "measured",
  "weather_series_id": null,
  "office_features": {
    "heated_area_m2": "250.000000",
    "heated_area_source": "synthetic",
    "placement_type": "detached",
    "latitude": null,
    "longitude": null
  },
  "input_version": "b69c956e75e56b005c197ffc1cf6a23e4a2b6239acf678c09e7c95156ca386a3"
}
```


## Приём результата DS и аналитика карточки

Перед первым прогоном примените миграции и повторите `seed-demo`. Команда обновляет отапливаемую площадь `demo-145` до 250 м², если в базе осталось исходное синтетическое значение 145 м². Отправьте Эмилю свежую выгрузку. Изменение площади меняет `input_version`.

```sh
docker compose exec -T api python -m app.cli import-ds - < result.json
```

На входе один JSON-объект. Используйте локальные даты `period_start` и `period_end_exclusive`. Для готового сравнения версия входа, единица и фактический расход должны совпадать с одной актуальной строкой экспорта по этому периоду и отделению. Ключ импорта состоит из отделения, ресурса, периода, версии входа, типа и версии модели. Повтор того же расчёта возвращает `already imported`. Для нового содержания укажите новую версию модели.

Ответ карточки доступен по `GET /api/v1/offices/demo-145/analytics?resource=heat&start=2025-01-01&end=2025-02-01` с обычным bearer-токеном. API отдаёт последний актуальный результат для точного периода. После изменения исходных данных сохранённая версия доступна со статусом `freshness_status: stale` до загрузки свежего расчёта. Если ресурс подключён и результат отсутствует, API возвращает 404. Начисление за тот же период читается через `/consumption`.

Пример результата для первого прогона. `calculated_at` указывает фактическое время расчёта DS.

```json
{
  "office_id": "demo-145",
  "resource": "heat",
  "unit": "Gcal",
  "timezone": "Europe/Moscow",
  "period_start": "2025-01-01",
  "period_end_exclusive": "2025-02-01",
  "actual_consumption": "26.800000",
  "expected_consumption": "20.0",
  "expected_consumption_lower": "16.5",
  "expected_consumption_upper": "23.5",
  "deviation_consumption": "6.8",
  "deviation_pct": "34.0",
  "analysis_status": "review_required",
  "model_type": "basic",
  "model_version": "demo-1",
  "input_version": "b69c956e75e56b005c197ffc1cf6a23e4a2b6239acf678c09e7c95156ca386a3",
  "calculated_at": "2026-11-26T08:00:00Z",
  "scenario_avoidable_consumption": null,
  "potential_payment_savings_rub": null,
  "hypotheses": [
    {
      "type": "overheating",
      "status": "pending",
      "description": "Возможный перегрев",
      "evidence": [
        "Расход выше ожидаемого диапазона",
        "В отделении измерено 24 °C"
      ],
      "recommended_action": "Проверить настройки отопления"
    }
  ]
}
```

### Обработанный период с недостаточными данными

После обновления backend примените миграцию `0003_analytics_snapshot`. Docker Compose применяет миграции при запуске. При запуске вне Compose выполните `alembic upgrade head`.

Импортируйте обработанный период через ту же команду `import-ds`. Укажите `analysis_status: "insufficient_data"` и хотя бы один код в `status_reasons`. Для общедомового счётчика передайте `measurement_scope_not_office`. В таком случае факт по отделению, прогноз, границы прогноза, отклонения и экономия имеют значение `null`. Физический расход общедомового прибора по-прежнему доступен в разделе учёта.

Если есть строка экспорта за этот период, передайте её `input_version`. Если пригодной строки нет, передайте `input_version: null` или опустите поле. Backend сохранит хеш доступных исходных данных за период и выдаст его как `input_version` при отсутствии версии экспорта. Снимок учитывает границы и активные приборы, ревизии показаний, сбросы и признаки отделения. При смене снимка API показывает `freshness_status: "stale"`. Повторный импорт для той же версии модели и снимка оставляет одну запись. Для подключённого ресурса период без сохранённого результата возвращает 404.

Пример файла `insufficient.json` для уже заведённого подключения `demo-fixed` к теплу с общедомовым счётчиком:

```json
{
  "office_id": "demo-fixed",
  "resource": "heat",
  "period_start": "2025-01-01",
  "period_end_exclusive": "2025-02-01",
  "timezone": "Europe/Moscow",
  "unit": "Gcal",
  "data_status": "unavailable",
  "analysis_status": "insufficient_data",
  "status_reasons": ["measurement_scope_not_office"],
  "model_type": "basic",
  "model_version": "demo-1",
  "calculated_at": "2026-11-26T08:00:00Z"
}
```

```sh
docker compose exec -T api python -m app.cli import-ds - < insufficient.json
```

После импорта `GET /api/v1/offices/demo-fixed/analytics?resource=heat&start=2025-01-01&end=2025-02-01` вернёт HTTP 200. Для приёмки на тестовой PostgreSQL запустите `uv run python -m pytest -k processed_period_with_insufficient_data` с настроенным `TEST_DATABASE_URL`. Тест проверяет два готовых периода, повторный импорт, отсутствие строки экспорта, смену актуальности и 404 для необработанного периода.

### Повторный импорт и отсутствие ресурса

Если DS присылает `no_exact_interval` без `input_version`, backend проверяет наличие пригодного интервала отделения за точные границы периода. Когда интервал уже появился, импорт отклоняется, а прежний результат сохраняет `freshness_status: "stale"`. Точная копия ранее импортированного JSON без версии и с той же датой расчёта сохраняет исходный снимок. Для нового расчёта передавайте актуальную версию источника, когда она доступна.

Для существующего отделения и известного ресурса без подключения `GET /analytics` возвращает HTTP 200, `analysis_status: "not_applicable"`, `data_status: "not_applicable"` и `status_reasons: ["resource_absent"]`. Расчётные поля, версия и дата модели, версия входа и статус свежести имеют значение `null`. Например, у `demo-145` в демонстрационном реестре подключено тепло, а запрос `GET /api/v1/offices/demo-145/analytics?resource=water&start=2025-01-01&end=2025-02-01` показывает «Ресурс отсутствует».

Backend формирует этот ответ из реестра. Если пакет DS всё же содержит запись с `resource_absent` для ресурса без подключения, CLI выводит `resource absent; no result stored` и завершает импорт успешно. Для подключённого ресурса без результата за указанный период, неизвестного ресурса или недоступного отделения сохраняется HTTP 404.

### Сравнение электричества с аналогами

Для электричества верхние поля `expected_consumption`, `deviation_pct` и `analysis_status` описывают сравнение с собственной историей. Объект `peer_comparison` содержит расчёт DS по аналогам за тот же локальный период. Импорт сохраняет оба результата, а `GET /analytics` возвращает их в одной карточке.

| Поле `peer_comparison` | Формат и смысл |
| --- | --- |
| `unit` | Строка. Совпадает с единицей результата, в июньском примере это `kWh`. |
| `median_expected_consumption` | Десятичная строка или `null`. Медиана расхода аналогов на м², пересчитанная на площадь отделения. |
| `peer_count` | Целое от 0. Число аналогов за текущий месяц, само отделение исключено. |
| `deviation_pct` | Знаковая десятичная строка или `null`. Отклонение относительно медианы аналогов в процентах. |
| `upper_deviation_threshold_pct` | Десятичная строка или `null`. Верхний порог, откалиброванный DS. |
| `above_threshold_months_last_3` | Целое от 0 до 3. Число превышений за текущий и два предыдущих календарных месяца. |
| `comparable_months_last_3` | Целое от 0 до 3. Число месяцев с доступным сравнением, включая текущий, когда его удалось оценить. |
| `status` | `within_peer_limit`, `above_peers`, `persistently_above_peers` или `unavailable`. |
| `reason_code` | `null` при готовом сравнении, `insufficient_peers` при нехватке аналогов или `nonpositive_peer_reference` при нулевом ориентире. |

Число превышений ограничено числом сопоставимых месяцев. Для устойчивого превышения DS фиксирует превышение в текущем и хотя бы одном предыдущем месяце. Backend сверяет статус DS с переданными отклонением и порогом. При равенстве текущий месяц считается в пределах порога.

При `insufficient_peers` сохраняются число аналогов и счётчики месяцев, а медиана, отклонение и порог равны `null`. При `nonpositive_peer_reference` сохраняется нулевая медиана, отклонение и порог также равны `null`.

Импорт поддерживает полный объект из девяти полей, прежний объект из пяти полей без порога, счётчиков и причины, а также `peer_comparison: null`. Старый объект возвращается в исходной форме. Для верхнеуровневого `insufficient_data` сравнение с аналогами остаётся `null`.

В [июньском примере](../ds/expanded/handoff/electricity-2025-06.json) верхний статус — `within_expected`. Полный объект для этого же результата содержит:

```json
{
  "unit": "kWh",
  "median_expected_consumption": "2034.143753",
  "peer_count": 8,
  "deviation_pct": "65.87",
  "upper_deviation_threshold_pct": "54.83",
  "above_threshold_months_last_3": 2,
  "comparable_months_last_3": 3,
  "status": "persistently_above_peers",
  "reason_code": null
}
```

### Показатели воды на посетителя

Для ресурса `water` в результат DS можно включить `usage_indicators`. Поле `visitors` содержит целое неотрицательное число посетителей за тот же локальный период. `liters_per_visitor` содержит неотрицательную десятичную строку или `null`. При нуле посетителей показатель на человека равен `null`. Значения рассчитывает DS.

```json
{
  "usage_indicators": {
    "visitors": 3026,
    "liters_per_visitor": "5.5258"
  }
}
```

Импорт сохраняет объект вместе с результатом, `GET /analytics` возвращает его в карточке. Для прежних результатов без этих показателей поле равно `null`. Если уже сохранён расчёт воды с той же версией модели и входа, импорт может один раз заполнить отсутствующие показатели при совпадении остальных расчётных полей. Дата расчёта и исходные данные сохраняются. Повторный импорт раннего файла без показателей сохраняет заполненный объект. Изменение уже сохранённых показателей требует новой версии модели.

Готовые примеры для приёмки — [вода за июнь](../ds/expanded/handoff/water-2025-06.draft.json) и [вода за июль](../ds/expanded/handoff/water-2025-07.draft.json).

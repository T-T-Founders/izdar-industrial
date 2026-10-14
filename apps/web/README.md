# IZDAR web (v0.3.0-alpha)

Next.js 15 / React 19 / TypeScript. Интерфейс авторизованного кабинета предприятия: вход, выбор площадки, мастер импорта CSV, история загрузок, журнал ошибок с переходом к измерениям, аудит.

## Запуск

    npm install
    npm run dev        # http://localhost:3000
    npm run typecheck
    npm test           # node:test через tsx, lib/__tests__
    npm run build

## Режимы данных

Переменные см. в `.env.example`.

| `NEXT_PUBLIC_API_MODE` | Источник |
| --- | --- |
| `mock` (по умолчанию) | `lib/mock.ts`: синтетический tenant, 2 площадки, 6 загрузок, валидация CSV в браузере портом `services/api/app/validation.py` |
| `live` | FastAPI по `NEXT_PUBLIC_API_BASE_URL`, контракт из `docs/V03_BACKEND.md` / Issue #9 |

Вход в mock-режиме: любой корректный email и пароль от 8 символов. Роль по префиксу email: `admin…` → admin, `audit…` → auditor, иначе engineer. Учётных данных в репозитории нет.

## Структура

- `lib/types.ts` — типы API-контракта, интерфейс `DataSource`.
- `lib/api.ts` — live-клиент (fetch, XHR для прогресса загрузки), `lib/errors.ts` — `ApiError` и сообщения по 401/403/404/409/422/429/503/offline.
- `lib/session.tsx` — токен только в памяти React, автозавершение по `expires_at`, 401 → выход. Выбранная площадка в `sessionStorage`.
- `app/login`, `app/workspace`, `app/imports`, `app/imports/new`, `app/imports/[id]`, `app/audit`.
- `components/Shell.tsx` — сайдбар, выбор площадки, мобильное меню; `components/ReportView.tsx` — сводка, журнал ошибок (фильтры: уровень, показатель, поле, строка), таблица измерений.

Ссылки на отчёт: `/imports/{id}?tab=issues`, `/imports/{id}?tab=records&row=21`.

## Ограничения

Проверка формата данных, не сертифицированный учёт выбросов. Предупреждения — эвристики, не нормативные пределы. Данные синтетические.

# Демо-режим IZDAR Desktop

Демо-режим нужен для презентаций и записи видео. Он открывает **отдельную** базу
«IZDAR Industrial Demo» с синтетической компанией. Рабочая база с данными площадок
не открывается и не изменяется. В окне видна метка «ДЕМО», в заголовке —
«IZDAR Industrial — ДЕМО (синтетические данные)» (на казахском и английском — перевод).
Все действия в демо записываются от имени «Демо-оператор», а не учётной записи Windows.

## Запуск

Windows: создайте ярлык на `IZDAR Industrial.exe` и допишите в поле «Объект» через
пробел `--demo`, например:

```
"%LOCALAPPDATA%\Programs\IZDAR Industrial\IZDAR Industrial.exe" --demo
```

macOS: `open -a "IZDAR Industrial" --args --demo`.

Первый запуск занимает 10–20 секунд: создаётся демо-база, на экране окно «Создаётся
демо-база» с шагами. Запустите демо один раз заранее, до записи. Если первый запуск
закрыли до конца, при следующем запуске демо-база создаётся заново (удаляется только
недостроенная демо-база в папке `IZDAR Industrial Demo`). Чтобы начать с чистого листа,
закройте приложение и удалите папку `IZDAR Industrial Demo`
(Windows: `%APPDATA%\IZDAR Industrial Demo`).

## Что уже есть в демо-базе

- ТОО «Демо Металл» — синтетические данные; площадки DEMO-01 (с данными) и DEMO-02 (без данных).
- Журналы ПЭК за июль, август, сентябрь и 1–14 октября 2026 года: источники
  ИЗА-0001, ИЗА-0002, ИЗА-6001 (в системе — IZA-0001 и т. д.).
- В сентябрьском журнале: исправленная опечатка единиц (860 т → 0,86 т), подтверждённый
  выброс NOx при пуске котла, значения ниже предела обнаружения и «н/обн»,
  повтор строк за 31 августа из предыдущего файла.
- Промышленный учёт по ИЗА-0001 (SO2, NOx) за III квартал, черновик ПЭК, сценарий затрат,
  пакет на внутреннее рассмотрение и прогноз SO2 до конца октября против внутреннего порога.

## Файлы для загрузки на камеру

Загружайте файлы на площадку **DEMO-01** (она выбрана при запуске): по её истории система
узнаёт обычный масштаб значений. На DEMO-02 истории нет — там «118 т» не будет отмечено,
а файл 1 попросит проверку колонок.

В демо-режиме окно «Загрузить файл» открывается в папке `Демо-файлы` рядом с демо-базой:

1. `1 Журнал ПЭК 15.10.2026.csv` — чистый журнал: загружается сразу, без замечаний.
2. `2 Файл с ошибками 15.10.2026.csv` — тонны вместо килограммов, отрицательное значение,
   «<0,5», дата 1970 года, неизвестное вещество «Хлор». Перед загрузкой откроется проверка:
   «Хлор» можно оставить ошибкой (выбор «Оставить») — так на видео видно, что система не
   угадывает вещества сама. Строки в файле: 3 — «118 т», 4 — «−12», 6 — «<0,5»,
   7 — 1970 год, 8 — «Хлор».
3. `3 Выгрузка АСМ, другой формат.xlsx` — другая раскладка таблицы: показывает экран
   сопоставления колонок (выберите «Время в файле» UTC+05:00) и одну статистическую аномалию.

## Сценарий записи (5–7 минут)

Порядок важен: исправление строки журнала, который уже использован в расчётах
(например, сентябрьского), по правилам системы делает устаревшими расчёты III квартала и
всё, что на них опирается (черновик, сценарий затрат, пакет). Поэтому исправление
показываем на загруженном на камеру файле 2 и в конце сценария — он в расчётах не участвует.

1. Обзор: компания, площадка DEMO-01, четыре журнала, доля принятых строк.
2. Файлы → сентябрь: замечания с номерами строк файла, «Проверить файл» (целостность).
   Здесь ничего не исправляйте.
3. Загрузить файл 1: загружается сразу, без замечаний.
4. Загрузить файл 2: проверка спросит про «Хлор»; после загрузки — пять типов ошибок,
   тонны не попадают в итог. Номера строк совпадают с файлом.
5. Загрузить файл 3: сопоставление колонок, часовой пояс, предпросмотр, загрузка;
   аномалия в строке 18.
6. Промышленный учёт: III квартал, в «Истории расчётов» откройте SO2 или NOx — экран
   покажет источник, вещество и массу за период.
7. Черновики отчётов → ссылка v1 под «Откройте последнюю сохранённую версию…»: строки и
   итоги по веществам.
8. Сценарии затрат → ссылка v1 под «Для новой версии откройте последний сценарий…» (до этого
   форма нового сценария скрыта): точная сумма и сумма с округлением в KZT.
9. Согласование: откройте пакет — решения и хеши.
10. Прогноз: экран сам открывает октябрь 2026 и сохранённый сценарий SO2 против
    внутреннего порога (если выбран другой период, выберите «Октябрь 2026»).
11. Файлы → файл 2 → строка 6 («<0,5»): «Исправить», новое значение, например 0,4,
    причина «по протоколу лаборатории». Строка станет принятой, но система сразу
    перепроверит новое значение и покажет предупреждение «резкое падение» (обычно у
    источника около 40 кг) — проговорите: исправление тоже проходит проверку и не
    скрывает аномалию. Затем «Исправления»: журнал правок с файлом,
    строкой файла, пользователем и причиной (там же две исправленные строки сентября).
12. Ведомость XLSX (файл предлагается как «Ведомость ПЭК DEMO-01 …») и резервная копия.

Экран «Источники и периоды → Проверить покрытие» в сценарий не включайте: в демо-базе
покрытие для промышленного учёта задано привязками в «Промышленном учёте», а не на этом
экране, поэтому там SO2 будет показан как непокрытый.

Все цифры, источники, разрешения и ставки в демо выдуманы. Расчёты не являются
сертифицированной отчётностью; на видео стоит проговорить это так же, как написано в интерфейсе.

### Optional pilot guide and feedback

In the isolated `--demo` profile, select **Demo guide** in the sidebar. The guide
explains the existing screens without changing measurements or decisions. Select
**Open screen** to visit a step; use **Next step** to skip, and **Close** to return
focus to the launcher. Reopening starts from the first step. The selected facility
is never changed by the guide. Some steps describe how to open a sample or cancel an
import; skip them if the sample is absent. Internal checks and drafts are not a
statement of regulatory compliance.

**Pilot feedback** is available in the sidebar in both normal and demo profiles.
Write a short description and, optionally, reproduction steps and expected
behavior. Do not enter facility names, measurement rows, identifiers, file paths,
credentials or other confidential information. Select **Preview**, inspect the
exact JSON text, then explicitly confirm before choosing a destination in the
native save dialog. Saving is local; IZDAR does not upload this file. The payload
contains the entered fields and only application version, Electron version,
architecture, operating-system family, language, category and diagnostic
approval status. The approval checkbox records the choice; no diagnostics are
collected. Common path, credential and email patterns are rejected, but automatic
redaction cannot detect every confidential detail in free text. Users must review
the full preview. A cancelled or failed save needs a fresh preview; the active
database and its data folder cannot be selected as destinations.

Screenshots from the synthetic Linux Electron test (the feedback screenshot shows
`0.0` as its version because the harness starts Electron as a script):
[guide](images/pilot-experience/demo-guide-100.png),
[guide at 200% zoom](images/pilot-experience/demo-guide-200.png), and
[feedback preview](images/pilot-experience/pilot-feedback-preview.png).

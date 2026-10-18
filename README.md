IZDAR Industrial Microsoft Store x64 — 1.0.2.0

Готовый AppX разделён на две части только для передачи (лимит загрузки 100 МБ).
Скачайте оба файла .part1 и .part2 в папку «Загрузки» / Downloads, не меняя имён.

На Mac откройте Terminal и выполните одну строку:
cat ~/Downloads/IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx.part{1,2} > ~/Downloads/IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx

Проверка на Mac:
shasum -a 256 ~/Downloads/IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx
Ожидаемый SHA-256: 1ccafa72ea4bd442e25c84cacb8acc862d1c640852886e79e54e4ef91b8ade9c

На Windows откройте cmd в папке с обеими частями:
copy /b IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx.part1+IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx.part2 IZDAR-Industrial-1.0.2-Microsoft-Store-x64.appx

В Partner Center загрузите полученный .appx, НЕ отдельные части.
Identity: TTLabs.IZDARIndustrial; Publisher: CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9.

Исходник: b2e80faabdf4cee79eab06497732bc6340a86752, патч PR #71.
Собрано на Linux официальным Microsoft MSIX SDK + electron-builder 26.17.0.
630 Desktop-тестов, npm audit, проверки упакованной логики, ASAR/production fuses,
SDK pack/unpack, ZIP CRC и SHA-256 всех блоков пройдены.
Нативная установка/обновление/восстановление на Windows и WACK НЕ выполнены.
Это неподписанный кандидат для загрузки и проверки Microsoft, не сертифицированный релиз.

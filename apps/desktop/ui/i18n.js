(() => {
"use strict";
/**
 * UI dictionaries for ru / kk / en. Validation messages are stored in Russian by
 * the archived evaluators, so findings are translated here by issue code and
 * known main-process errors by their Russian text; anything unknown passes through.
 */
const DICTIONARIES = {
  ru: {
    "nav.label": "Разделы", "nav.overview": "Обзор", "nav.imports": "Файлы", "nav.audit": "Исправления", "nav.organizations": "Предприятия",
    "ui.backup": "Резервная копия", "ui.language": "Язык", "ui.theme": "Тема",
    "theme.system": "Как в системе", "theme.light": "Светлая", "theme.dark": "Тёмная",
    "scope.organization": "Предприятие", "scope.facility": "Площадка", "scope.noOrganizations": "Нет предприятий", "scope.noFacilities": "Нет площадок",
    "action.template": "Образец CSV", "action.import": "Загрузить файл", "action.add": "Добавить",
    "title.overview": "Обзор", "title.organizations": "Предприятия и площадки", "title.audit": "Исправления", "title.imports": "Файлы", "title.details": "Файл",
    "col.file": "Файл", "col.uploaded": "Загружен", "col.accepted": "Принято строк", "col.errors": "Ошибки", "col.warnings": "Предупр.",
    "overview.recent": "Последние файлы", "overview.noImports": "Файлов пока нет", "overview.setup": "Добавьте предприятие и площадку",
    "overview.share": "Принято строк, %", "overview.noData": "Нет данных",
    "org.new": "Новое предприятие", "org.name": "Название", "org.add": "Добавить предприятие", "org.facilities": "Площадки",
    "org.code": "Код", "org.codeHint": "Как в столбце facility_id", "org.addFacility": "Добавить площадку", "org.created": "Создана", "org.facility": "Площадка",
    "org.first": "Сначала добавьте предприятие",
    "limits.title": "Пороги, кг на запись",
    "limits.indicator": "Вещество", "limits.source": "Источник", "limits.allSources": "Все источники", "limits.value": "Порог, кг",
    "limits.save": "Сохранить порог", "limits.threshold": "Порог, кг", "limits.remove": "Удалить", "limits.all": "Все",
    "audit.time": "Время", "audit.actor": "Пользователь", "audit.row": "Строка", "audit.change": "Было → стало",
    "audit.reason": "Причина", "audit.empty": "Исправлений пока нет",
    "details.unavailable": "Импорт недоступен", "details.back": "К файлам", "details.backLink": "← Файлы",
    "details.verify": "Проверить файл", "details.pekXlsx": "Ведомость XLSX", "details.pekCsv": "Ведомость CSV",
    "details.accepted": "Принято", "details.errors": "Ошибки", "details.warnings": "Предупреждения",
    "fix.title": "Исправить строку {n}", "fix.action": "Действие", "fix.replace": "Заменить значение",
    "fix.confirm": "Подтвердить аномалию", "fix.value": "Новое значение", "fix.reason": "Причина", "fix.reasonPlaceholder": "Сверено с журналом ПЭК",
    "fix.save": "Сохранить исправление", "fix.cancel": "Отмена", "fix.button": "Исправить", "fix.fixed": "исправлено",
    "issues.title": "Замечания", "issues.row": "Строка {n}", "issues.none": "Замечаний нет", "issues.firstOf": "Показаны первые 150 из {n}",
    "records.title": "Измерения", "records.prev": "Назад", "records.next": "Вперёд", "records.row": "Строка", "records.id": "ID измерения",
    "records.source": "Источник", "records.time": "Время UTC", "records.indicator": "Показатель", "records.value": "Значение", "records.quality": "Качество", "quality.warning": "предупреждение", "quality.error": "ошибка",
    "plural.files": { one: "{n} файл", few: "{n} файла", many: "{n} файлов", other: "{n} файла" },
    "msg.openFailed": "Не удалось открыть файл", "msg.localError": "Ошибка при работе с локальными данными", "msg.addFacilityFirst": "Сначала добавьте площадку",
    "msg.imported": "Файл загружен", "msg.verified": "Файл не изменялся после загрузки",
    "msg.mismatch": "Файл изменён после загрузки. Восстановите данные из резервной копии.", "msg.verifyFailed": "Не удалось проверить файл",
    "msg.limitRemoved": "Порог удалён", "msg.backupSaved": "Резервная копия сохранена", "msg.templateSaved": "Образец CSV сохранён",
    "msg.pekSaved": "Ведомость сохранена", "msg.valueRequired": "Укажите новое значение", "msg.reasonRequired": "Укажите причину исправления",
    "msg.fixSaved": "Исправление сохранено в журнале", "msg.fixFailed": "Не удалось сохранить исправление",
    "msg.positiveNumber": "Введите положительное число, например 10 или 0,5", "msg.limitSaved": "Порог сохранён",
    "msg.orgAdded": "Предприятие добавлено", "msg.facilityAdded": "Площадка добавлена",
    "msg.loadFailed": "Не удалось загрузить локальную базу: {e}", "msg.unknown": "неизвестная ошибка",
  },
  kk: {
    "nav.label": "Бөлімдер", "nav.overview": "Шолу", "nav.imports": "Файлдар", "nav.audit": "Түзетулер", "nav.organizations": "Кәсіпорындар",
    "ui.backup": "Сақтық көшірме", "ui.language": "Тіл", "ui.theme": "Тақырып",
    "theme.system": "Жүйедегідей", "theme.light": "Ашық", "theme.dark": "Қараңғы",
    "scope.organization": "Кәсіпорын", "scope.facility": "Алаң", "scope.noOrganizations": "Кәсіпорын жоқ", "scope.noFacilities": "Алаң жоқ",
    "action.template": "CSV үлгісі", "action.import": "Файлды жүктеу", "action.add": "Қосу",
    "title.overview": "Шолу", "title.organizations": "Кәсіпорындар мен алаңдар", "title.audit": "Түзетулер", "title.imports": "Файлдар", "title.details": "Файл",
    "col.file": "Файл", "col.uploaded": "Жүктелді", "col.accepted": "Қабылданған жолдар", "col.errors": "Қателер", "col.warnings": "Ескерт.",
    "overview.recent": "Соңғы файлдар", "overview.noImports": "Әзірге файл жоқ", "overview.setup": "Кәсіпорын мен алаң қосыңыз",
    "overview.share": "Қабылданған жолдар, %", "overview.noData": "Дерек жоқ",
    "org.new": "Жаңа кәсіпорын", "org.name": "Атауы", "org.add": "Кәсіпорын қосу", "org.facilities": "Алаңдар",
    "org.code": "Коды", "org.codeHint": "facility_id бағанындағыдай", "org.addFacility": "Алаң қосу", "org.created": "Құрылған күні", "org.facility": "Алаң",
    "org.first": "Алдымен кәсіпорын қосыңыз",
    "limits.title": "Шектер, бір жазбаға кг",
    "limits.indicator": "Зат", "limits.source": "Көзі", "limits.allSources": "Барлық көздер", "limits.value": "Шек, кг",
    "limits.save": "Шекті сақтау", "limits.threshold": "Шек, кг", "limits.remove": "Жою", "limits.all": "Барлығы",
    "audit.time": "Уақыты", "audit.actor": "Пайдаланушы", "audit.row": "Жол", "audit.change": "Бұрын → қазір",
    "audit.reason": "Себебі", "audit.empty": "Әзірге түзету жоқ",
    "details.unavailable": "Импорт қолжетімсіз", "details.back": "Файлдарға", "details.backLink": "← Файлдар",
    "details.verify": "Файлды тексеру", "details.pekXlsx": "Ведомость XLSX", "details.pekCsv": "Ведомость CSV",
    "details.accepted": "Қабылданды", "details.errors": "Қателер", "details.warnings": "Ескертулер",
    "fix.title": "{n}-жолды түзету", "fix.action": "Әрекет", "fix.replace": "Мәнді ауыстыру",
    "fix.confirm": "Аномалияны растау", "fix.value": "Жаңа мән", "fix.reason": "Себебі", "fix.reasonPlaceholder": "ӨЭБ журналымен салыстырылды",
    "fix.save": "Түзетуді сақтау", "fix.cancel": "Болдырмау", "fix.button": "Түзету", "fix.fixed": "түзетілді",
    "issues.title": "Ескертпелер", "issues.row": "{n}-жол", "issues.none": "Ескертпе жоқ", "issues.firstOf": "{n} ішінен алғашқы 150 көрсетілген",
    "records.title": "Өлшемдер", "records.prev": "Артқа", "records.next": "Алға", "records.row": "Жол", "records.id": "Өлшем ID",
    "records.source": "Көзі", "records.time": "UTC уақыты", "records.indicator": "Көрсеткіш", "records.value": "Мәні", "records.quality": "Сапасы", "quality.warning": "ескерту", "quality.error": "қате",
    "plural.files": { one: "{n} файл", other: "{n} файл" },
    "msg.openFailed": "Файлды ашу мүмкін болмады", "msg.localError": "Жергілікті деректермен жұмыс істеу кезінде қате шықты", "msg.addFacilityFirst": "Алдымен алаң қосыңыз",
    "msg.imported": "Файл жүктелді", "msg.verified": "Файл жүктелгеннен кейін өзгермеген",
    "msg.mismatch": "Файл жүктелгеннен кейін өзгерген. Деректерді сақтық көшірмеден қалпына келтіріңіз.", "msg.verifyFailed": "Файлды тексеру мүмкін болмады",
    "msg.limitRemoved": "Шек жойылды", "msg.backupSaved": "Сақтық көшірме сақталды", "msg.templateSaved": "CSV үлгісі сақталды",
    "msg.pekSaved": "Ведомость сақталды", "msg.valueRequired": "Жаңа мәнді енгізіңіз", "msg.reasonRequired": "Түзету себебін көрсетіңіз",
    "msg.fixSaved": "Түзету журналға сақталды", "msg.fixFailed": "Түзетуді сақтау мүмкін болмады",
    "msg.positiveNumber": "Оң сан енгізіңіз, мысалы 10 немесе 0,5", "msg.limitSaved": "Шек сақталды",
    "msg.orgAdded": "Кәсіпорын қосылды", "msg.facilityAdded": "Алаң қосылды",
    "msg.loadFailed": "Жергілікті дерекқорды жүктеу мүмкін болмады: {e}", "msg.unknown": "белгісіз қате",
  },
  en: {
    "nav.label": "Sections", "nav.overview": "Overview", "nav.imports": "Files", "nav.audit": "Corrections", "nav.organizations": "Companies",
    "ui.backup": "Backup", "ui.language": "Language", "ui.theme": "Theme",
    "theme.system": "Match system", "theme.light": "Light", "theme.dark": "Dark",
    "scope.organization": "Company", "scope.facility": "Site", "scope.noOrganizations": "No companies", "scope.noFacilities": "No sites",
    "action.template": "CSV template", "action.import": "Upload file", "action.add": "Add",
    "title.overview": "Overview", "title.organizations": "Companies and sites", "title.audit": "Corrections", "title.imports": "Files", "title.details": "File",
    "col.file": "File", "col.uploaded": "Uploaded", "col.accepted": "Rows accepted", "col.errors": "Errors", "col.warnings": "Warnings",
    "overview.recent": "Recent files", "overview.noImports": "No files yet", "overview.setup": "Add a company and a site",
    "overview.share": "Rows accepted, %", "overview.noData": "No data",
    "org.new": "New company", "org.name": "Name", "org.add": "Add company", "org.facilities": "Sites",
    "org.code": "Code", "org.codeHint": "As in the facility_id column", "org.addFacility": "Add site", "org.created": "Created", "org.facility": "Site",
    "org.first": "Add a company first",
    "limits.title": "Thresholds, kg per record",
    "limits.indicator": "Substance", "limits.source": "Source", "limits.allSources": "All sources", "limits.value": "Threshold, kg",
    "limits.save": "Save threshold", "limits.threshold": "Threshold, kg", "limits.remove": "Remove", "limits.all": "All",
    "audit.time": "Time", "audit.actor": "User", "audit.row": "Row", "audit.change": "Before → after",
    "audit.reason": "Reason", "audit.empty": "No corrections yet",
    "details.unavailable": "Import unavailable", "details.back": "Go to files", "details.backLink": "← Files",
    "details.verify": "Check file", "details.pekXlsx": "Sheet XLSX", "details.pekCsv": "Sheet CSV",
    "details.accepted": "Accepted", "details.errors": "Errors", "details.warnings": "Warnings",
    "fix.title": "Correct row {n}", "fix.action": "Action", "fix.replace": "Replace value",
    "fix.confirm": "Confirm anomaly", "fix.value": "New value", "fix.reason": "Reason", "fix.reasonPlaceholder": "Checked against the PEK log",
    "fix.save": "Save correction", "fix.cancel": "Cancel", "fix.button": "Correct", "fix.fixed": "corrected",
    "issues.title": "Findings", "issues.row": "Row {n}", "issues.none": "No findings", "issues.firstOf": "Showing the first 150 of {n}",
    "records.title": "Measurements", "records.prev": "Previous", "records.next": "Next", "records.row": "Row", "records.id": "Measurement ID",
    "records.source": "Source", "records.time": "Time UTC", "records.indicator": "Indicator", "records.value": "Value", "records.quality": "Quality", "quality.warning": "warning", "quality.error": "error",
    "plural.files": { one: "{n} file", other: "{n} files" },
    "msg.openFailed": "Could not open the file", "msg.localError": "Local data operation failed", "msg.addFacilityFirst": "Add a site first",
    "msg.imported": "File uploaded", "msg.verified": "File unchanged since upload",
    "msg.mismatch": "File changed after upload. Restore the data from a backup.", "msg.verifyFailed": "Could not verify the file",
    "msg.limitRemoved": "Threshold removed", "msg.backupSaved": "Backup saved", "msg.templateSaved": "CSV template saved",
    "msg.pekSaved": "Sheet saved", "msg.valueRequired": "Enter the new value", "msg.reasonRequired": "Enter the reason for the correction",
    "msg.fixSaved": "Correction saved to the log", "msg.fixFailed": "Could not save the correction",
    "msg.positiveNumber": "Enter a positive number, e.g. 10 or 0.5", "msg.limitSaved": "Threshold saved",
    "msg.orgAdded": "Company added", "msg.facilityAdded": "Site added",
    "msg.loadFailed": "Could not load the local database: {e}", "msg.unknown": "unknown error",
  },
};

// Finding messages by contract issue code (data/data-contract.json "messages").
const INTAKE_COPY = {
  "ru": {
    "title.intake": "Загрузка файла",
    "intake.observation_id": "ID измерения",
    "intake.facility_id": "Площадка",
    "intake.source_id": "Источник",
    "intake.observed_at_utc": "Дата и время",
    "intake.indicator": "Вещество",
    "intake.value": "Значение",
    "intake.unit": "Единица",
    "intake.status": "Статус",
    "intake.raw": "Не проверено",
    "intake.reviewed": "Проверено",
    "intake.rejected": "Отклонено",
    "intake.selected": "Выбранная площадка",
    "intake.generatedId": "ID из хеша файла и строки",
    "intake.defaultStatus": "Нет: не проверено",
    "intake.chooseZone": "Выберите смещение UTC",
    "intake.sheet": "Лист",
    "intake.time": "Время в файле",
    "intake.statuses": "Статусы",
    "intake.preview": "Предпросмотр",
    "intake.row": "Строка",
    "intake.load": "Загрузить",
    "intake.cancel": "Отмена",
    "intake.previewFailed": "Не удалось построить предпросмотр",
    "intake.empty": "Файл не выбран",
    "intake.mixedFacilities": "Разделите файл: в нём несколько площадок",
    "intake.bounds": "Таблица превышает предел строк или столбцов",
    "intake.invalidWorkbook": "Структура XLSX повреждена или не поддерживается",
    "intake.invalidMapping": "Проверьте сопоставление столбцов",
    "intake.timeZoneRequired": "Для локального времени требуется явное смещение UTC"
  },
  "kk": {
    "title.intake": "Файлды жүктеу",
    "intake.observation_id": "Өлшем ID",
    "intake.facility_id": "Алаң",
    "intake.source_id": "Көз",
    "intake.observed_at_utc": "Күн мен уақыт",
    "intake.indicator": "Зат",
    "intake.value": "Мән",
    "intake.unit": "Бірлік",
    "intake.status": "Мәртебе",
    "intake.raw": "Тексерілмеген",
    "intake.reviewed": "Тексерілген",
    "intake.rejected": "Қабылданбаған",
    "intake.selected": "Таңдалған алаң",
    "intake.generatedId": "Файл хеші мен жолдан ID",
    "intake.defaultStatus": "Жоқ: тексерілмеген",
    "intake.chooseZone": "UTC ығысуын таңдаңыз",
    "intake.sheet": "Парақ",
    "intake.time": "Файлдағы уақыт",
    "intake.statuses": "Мәртебелер",
    "intake.preview": "Алдын ала қарау",
    "intake.row": "Жол",
    "intake.load": "Жүктеу",
    "intake.cancel": "Болдырмау",
    "intake.previewFailed": "Алдын ала қарау мүмкін болмады",
    "intake.empty": "Файл таңдалмаған",
    "intake.mixedFacilities": "Файлды бөліңіз: бірнеше алаң бар",
    "intake.bounds": "Кестедегі жол не баған саны шектен асады",
    "intake.invalidWorkbook": "XLSX құрылымы бүлінген не қолдау жоқ",
    "intake.invalidMapping": "Бағандардың сәйкестігін тексеріңіз",
    "intake.timeZoneRequired": "Жергілікті уақытқа нақты UTC ығысуы қажет"
  },
  "en": {
    "title.intake": "Load file",
    "intake.observation_id": "Observation ID",
    "intake.facility_id": "Site",
    "intake.source_id": "Source",
    "intake.observed_at_utc": "Date and time",
    "intake.indicator": "Pollutant",
    "intake.value": "Value",
    "intake.unit": "Unit",
    "intake.status": "Status",
    "intake.raw": "Unreviewed",
    "intake.reviewed": "Reviewed",
    "intake.rejected": "Rejected",
    "intake.selected": "Selected site",
    "intake.generatedId": "ID from file hash and row",
    "intake.defaultStatus": "Absent: unreviewed",
    "intake.chooseZone": "Choose UTC offset",
    "intake.sheet": "Sheet",
    "intake.time": "File time",
    "intake.statuses": "Statuses",
    "intake.preview": "Preview",
    "intake.row": "Row",
    "intake.load": "Load",
    "intake.cancel": "Cancel",
    "intake.previewFailed": "Preview failed",
    "intake.empty": "No file selected",
    "intake.mixedFacilities": "Split the file: it contains multiple sites",
    "intake.bounds": "Table exceeds row or column bounds",
    "intake.invalidWorkbook": "Invalid or unsupported workbook structure",
    "intake.invalidMapping": "Check column mapping",
    "intake.timeZoneRequired": "Local timestamps require an explicit UTC offset"
  }
};
for (const lang of Object.keys(INTAKE_COPY)) Object.assign(DICTIONARIES[lang], INTAKE_COPY[lang]);

const ISSUES = {
  kk: {
    invalid_identifier: "Идентификатор: 1–64 таңба — латын әріптері, сандар, «_» немесе «-»",
    wrong_facility: "Жол басқа алаңға тиесілі",
    duplicate_observation: "Осы көз үшін бақылау ID қайталанады",
    duplicate_measurement: "Өлшем қайталанады: алаң, көз, көрсеткіш және уақыт сәйкес келеді",
    column_count: "Жолдағы бағандар саны тақырыптағыдан көп немесе аз",
    invalid_timestamp: "ISO 8601 бойынша UTC күні мен уақыты қажет, мысалы 2026-10-01T10:00:00Z",
    future_timestamp: "Өлшем уақыты импорт сәтінен кейін: жыл мен уақыт белдеуін тексеріңіз",
    unknown_indicator: "Белгісіз көрсеткіш (зат)",
    unsupported_unit: "Қолдау көрсетілмейтін бірлік: kg, g немесе t пайдаланыңыз",
    unsupported_status: "Мәртебе raw, reviewed немесе rejected болуы керек",
    invalid_number: "Мән шекті ондық сан болуы керек",
    negative_value: "Теріс массаға жол берілмейді",
    demo_range: "Масса тексерудің рұқсат етілген ауқымынан тыс: бірліктерді тексеріңіз",
    below_detection_limit: "Зертхананың анықтау шегінен төмен: қорытындыға кірмейді",
    not_detected: "Зертхананың сандық нәтижесі жоқ: тексеру қажет",
    facility_offline: "Алаң тоқтап тұр немесе жөндеуде: тексеру қажет",
    source_rejected: "Көз өлшемді қабылданбаған деп белгіледі",
    relative_outlier: "Көз медианасына қатысты статистикалық аномалия; заңды белгі емес",
    approaching_limit: "Мән оператор шегіне жақын; нормативті бұзушылық емес",
    limit_exceeded: "Бір өлшемге оператор шегінен асқан; нормативті бұзушылық емес",
  },
  en: {
    invalid_identifier: "Identifier: 1–64 characters — Latin letters, digits, “_” or “-”",
    wrong_facility: "Row belongs to a different site",
    duplicate_observation: "Observation ID repeats for this source",
    duplicate_measurement: "Duplicate measurement: same site, source, indicator and time",
    column_count: "Row has more or fewer columns than the header",
    invalid_timestamp: "Needs a UTC date and time in ISO 8601, e.g. 2026-10-01T10:00:00Z",
    future_timestamp: "Measurement time is after the import: check the year and time zone",
    unknown_indicator: "Unknown indicator (substance)",
    unsupported_unit: "Unsupported unit: use kg, g or t",
    unsupported_status: "Status must be raw, reviewed or rejected",
    invalid_number: "Value must be a finite decimal number",
    negative_value: "Negative mass is not allowed",
    demo_range: "Mass is outside the accepted check range: check the units",
    below_detection_limit: "Below the lab detection limit: excluded from totals",
    not_detected: "No quantitative lab result: needs review",
    facility_offline: "Site idle or under repair: needs review",
    source_rejected: "Source marked the measurement as rejected",
    relative_outlier: "Statistical anomaly against the source median; not a legal signal",
    approaching_limit: "Value is close to the operator threshold; not a regulatory breach",
    limit_exceeded: "Operator threshold exceeded for one measurement; not a regulatory breach",
  },
};

// Known main-process errors (Russian source text) → translations. Unknown text passes through.
const SERVER_ERRORS = [
  [/^Размер файла превышает 2 МиБ$|^Файл должен быть CSV\/XLSX размером до 2 МиБ$|^Требуется XLSX размером до 2 МиБ без пути в имени$/,
    { kk: "Файл 2 МиБ-ке дейінгі CSV/XLSX болуы керек", en: "The file must be a CSV/XLSX up to 2 MiB" }],
  [/^Требуется файл \.csv$/, { kk: ".csv файлы қажет", en: "A .csv file is required" }],
  [/^Бинарные данные или NUL не поддерживаются$/, { kk: "Бинарлық деректер немесе NUL қолдау көрсетілмейді", en: "Binary data or NUL bytes are not supported" }],
  [/^Неверный код площадки$/, { kk: "Алаң коды қате", en: "Invalid site code" }],
  [/^В файле нет измерений$|^Пустой CSV-файл$/, { kk: "Файлда өлшемдер жоқ", en: "The file contains no measurements" }],
  [/^Максимум 5000 строк на один импорт$/, { kk: "Бір импортқа ең көбі 5000 жол", en: "At most 5,000 rows per import" }],
  [/^Файл должен быть в кодировке UTF-8 или Windows-1251$|^CSV must be UTF-8 or Windows-1251 encoded$/,
    { kk: "Файл UTF-8 немесе Windows-1251 кодтауында болуы керек", en: "The file must be UTF-8 or Windows-1251 encoded" }],
  [/^Код площадки: 1–64 символа/, { kk: "Алаң коды: 1–64 таңба A–Z, 0–9, _, -", en: "Site code: 1–64 characters A–Z, 0–9, _, -" }],
  [/^Предприятие не найдено$/, { kk: "Кәсіпорын табылмады", en: "Company not found" }],
  [/^Площадка с этим кодом уже существует$/, { kk: "Бұл кодпен алаң бар", en: "A site with this code already exists" }],
  [/^Площадка (для шаблона )?не найдена$/, { kk: "Алаң табылмады", en: "Site not found" }],
  [/^Неверный порог/, { kk: "Шек қате: белгілі көрсеткіш, A–Z, 0–9, _ немесе - таңбаларынан тұратын көз коды және оң кг саны қажет", en: "Invalid threshold: needs a known indicator, a source code of A–Z, 0–9, _ or - and a positive number of kg" }],
  [/^Все строки файла должны относиться к выбранной площадке$/, { kk: "Файлдың барлық жолдары таңдалған алаңға тиесілі болуы керек", en: "All rows must belong to the selected site" }],
  [/^Этот файл уже сохранён для выбранной площадки$/, { kk: "Бұл файл таңдалған алаң үшін бұрыннан сақталған", en: "This file is already stored for the selected site" }],
  [/^Импорт не найден$/, { kk: "Импорт табылмады", en: "Import not found" }],
  [/^Строка не найдена$/, { kk: "Жол табылмады", en: "Row not found" }],
  [/^Требуется непустая причина|^Причина правки обязательна$/, { kk: "Түзету себебі қажет (1000 таңбаға дейін)", en: "A reason is required (up to 1,000 characters)" }],
  [/^Целостность импорта нарушена, правки заблокированы$/, { kk: "Импорт тұтастығы бұзылған, түзетулер бұғатталды", en: "Import integrity is broken; corrections are blocked" }],
  [/^Целостность нарушена: экспорт ПЭК заблокирован$/, { kk: "Тұтастық бұзылған: ӨЭБ экспорты бұғатталды", en: "Integrity is broken; PEK export is blocked" }],
  [/^Подтвердить можно только статистическую аномалию$/, { kk: "Тек статистикалық аномалияны растауға болады", en: "Only a statistical anomaly can be confirmed" }],
  [/^Укажите новое значение$/, { kk: "Жаңа мәнді енгізіңіз", en: "Enter the new value" }],
  [/^Исправление должно быть допустимым числом$/, { kk: "Түзету жарамды сан болуы керек", en: "The correction must be a valid number" }],
  [/^Нельзя перезаписать рабочую базу$/, { kk: "Жұмыс дерекқорын қайта жазуға болмайды", en: "The working database cannot be overwritten" }],
  [/^Локальная база повреждена/, { kk: "Жергілікті дерекқор зақымдалған. Файлды жоймаңыз; сақтық көшірмеден қалпына келтіріңіз.", en: "The local database is damaged. Do not delete the file; restore it from a backup." }],
  [/^Название: необходимо от 1 до (\d+) символов$/, { kk: "Атауы: 1–$1 таңба", en: "Name: 1–$1 characters" }],
];

const LOCALES = { ru: "ru-RU", kk: "kk-KZ", en: "en-GB" };
// Some ICU builds lack kk-KZ data; Kazakhstan uses the same number/date conventions as ru-RU.
const supported = locale => Intl.DateTimeFormat.supportedLocalesOf([locale]).length > 0;
const FORMAT_LOCALES = { ...LOCALES, kk: supported("kk-KZ") ? "kk-KZ" : "ru-RU" };
const LANGUAGES = Object.keys(LOCALES);
let language = "ru";

function setLanguage(next) {
  language = LANGUAGES.includes(next) ? next : "ru";
  document.documentElement.lang = language;
}
function interpolate(text, vars) {
  return String(text).replace(/\{(\w+)\}/g, (match, name) => (vars && name in vars ? String(vars[name]) : match));
}
function t(key, vars) {
  const entry = DICTIONARIES[language][key] ?? DICTIONARIES.ru[key] ?? key;
  return interpolate(entry, vars);
}
function tn(key, count, format) {
  const forms = DICTIONARIES[language][key] || DICTIONARIES.ru[key];
  const form = new Intl.PluralRules(LOCALES[language]).select(Number(count) || 0);
  return interpolate(forms[form] ?? forms.other, { n: format ? format(count) : count });
}
const formatNumber = value => new Intl.NumberFormat(FORMAT_LOCALES[language], { maximumFractionDigits: 2 }).format(Number(value || 0));
function formatDate(value) {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ?
    parsed.toLocaleString(FORMAT_LOCALES[language], { dateStyle: "short", timeStyle: "short" }) : String(value || "");
}
const issueText = (code, fallback) => (language === "ru" ? fallback : ISSUES[language]?.[code]) || fallback;
function serverText(message) {
  if (language === "ru") return message;
  for (const [pattern, translations] of SERVER_ERRORS) {
    const match = message.match(pattern);
    if (match) return translations[language].replace(/\$(\d)/g, (_, index) => match[index] ?? "");
  }
  return message;
}
function applyStatic(root = document) {
  for (const node of root.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of root.querySelectorAll("[data-i18n-aria]")) node.setAttribute("aria-label", t(node.dataset.i18nAria));
  for (const node of root.querySelectorAll("[data-i18n-title]")) node.title = t(node.dataset.i18nTitle);
}

window.I18N = Object.freeze({
  LANGUAGES, setLanguage, t, tn, formatNumber, formatDate, issueText, serverText, applyStatic,
  get language() { return language; },
});
})();

// Выбор источника данных. NEXT_PUBLIC_API_MODE=mock включает синтетическую песочницу, но только вне
// production-сборки (см. api-mode.ts); отсутствие флага или live подключает FastAPI. См. README.
import { liveApi } from "./api";
import { resolveApiMode } from "./api-mode";
import { mockApi } from "./mock";
import type { DataSource } from "./types";

export const API_MODE = resolveApiMode(process.env.NEXT_PUBLIC_API_MODE, process.env.NODE_ENV);

export const dataSource: DataSource = API_MODE === "live" ? liveApi : mockApi;

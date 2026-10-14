// Выбор источника данных. NEXT_PUBLIC_API_MODE=mock включает синтетическую песочницу;
// отсутствие флага или live подключает FastAPI. См. README.

import { liveApi } from "./api";
import { mockApi } from "./mock";
import type { DataSource } from "./types";

export const API_MODE: "live" | "mock" = process.env.NEXT_PUBLIC_API_MODE === "mock" ? "mock" : "live";

export const dataSource: DataSource = API_MODE === "live" ? liveApi : mockApi;

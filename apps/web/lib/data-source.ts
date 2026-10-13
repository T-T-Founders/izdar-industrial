// Выбор источника данных. NEXT_PUBLIC_API_MODE=live включает FastAPI,
// любое другое значение (и отсутствие) — mock. См. README в apps/web.

import { liveApi } from "./api";
import { mockApi } from "./mock";
import type { DataSource } from "./types";

export const API_MODE: "live" | "mock" = process.env.NEXT_PUBLIC_API_MODE === "live" ? "live" : "mock";

export const dataSource: DataSource = API_MODE === "live" ? liveApi : mockApi;

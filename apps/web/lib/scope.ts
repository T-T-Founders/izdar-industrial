export type ListScope = "none" | "facility" | "all";

/** Какие файлы запрашивать: без выбранной площадки режим «площадка» не должен превращаться в «все площадки». */
export function facilityListScope(scope: "facility" | "all", facilityId: string | null, _facilitiesState?: string): ListScope {
  if (scope === "all") return "all";
  return facilityId ? "facility" : "none";
}

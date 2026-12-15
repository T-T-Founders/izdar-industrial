export type ListScope = "none" | "facility" | "all";

/** Какие файлы запрашивать: без выбранной площадки режим «площадка» не должен превращаться в «все площадки». */
export function facilityListScope(scope: "facility" | "all", facilityId: string | null, _facilitiesState?: string): ListScope {
  if (scope === "all") return "all";
  return facilityId ? "facility" : "none";
}

/** Both snapshots must belong to this facility's currently loaded, verified choices. */
export function canCompareImports(options: { import_id: string }[], base: string, against: string): boolean {
  return !!base && !!against && base !== against
    && options.some(item => item.import_id === base) && options.some(item => item.import_id === against);
}

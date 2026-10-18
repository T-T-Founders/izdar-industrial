const FACILITY_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Пример CSV для выбранной площадки: все строки получают её код, иначе привязка к площадке отвергла бы файл. */
export function retargetSample(csv: string, facilityCode: string): string {
  if (!FACILITY_CODE.test(facilityCode)) throw new Error("Invalid facility code");
  const [header, ...lines] = csv.replace(/\r\n/g, "\n").split("\n").filter(line => line.trim() !== "");
  return [header, ...lines.map(line => {
    const cells = line.split(",");
    cells[1] = facilityCode;
    return cells.join(",");
  })].join("\n") + "\n";
}

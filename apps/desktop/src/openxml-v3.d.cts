export type Sheet = [string, (string | number | null)[][]];
export interface ZipEntry { name: string; method: number; crc: number; size: number; data: Uint8Array }
export const MAX_PART: number;
export function zipEntries(data: Uint8Array): ZipEntry[];
export function checkedPart(entry: ZipEntry, bytes: Uint8Array): string;
export function workbook(parts: Map<string, string>): [string, string[][], Set<string>][];
export function canonicalTable(sheets: [string, string[][], Set<string>][], contract: { columns: Record<string, string[]>; max_rows: number; max_bytes: number }): Uint8Array;
export function tableCsv(headers: string[], rows: string[][]): Uint8Array;
export function writeWorkbook(sheets: Sheet[]): Uint8Array;
export function zipStore(parts: [string, string][]): Uint8Array;
export function inflateRaw(data: Uint8Array, size: number): Uint8Array;
export function excelDate(raw: string, date1904: boolean): string;
export function canonicalResult(sheets: [string, string[][], Set<string>][], contract: { columns: Record<string, string[]>; max_rows: number; max_bytes: number }): { csv: Uint8Array; excelDateRows: number[] };

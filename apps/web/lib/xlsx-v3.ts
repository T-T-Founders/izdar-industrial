// Web converter for conversion_version "openxml-v3": namespace-strict reader, ASCII-only numeric
// attributes, and Excel serial dates reported (excelDateRows) rather than silently read as UTC.
// xlsx-v1/v2 stay frozen for replay.
import { MAX_PART, zipEntries, checkedPart, workbook, canonicalResult, inflateRaw } from "../../desktop/src/openxml-v3.cjs";
import contract from "../../../data/data-contract.json";

export const CONVERSION_XLSX = "openxml-v3";

export interface XlsxResult { csv: Uint8Array; excelDateRows: number[] }

/** Canonical CSV plus the canonical row numbers whose timestamp is an Excel serial date (assumed UTC). */
export async function xlsxResult(bytes: Uint8Array, snapshot = contract): Promise<XlsxResult> {
  const parts = new Map<string, string>();
  for (const entry of zipEntries(bytes)) {
    let body: Uint8Array = entry.data;
    if (entry.method === 8) {
      let stream: DecompressionStream | undefined;
      try { stream = new DecompressionStream("deflate-raw"); } catch { /* older runtimes */ }
      if (!stream) {
        parts.set(entry.name, checkedPart(entry, inflateRaw(entry.data, entry.size)));
        continue;
      }
      const reader = new Blob([entry.data as BlobPart]).stream().pipeThrough(stream).getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > MAX_PART || size > entry.size) throw new Error("XLSX expansion limit");
          chunks.push(next.value);
        }
      } finally { await reader.cancel(); }
      body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    }
    parts.set(entry.name, checkedPart(entry, body));
  }
  return canonicalResult(workbook(parts), snapshot);
}

export async function xlsxCsv(bytes: Uint8Array, snapshot = contract): Promise<Uint8Array> {
  return (await xlsxResult(bytes, snapshot)).csv;
}

// The offline package ships the same portable ZIP/XML codec used by this client.
import { MAX_PART, zipEntries, checkedPart, workbook, canonicalTable, inflateRaw } from "../../desktop/src/openxml-v1.cjs";
import contract from "../../../data/data-contract.json";

export async function xlsxCsv(bytes: Uint8Array, snapshot = contract): Promise<Uint8Array> {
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
  return canonicalTable(workbook(parts), snapshot);
}

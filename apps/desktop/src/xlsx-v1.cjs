"use strict";
const { inflateRawSync } = require("node:zlib");
const { MAX_PART, zipEntries, checkedPart, workbook, canonicalTable } = require("./openxml-v1.cjs");
function readWorkbook(bytes) {
  const parts=new Map();
  for(const entry of zipEntries(bytes)){
    const body=entry.method===0?entry.data:inflateRawSync(entry.data,{maxOutputLength:Math.min(MAX_PART,entry.size+1)});
    parts.set(entry.name,checkedPart(entry,body));
  }
  return workbook(parts);
}
const xlsxCsv=(bytes,contract)=>Buffer.from(canonicalTable(readWorkbook(bytes),contract));
module.exports={readWorkbook,xlsxCsv};

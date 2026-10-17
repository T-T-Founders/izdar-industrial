"use strict";
// openxml-v3 conversion (namespace-strict reader; Excel serial dates reported, never silent).
// Frozen like xlsx-v1.cjs: a later reader change is a new version, never an edit.
const { inflateRawSync } = require("node:zlib");
const { MAX_PART, zipEntries, checkedPart, workbook, canonicalResult } = require("./openxml-v3.cjs");
function readWorkbook(bytes) {
  const parts=new Map();
  for(const entry of zipEntries(bytes)){
    const body=entry.method===0?entry.data:inflateRawSync(entry.data,{maxOutputLength:Math.min(MAX_PART,entry.size+1)});
    parts.set(entry.name,checkedPart(entry,body));
  }
  return workbook(parts);
}
/** {csv, excelDateRows}: canonical CSV bytes and canonical row numbers with an Excel-serial timestamp. */
function xlsxResult(bytes,contract){
  const {csv,excelDateRows}=canonicalResult(readWorkbook(bytes),contract);
  return {csv:Buffer.from(csv),excelDateRows};
}
const xlsxCsv=(bytes,contract)=>xlsxResult(bytes,contract).csv;
module.exports={readWorkbook,xlsxCsv,xlsxResult};

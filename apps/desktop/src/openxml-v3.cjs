"use strict";
/** Portable bounded ZIP/XML transport. No dependencies, Node APIs, formula evaluation,
 * filesystem extraction, or network requests.
 * v3 over v2 (v1/v2 stay frozen for replay): XML names are namespace-resolved and the
 * SpreadsheetML main namespace is required (strict OOXML is rejected, not read as empty);
 * numeric attributes accept ASCII digits only; Excel serial dates are tracked per cell and
 * canonicalResult() reports the rows whose timestamp is one (no time zone is knowable, see DATA_CONTRACT.md).
 * The Python twin services/api/app/openxml_v2.py must keep identical accept/reject and output. */
const MAX_PART = 8 * 1024 * 1024, MAX_EXPANDED = 16 * 1024 * 1024;
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
const fail = message => { throw new Error(message); };
const crcTable = Array.from({length:256}, (_, n) => {
  for (let i=0;i<8;i++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function zipEntries(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) fail("Malformed XLSX ZIP");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = n => { if(n<0||n+2>bytes.length)fail("Truncated XLSX ZIP");return view.getUint16(n,true); };
  const u32 = n => { if(n<0||n+4>bytes.length)fail("Truncated XLSX ZIP");return view.getUint32(n,true); };
  let end = bytes.length-22;
  while (end>=Math.max(0,bytes.length-65557) && !(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length)) end--;
  if(end<Math.max(0,bytes.length-65557))fail("Missing XLSX ZIP directory");
  const count=u16(end+10), offset=u32(end+16), size=u32(end+12);
  if(u16(end+4)||u16(end+6)||u16(end+8)!==count||!count||count>256||offset+size!==end)fail("Unsupported XLSX ZIP directory");
  let pos=offset,total=0;
  const entries=[],names=new Set();
  for(let i=0;i<count;i++){
    if(u32(pos)!==0x02014b50||u16(pos+6)>=45)fail("Unsupported XLSX ZIP entry");
    const flags=u16(pos+8), method=u16(pos+10), crc=u32(pos+16), compressed=u32(pos+20), expanded=u32(pos+24);
    const nl=u16(pos+28),extra=u16(pos+30),comment=u16(pos+32),local=u32(pos+42);
    if(pos+46+nl+extra+comment>end||u16(pos+34)||flags&1||![0,8].includes(method)||expanded>MAX_PART)fail("Unsafe XLSX ZIP entry");
    const name=decoder.decode(bytes.subarray(pos+46,pos+46+nl));
    if(names.has(name)||name.startsWith("/")||name.includes("\\")||name.replace(/\/$/,"").split("/").some(p=>!p||p===".."||p==="."))fail("Unsafe or duplicate XLSX ZIP path");
    names.add(name);total+=expanded;
    if(total>MAX_EXPANDED)fail("XLSX archive exceeds expansion limits");
    if(u32(local)!==0x04034b50||u16(local+8)!==method||u16(local+6)!==flags)fail("XLSX local ZIP header mismatch");
    const start=local+30+u16(local+26)+u16(local+28);
    if(start+compressed>offset||decoder.decode(bytes.subarray(local+30,local+30+u16(local+26)))!==name)fail("XLSX ZIP bounds/name mismatch");
    if(!(flags&8) && (u32(local+14)!==crc||u32(local+18)!==compressed||u32(local+22)!==expanded))fail("XLSX ZIP size/CRC header mismatch");
    if(!name.endsWith("/"))entries.push({name,method,crc,size:expanded,data:bytes.subarray(start,start+compressed)});
    pos+=46+nl+extra+comment;
  }
  if(pos!==end)fail("Malformed XLSX ZIP directory length");
  return entries;
}
function checkedPart(entry,bytes){
  if(bytes.length!==entry.size||crc32(bytes)!==entry.crc)fail("XLSX ZIP size/CRC mismatch");
  // Plant title sheets often include images/printer binary parts. Verify their
  // ZIP bounds/CRC, but only XML parts are decoded or interpreted.
  return /\.(xml|rels)$/.test(entry.name)?decoder.decode(bytes):"";
}
/** Bounded RFC1951 fallback for browsers/Node versions without deflate-raw
 * DecompressionStream. Output allocation is limited by the ZIP directory. */
function inflateRaw(data,size){
  if(!Number.isInteger(size)||size<0||size>MAX_PART)fail("Deflate output limit");
  const out=new Uint8Array(size);let bit=0,written=0;
  const read=n=>{let v=0;for(let i=0;i<n;i++){
    if(bit>=data.length*8)fail("Truncated deflate stream");v|=((data[bit>>3]>>(bit&7))&1)<<i;bit++;
  }return v;};
  const tree=lengths=>{
    const counts=new Array(16).fill(0),next=new Array(16).fill(0),maps=Array.from({length:16},()=>new Map());
    for(const n of lengths){if(n<0||n>15)fail("Invalid deflate code length");if(n)counts[n]++;}
    let code=0;
    for(let n=1;n<=15;n++){code=(code+counts[n-1])*2;next[n]=code;if(code+counts[n]>2**n)fail("Oversubscribed deflate tree");}
    lengths.forEach((len,symbol)=>{if(!len)return;let c=next[len]++,reversed=0;for(let i=0;i<len;i++){reversed=(reversed<<1)|(c&1);c>>>=1;}maps[len].set(reversed,symbol);});
    return maps;
  };
  const symbol=t=>{let code=0;for(let n=1;n<=15;n++){code|=read(1)<<(n-1);if(t[n].has(code))return t[n].get(code);}fail("Invalid deflate Huffman symbol");};
  const lenBase=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const lenBits=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const distBase=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const put=v=>{if(written>=size)fail("Deflate output exceeds ZIP size");out[written++]=v;};
  let final;
  do{
    final=read(1);const type=read(2);let lit,dist;
    if(type===0){
      bit=(bit+7)&~7;const n=read(16),inverse=read(16);if((n^65535)!==inverse)fail("Invalid stored deflate block");
      for(let i=0;i<n;i++)put(read(8));continue;
    }
    if(type===1){lit=tree(Array.from({length:288},(_,i)=>i<144?8:i<256?9:i<280?7:8));dist=tree(new Array(32).fill(5));}
    else if(type===2){
      const nl=read(5)+257,nd=read(5)+1,nc=read(4)+4;
      // RFC1951 code-length alphabet order.
      const sequence=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15],cl=new Array(19).fill(0);
      for(let i=0;i<nc;i++)cl[sequence[i]]=read(3);
      const ct=tree(cl),lengths=[];
      while(lengths.length<nl+nd){
        const s=symbol(ct);
        if(s<16)lengths.push(s);
        else{
          if(s===16&&!lengths.length)fail("Invalid deflate repeat");
          const repeats=s===16?read(2)+3:s===17?read(3)+3:read(7)+11,value=s===16?lengths.at(-1):0;
          if(lengths.length+repeats>nl+nd)fail("Deflate repeat exceeds alphabet");
          for(let i=0;i<repeats;i++)lengths.push(value);
        }
      }
      if(!lengths[256]||nl>286)fail("Invalid deflate literal alphabet");
      lit=tree(lengths.slice(0,nl));dist=tree(lengths.slice(nl));
    }else fail("Reserved deflate block type");
    while(true){
      const s=symbol(lit);if(s===256)break;
      if(s<256){put(s);continue;}
      if(s<257||s>285)fail("Invalid deflate length symbol");
      const length=lenBase[s-257]+read(lenBits[s-257]),ds=symbol(dist);
      if(ds>29)fail("Invalid deflate distance symbol");
      const distance=distBase[ds]+read(ds<4?0:Math.floor(ds/2)-1);
      if(distance>written)fail("Deflate distance exceeds history");
      for(let i=0;i<length;i++)put(out[written-distance]);
    }
  }while(!final);
  if(written!==size||Math.ceil(bit/8)!==data.length)fail("Deflate length/trailing data mismatch");
  return out;
}
function entities(text){
  if(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text))fail("Malformed XML entity");
  return text.replace(/&([^;]*);/g,(_,entity)=>{
    const standard={amp:"&",lt:"<",gt:">",quot:'"',apos:"'"};
    if(Object.hasOwn(standard,entity))return standard[entity];
    if(!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity))fail("Unknown XML entity");
    const n=entity[1]==="x"?parseInt(entity.slice(2),16):Number(entity.slice(1));
    if(!Number.isInteger(n)||n<=0||n>0x10ffff||(n>=0xd800&&n<=0xdfff)||(n<32&&![9,10,13].includes(n)))fail("Invalid XML character");
    return String.fromCodePoint(n);
  });
}
const XML_NS="http://www.w3.org/XML/1998/namespace", XMLNS_NS="http://www.w3.org/2000/xmlns/";
const NCNAME=/^[A-Za-z_][\w.-]*$/;
function qname(name){
  const parts=name.split(":");
  if(parts.length>2||parts.some(p=>!NCNAME.test(p)))fail("Malformed XML name");
  return parts.length===2?{prefix:parts[0],local:parts[1]}:{prefix:"",local:parts[0]};
}
function xml(text,maxNodes=150000){
  if(text.length>MAX_PART||/<!DOCTYPE|<!ENTITY|\x00/i.test(text))fail("Unsafe XLSX XML");
  const root={tag:"document",attrs:{},children:[],text:""},stack=[root];
  const scopes=[Object.assign(Object.create(null),{xml:XML_NS})];
  const tokens=/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[A-Za-z_][^>]*>|[^<]+/g;
  let match,position=0,count=0;
  while((match=tokens.exec(text))){
    if(match.index!==position)fail("Malformed XML token");
    position=tokens.lastIndex;const token=match[0];
    if(token.startsWith("<!--")||token.startsWith("<?"))continue;
    if(token.startsWith("</")){
      if(stack.length===1||token!=="</"+stack.at(-1).fullTag+">")fail("Mismatched XML closing tag");
      stack.pop();scopes.pop();continue;
    }
    if(token.startsWith("<")){
      const tag=/^<([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)>$/.exec(token);
      if(!tag)fail("Malformed XML tag");
      const attrs=Object.create(null),pattern=/\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a,at=0;
      while((a=pattern.exec(tag[2]))){
        if(a.index!==at||Object.hasOwn(attrs,a[1]))fail("Malformed or duplicate XML attribute");
        attrs[a[1]]=entities(a[2]??a[3]);at=pattern.lastIndex;
      }
      if(tag[2].slice(at).trim())fail("Malformed XML attributes");
      // Namespace scope: xmlns / xmlns:p declarations apply to this element and its descendants.
      const scope=Object.create(scopes.at(-1)),names=[];
      for(const [name,value] of Object.entries(attrs)){
        if(name==="xmlns"){
          if(value===XML_NS||value===XMLNS_NS)fail("Reserved XML namespace binding");
          scope[""]=value;
        }else if(name.startsWith("xmlns:")){
          const prefix=name.slice(6);
          if(!NCNAME.test(prefix)||prefix==="xmlns"||!value||(prefix==="xml")!==(value===XML_NS)||value===XMLNS_NS)fail("Invalid XML namespace declaration");
          scope[prefix]=value;
        }else names.push(name);
      }
      const element=qname(tag[1]);
      if(element.prefix&&scope[element.prefix]===undefined)fail("Undeclared XML namespace prefix");
      const expanded=new Set();
      for(const name of names){
        const attr=qname(name),uri=attr.prefix?scope[attr.prefix]:"";
        if(uri===undefined)fail("Undeclared XML namespace prefix");
        if(expanded.has(uri+"|"+attr.local))fail("Malformed or duplicate XML attribute");
        expanded.add(uri+"|"+attr.local);
      }
      const node={tag:element.local,ns:(element.prefix?scope[element.prefix]:scope[""])||"",fullTag:tag[1],attrs,scope,children:[],text:""};
      stack.at(-1).children.push(node);
      if(++count>maxNodes||stack.length>64)fail("XLSX XML complexity limit");
      if(!tag[3]){stack.push(node);scopes.push(scope);}
    }else{
      if(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(token))fail("Malformed XML entity");
      stack.at(-1).text+=entities(token);
    }
  }
  if(position!==text.length||stack.length!==1||root.children.length!==1||root.text.trim())fail("Malformed XLSX XML document");
  return root.children[0];
}
// SpreadsheetML lookups match the main namespace as well as the local name.
const children=(node,tag)=>node?.children.filter(n=>n.tag===tag&&n.ns===NS)||[];
const child=(node,tag)=>children(node,tag)[0];
function texts(node){
  if(!node)return "";
  return (node.tag==="t"&&node.ns===NS?node.text:"")+node.children.map(texts).join("");
}
// Value of a prefixed attribute whose prefix is bound to namespace `uri` (e.g. r:id).
function nsAttr(node,uri,local){
  for(const [name,value] of Object.entries(node.attrs)){
    const at=name.indexOf(":");
    if(at>0&&name.slice(at+1)===local&&name.slice(0,at)!=="xmlns"&&node.scope[name.slice(0,at)]===uri)return value;
  }
  return undefined;
}
const DIGITS=/^[0-9]+$/;
function excelDate(raw,date1904){
  let serial=Number(raw);
  if(!Number.isFinite(serial)||serial<0||serial>2958465||(!date1904&&serial>=60&&serial<61))fail("Invalid Excel serial date");
  if(!date1904&&serial>=61)serial--;
  const stamp=(date1904?Date.UTC(1904,0,1):Date.UTC(1899,11,31))+Math.round(serial*86400000);
  return new Date(stamp).toISOString().replace(".000Z","Z");
}
function workbook(parts){
  const get=name=>parts.has(name)?xml(parts.get(name)):fail("Missing XLSX part: "+name);
  // Strict OOXML and foreign-namespace parts are rejected rather than read as empty.
  const main=(name,tag)=>{
    const node=get(name);
    if(node.tag!==tag||node.ns!==NS)fail("Unsupported XLSX namespace or root element in "+name+" (SpreadsheetML main namespace required)");
    return node;
  };
  for(const [name,text] of parts){
    if(/vbaproject/i.test(name))fail("XLSX macros are forbidden");
    if(name.endsWith(".rels")&&get(name).children.some(n=>n.attrs.TargetMode==="External"))fail("External XLSX relationships are forbidden");
  }
  const book=main("xl/workbook.xml","workbook"),rels=new Map(get("xl/_rels/workbook.xml.rels").children.filter(n=>n.attrs.Id!==undefined).map(n=>[n.attrs.Id,n.attrs]));
  const shared=parts.has("xl/sharedStrings.xml")?children(main("xl/sharedStrings.xml","sst"),"si").map(texts):[];
  const dates=[];
  if(parts.has("xl/styles.xml")){
    const style=main("xl/styles.xml","styleSheet"),formats=new Map();
    for(const n of children(child(style,"numFmts"),"numFmt")){
      if(!DIGITS.test(n.attrs.numFmtId??""))fail("Invalid XLSX number format id");
      formats.set(Number(n.attrs.numFmtId),n.attrs.formatCode);
    }
    for(const n of children(child(style,"cellXfs"),"xf")){
      if(n.attrs.numFmtId!==undefined&&!DIGITS.test(n.attrs.numFmtId))fail("Invalid XLSX number format id");
      const id=Number(n.attrs.numFmtId||0),fmt=(formats.get(id)||"").replace(/"[^"]*"|\\.|\[[^\]]*\]/g,"");
      dates.push((id>=14&&id<=22)||[45,46,47].includes(id)||/[ydhs]/i.test(fmt));
    }
  }
  const date1904=["1","true"].includes(child(book,"workbookPr")?.attrs.date1904),sheets=[];
  for(const sheet of children(child(book,"sheets"),"sheet")){
    const id=nsAttr(sheet,REL,"id"),rel=id===undefined?undefined:rels.get(id);
    if(!rel?.Type?.endsWith("/worksheet"))fail("Unsupported XLSX sheet relationship");
    const target=rel.Target||"",part=target.startsWith("/xl/")?target.slice(1):"xl/"+target;
    if(part.split("/").includes(".."))fail("Unsafe XLSX sheet relationship");
    const rows=[],seen=new Set(),flagged=new Set();
    for(const row of children(child(main(part,"worksheet"),"sheetData"),"row")){
      if(!DIGITS.test(row.attrs.r??""))fail("XLSX row coordinate limit/duplicate");
      const rn=Number(row.attrs.r);
      if(!Number.isSafeInteger(rn)||rn<1||rn>5016||seen.has(rn))fail("XLSX row coordinate limit/duplicate");
      seen.add(rn);const cells=[],cols=new Set();
      for(const c of children(row,"c")){
        const ref=/^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r||"");
        if(!ref||Number(ref[2])!==rn)fail("Invalid XLSX cell coordinate");
        let col=0;for(const ch of ref[1])col=col*26+ch.charCodeAt(0)-64;
        if(col>64||cols.has(col))fail("XLSX column coordinate limit/duplicate");cols.add(col);
        if(child(c,"f"))fail("XLSX formulas are not accepted; upload values only");
        const raw=child(c,"v")?.text||"",kind=c.attrs.t||"n";
        if(c.attrs.s!==undefined&&!DIGITS.test(c.attrs.s))fail("Invalid XLSX style index");
        const style=Number(c.attrs.s||0);
        let value;
        if(kind==="s"){
          if(!DIGITS.test(raw)||Number(raw)>=shared.length)fail("Invalid XLSX shared string index");
          value=shared[Number(raw)];
        }else if(kind==="inlineStr")value=texts(c);
        else if(kind==="n"){
          if(raw&&(!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(raw)||!Number.isFinite(Number(raw))))fail("Invalid XLSX numeric cell");
          const isDate=Boolean(raw&&dates[style]);
          value=isDate?excelDate(raw,date1904):raw;
          if(isDate)flagged.add(rn-1+":"+(col-1));
        }else if(["str","d","b","e"].includes(kind))value=raw;
        else fail("Unsupported XLSX cell type");
        if(value.length>32767||value.includes("\x00"))fail("XLSX text cell limit");
        cells[col-1]=value;
      }
      rows[rn-1]=Array.from({length:cells.length},(_,i)=>cells[i]||"");
    }
    sheets.push([sheet.attrs.name||"",Array.from({length:rows.length},(_,i)=>rows[i]||[]),flagged]);
  }
  return sheets;
}
const escapeCsv=v=>/[",\r\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;
function tableCsv(headers,rows){return encoder.encode([headers,...rows].map(row=>row.map(v=>escapeCsv(String(v))).join(",")).join("\n")+"\n");}
/** Canonical table plus the canonical row numbers (header = row 1) whose timestamp came from an
 * Excel serial date: Excel stores no time zone, so the importer's UTC reading is only an assumption
 * and every layer must surface it as an `excel_date_assumed_utc` warning (never silently). */
function canonicalResult(sheets,contract){
  const fields=Object.keys(contract.columns),alias=new Map(Object.entries(contract.columns).flatMap(([k,names])=>names.map(n=>[n.trim().toLowerCase(),k])));
  for(const [,rows,flagged] of sheets){
    if(!rows.some(row=>row.some(c=>c.trim())))continue;
    for(let i=0;i<Math.min(15,rows.length);i++){
      const headers=rows[i].map(h=>alias.get(h.trim().toLowerCase())||"");
      if(headers.length!==fields.length||new Set(headers).size!==fields.length||fields.some(f=>!headers.includes(f)))continue;
      const values=[],excelDateRows=[],timeColumn=headers.indexOf("observed_at_utc");
      for(let j=i+1;j<rows.length;j++){
        if(!rows[j].some(c=>c.trim()))continue;
        const r=[...rows[j]];while(r.length>headers.length&&!r.at(-1).trim())r.pop();
        while(r.length<headers.length)r.push("");values.push(r);
        if(flagged.has(j+":"+timeColumn))excelDateRows.push(values.length+1);
      }
      if(values.length>contract.max_rows)fail("XLSX exceeds 5,000 records");
      const data=tableCsv(headers,values);
      if(data.length>contract.max_bytes)fail("Canonical XLSX table exceeds 2 MiB");
      return {csv:data,excelDateRows};
    }
    fail("Contract headers not found in the first 15 rows of the first nonempty sheet");
  }
  fail("XLSX has no nonempty worksheet");
}
const canonicalTable=(sheets,contract)=>canonicalResult(sheets,contract).csv;
function zipStore(parts){
  const chunks=[],central=[];let offset=0;
  const header=(length)=>{const bytes=new Uint8Array(length);return [bytes,new DataView(bytes.buffer)];};
  for(const [name,text] of parts){
    const filename=encoder.encode(name),data=encoder.encode(text),crc=crc32(data);
    const [local,l]=header(30);l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,2048,true);l.setUint16(12,33,true);
    l.setUint32(14,crc,true);l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,filename.length,true);
    chunks.push(local,filename,data);
    const [c,v]=header(46);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,2048,true);v.setUint16(14,33,true);
    v.setUint32(16,crc,true);v.setUint32(20,data.length,true);v.setUint32(24,data.length,true);v.setUint16(28,filename.length,true);v.setUint32(42,offset,true);
    central.push(c,filename);offset+=local.length+filename.length+data.length;
  }
  const length=central.reduce((n,c)=>n+c.length,0),[end,v]=header(22);
  v.setUint32(0,0x06054b50,true);v.setUint16(8,parts.length,true);v.setUint16(10,parts.length,true);v.setUint32(12,length,true);v.setUint32(16,offset,true);
  const output=new Uint8Array(offset+length+22);let at=0;
  for(const c of [...chunks,...central,end]){output.set(c,at);at+=c.length;}return output;
}
const xmlEscape=v=>String(v??"").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
function writeWorkbook(sheets){
  const parts=[
    ["[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("")+'</Types>'],
    ["_rels/.rels",'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+REL+'/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml",'<workbook xmlns="'+NS+'" xmlns:r="'+REL+'"><sheets>'+sheets.map(([name],i)=>'<sheet name="'+xmlEscape(name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("")+'</sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels",'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+REL+'/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join("")+'</Relationships>']
  ];
  sheets.forEach(([,rows],i)=>{
    const body=rows.map((row,r)=>'<row r="'+(r+1)+'">'+row.map((value,c)=>{
      let col="",n=c+1;while(n){col=String.fromCharCode(65+(n-1)%26)+col;n=Math.floor((n-1)/26);}
      const ref=col+(r+1);
      return typeof value==="number"&&Number.isFinite(value)?'<c r="'+ref+'"><v>'+value+'</v></c>':'<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xmlEscape(value)+'</t></is></c>';
    }).join("")+'</row>').join("");
    parts.push(['xl/worksheets/sheet'+(i+1)+'.xml','<worksheet xmlns="'+NS+'"><sheetData>'+body+'</sheetData></worksheet>']);
  });
  return zipStore(parts);
}
module.exports={MAX_PART,zipEntries,checkedPart,workbook,canonicalTable,canonicalResult,tableCsv,writeWorkbook,zipStore,xml,excelDate,inflateRaw};

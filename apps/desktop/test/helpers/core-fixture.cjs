"use strict";
const evidence={reference:"Synthetic methodology evidence; no legal attestation",sha256:"a".repeat(64)};
async function setup(store,code,algorithm,unit="kg") {
  const org=await store.addOrganization("Synthetic "+code),facility=await store.addFacility(org.id,code,"Synthetic plant");
  const source=await store.accounting.createEmissionSource({facility_id:facility.id,code:"S1",name:"Synthetic source"});
  const period=await store.accounting.createReportingPeriod({facility_id:facility.id,name:"One hour",start:"2026-10-01T00:00:00Z",end:"2026-10-01T01:00:00Z",time_zone:"UTC"});
  const revision=(kind,key,payload,extra={})=>store.core.createCoreRevision({facility_id:facility.id,kind,code:key,payload,...extra});
  const review=async target=>revision("review",target.id,{target_id:target.id,decision:"internally_reviewed",reason:"Synthetic internal technical review, not regulatory certification",evidence});
  const validity={valid_from:"2026-01-01T00:00:00Z",valid_to:"2027-01-01T00:00:00Z"};
  const catalog=await revision("catalog","SO2",{name:"Sulfur dioxide",aliases:["SO2","SULFUR"],units:[unit],reference:"Synthetic catalog"});
  const sourceRevision=await revision("source",source.id,{source_id:source.id,category:"I",source_type:"stationary",owner:"Synthetic operator",...validity,evidence});await review(sourceRevision);
  const periodRevision=await revision("period",period.id,{period_id:period.id,period_type:"custom",calendar:"gregorian",regulatory_version:"synthetic-2026",evidence});await review(periodRevision);
  const method=await revision("method","SYNTHETIC",{algorithm,reference:"Synthetic physical calculation; unvalidated for regulatory use",evidence});await review(method);
  const scope={source_id:source.id,period_id:period.id,catalog_revision_id:catalog.id};
  let sequence=0;
  async function imported(rows) {
    const csv="observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"+rows.map(r=>[r.id||"O"+(++sequence),code,"S1",r.time||"2026-10-01T00:00:00Z",r.indicator||"SO2",r.value,r.unit||unit,r.status||"raw"].join(",")).join("\n")+"\n";
    return store.importCsv(facility.id,"synthetic.csv",Buffer.from(csv));
  }
  async function bind(report,row=2,extra={}) {
    return store.core.createCoreFact({...scope,import_id:report.id,row_number:row,fact_type:"interval_mass",start:period.start_original,end:period.end_original,
      method_revision_id:method.id,reason:"Synthetic explicit interval evidence",uncertainty:"Not evaluated; synthetic only",...extra});
  }
  return {facility,source,period,catalog,sourceRevision,periodRevision,method,scope,revision,review,validity,imported,bind};
}
module.exports={setup,evidence};

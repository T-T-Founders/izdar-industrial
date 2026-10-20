"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {createManifest}=require("../scripts/release-manifest.cjs");
const pkg=require("../package.json"),sha="a".repeat(40),version="v"+pkg.version;
function fixture(){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"izdar-release-test-"));
  for(const name of [`IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`,`IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`,`IZDAR-Industrial-${pkg.version}-macOS-universal.zip`])fs.writeFileSync(path.join(folder,name),"synthetic installer placeholder "+name);
  fs.writeFileSync(path.join(folder,`IZDAR-Gateway-${pkg.version}.pyz`),"synthetic archive placeholder");
  fs.writeFileSync(path.join(folder,"desktop-sbom.cdx.json"),JSON.stringify({bomFormat:"CycloneDX",specVersion:"1.5",metadata:{component:{name:"desktop",version:pkg.version,type:"application",purl:"pkg:npm/%40izdar/desktop@"+pkg.version}},components:["electron","electron-updater","csv-parse","electron-builder"].map(name=>({name,version:pkg.dependencies[name]||pkg.devDependencies[name]}))}));
  return folder;
}
test("preview requires complete installers, pins provenance and keeps updates disabled",()=>{
  const folder=fixture();try{
    const manifest=createManifest(folder,version+"-preview.1",sha,"preview");
    assert.equal(manifest.artifacts.length,5);assert.equal(manifest.source_commit,sha);
    assert.equal(manifest.platform_signatures_verified,false);assert.equal(manifest.auto_updates_enabled,false);
    assert.ok(manifest.artifacts.every(a=>/^[0-9a-f]{64}$/.test(a.sha256)&&a.size_bytes>0));
    assert.throws(()=>createManifest(folder,version,sha,"preview"));
    assert.throws(()=>createManifest(folder,version+"-preview.1","main","preview"));
    fs.writeFileSync(path.join(folder,"customer.sqlite"),"must never publish");
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"preview"),/Unexpected release asset/);
  }finally{fs.rmSync(folder,{recursive:true,force:true});}
});
test("a Windows-only preview needs no macOS installers and refuses them",()=>{
  const folder=fixture();try{
    for(const name of fs.readdirSync(folder).filter(n=>/macOS/.test(n)))fs.rmSync(path.join(folder,name));
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"preview"),/Missing installer: .*macOS/);
    const manifest=createManifest(folder,version+"-preview.1",sha,"preview",null,{macos:false});
    assert.deepEqual(manifest.artifacts.map(a=>a.filename).filter(n=>/Setup|macOS/.test(n)),[`IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`]);
    assert.throws(()=>createManifest(folder,version,sha,"signed",null,{macos:false}),/signed release includes the macOS/);
    fs.writeFileSync(path.join(folder,`IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`),"synthetic");
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"preview",null,{macos:false}),/Unexpected release asset/);
  }finally{fs.rmSync(folder,{recursive:true,force:true});}
});
test("signed channel requires stable version and both update manifests",()=>{
  const folder=fixture();try{
    assert.throws(()=>createManifest(folder,version,sha,"signed"),/Missing update manifest/);
    for(const file of ["latest.yml","latest-mac.yml"])fs.writeFileSync(path.join(folder,file),"synthetic manifest");
    // The signed channel claims verified signatures only from evidence for exactly these bytes and publisher.
    assert.throws(()=>createManifest(folder,version,sha,"signed"),/Signature evidence is required/);
    const evidence=fs.mkdtempSync(path.join(os.tmpdir(),"izdar-signature-test-"));
    const hash=name=>require("node:crypto").createHash("sha256").update(fs.readFileSync(path.join(folder,name))).digest("hex");
    const write=(platform,file,extra={},name=platform)=>fs.writeFileSync(path.join(evidence,name+".json"),JSON.stringify({platform,sha256:hash(file),status:"Valid",publisher:"Synthetic Publisher",expected_publisher:"Synthetic Publisher",...extra}));
    const win=`IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`,mac=`IZDAR-Industrial-${pkg.version}-macOS-universal.zip`,dmg=`IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`;
    try{
      write("windows",win);
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/Missing signature evidence: macos/);
      write("macos",mac,{publisher:"Someone Else"});
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/pinned publisher: macos/);
      write("macos",mac,{expected_publisher:"",publisher:""});
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/pinned publisher: macos/);
      write("macos",win);
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/released bytes: macos/);
      write("macos",mac,{status:"NotSigned"});
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/not valid: macos/);
      write("macos",mac);
      // The DMG is a separate published artifact: zip evidence alone must not cover it.
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/released bytes: macos \(.*\.dmg\)/);
      write("macos",dmg,{status:"NotSigned"},"macos-dmg");
      assert.throws(()=>createManifest(folder,version,sha,"signed",evidence),/not valid: macos/);
      write("macos",dmg,{},"macos-dmg");
      const signed=createManifest(folder,version,sha,"signed",evidence);assert.equal(signed.auto_updates_enabled,true);
      assert.equal(signed.platform_signatures_verified,true);assert.deepEqual(signed.signature_evidence.map(s=>s.filename),[win,mac,dmg]);
    }finally{fs.rmSync(evidence,{recursive:true,force:true});}
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"signed"));
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"preview"),/Unexpected release asset/);
  }finally{fs.rmSync(folder,{recursive:true,force:true});}
});
test("distribution exists and preview/signing remain separate",()=>{
  assert.equal(pkg.build.publish[0].repo,"izdar-industrial");
  const root=path.resolve(__dirname,"../../.."),preview=fs.readFileSync(path.join(root,".github/workflows/desktop-preview-release.yml"),"utf8"),signed=fs.readFileSync(path.join(root,".github/workflows/desktop-release.yml"),"utf8");
  assert.match(preview,/--prerelease --draft/);assert.match(preview,/contents: write/);assert.doesNotMatch(preview,/IZDAR_DESKTOP_RELEASE: '1'/);
  assert.match(signed,/WIN_CSC_LINK/);assert.match(signed,/APPLE_APP_SPECIFIC_PASSWORD/);assert.match(signed,/Get-AuthenticodeSignature/);assert.match(signed,/IZDAR_WINDOWS_PUBLISHER/);assert.match(signed,/TeamIdentifier=/);assert.match(signed,/release-manifest\.cjs release-dist "\$RELEASE_TAG" "\$GITHUB_SHA" signed signature-evidence/);assert.match(signed,/codesign --verify/);
  assert.doesNotMatch(signed,/IZDAR_RELEASES_TOKEN|izdar-desktop-releases/);
});

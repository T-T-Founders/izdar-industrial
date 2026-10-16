"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {createManifest}=require("../scripts/release-manifest.cjs");
const pkg=require("../package.json"),sha="a".repeat(40),version="v"+pkg.version;
function fixture(){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"izdar-release-test-"));
  for(const name of [`IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`,`IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`,`IZDAR-Industrial-${pkg.version}-macOS-universal.zip`])fs.writeFileSync(path.join(folder,name),"synthetic installer placeholder");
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
test("signed channel requires stable version and both update manifests",()=>{
  const folder=fixture();try{
    assert.throws(()=>createManifest(folder,version,sha,"signed"),/Missing update manifest/);
    for(const file of ["latest.yml","latest-mac.yml"])fs.writeFileSync(path.join(folder,file),"synthetic manifest");
    const signed=createManifest(folder,version,sha,"signed");assert.equal(signed.auto_updates_enabled,true);
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"signed"));
    assert.throws(()=>createManifest(folder,version+"-preview.1",sha,"preview"),/Unexpected release asset/);
  }finally{fs.rmSync(folder,{recursive:true,force:true});}
});
test("distribution exists and preview/signing remain separate",()=>{
  assert.equal(pkg.build.publish[0].repo,"izdar-industrial");
  const root=path.resolve(__dirname,"../../.."),preview=fs.readFileSync(path.join(root,".github/workflows/desktop-preview-release.yml"),"utf8"),signed=fs.readFileSync(path.join(root,".github/workflows/desktop-release.yml"),"utf8");
  assert.match(preview,/--prerelease --draft/);assert.match(preview,/contents: write/);assert.doesNotMatch(preview,/IZDAR_DESKTOP_RELEASE: '1'/);
  assert.match(signed,/WIN_CSC_LINK/);assert.match(signed,/APPLE_APP_SPECIFIC_PASSWORD/);assert.match(signed,/Get-AuthenticodeSignature/);assert.match(signed,/codesign --verify/);
  assert.doesNotMatch(signed,/IZDAR_RELEASES_TOKEN|izdar-desktop-releases/);
});

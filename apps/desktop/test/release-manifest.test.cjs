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

test("release provenance follows the checkout, not the old repository owner", t => {
  const folder = fixture();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const target = pkg.build.publish[0];
  assert.equal(target.owner + "/" + target.repo, "T-T-Founders/izdar-industrial");
  const manifest = env => createManifest(folder, version + "-preview.1", sha, "preview", null, { env });
  assert.equal(manifest({}).source_repository, "T-T-Founders/izdar-industrial");
  assert.equal(manifest({}).build_run_url, null);
  const run = manifest({ GITHUB_REPOSITORY: "example/izdar-fork", GITHUB_RUN_ID: "17001" });
  assert.equal(run.source_repository, "example/izdar-fork");
  assert.equal(run.build_run_url, "https://github.com/example/izdar-fork/actions/runs/17001");
  assert.throws(() => manifest({ GITHUB_REPOSITORY: "not a repository" }), /repository/i);
  assert.throws(() => manifest({ GITHUB_RUN_ID: "invalid" }), /run ID/i);
});

test("large installer hashes use bounded reads, including short final reads", t => {
  const folder = fixture();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const filename = `IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`;
  const file = path.join(folder, filename);
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 37, 0x2a);
  bytes[bytes.length - 1] = 0xde;
  fs.writeFileSync(file, bytes);
  const hash = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  const readFile = fs.readFileSync, read = fs.readSync;
  let chunks = 0;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    assert.notEqual(name, file, "do not allocate the entire installer");
    return readFile(name, ...args);
  });
  t.mock.method(fs, "readSync", (fd, buffer, offset, length, position) => {
    if (fs.fstatSync(fd).size !== bytes.length) return read(fd, buffer, offset, length, position);
    assert.ok(buffer.length <= 1024 * 1024);
    chunks++;
    return read(fd, buffer, offset, Math.min(length, 65521), position);
  });
  const result = createManifest(folder, version + "-preview.1", sha, "preview");
  assert.deepEqual(result.artifacts.find(row => row.filename === filename),
    { filename, size_bytes: bytes.length, sha256: hash });
  assert.ok(chunks > 30);
});

test("an oversized SBOM is refused before reading it", t => {
  const folder = fixture();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "desktop-sbom.cdx.json");
  fs.truncateSync(file, 16 * 1024 * 1024 + 1);
  const readFile = fs.readFileSync, open = fs.openSync;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    assert.notEqual(name, file, "SBOM read before size check");
    return readFile(name, ...args);
  });
  t.mock.method(fs, "openSync", (name, ...args) => {
    assert.notEqual(name, file, "SBOM opened before size check");
    return open(name, ...args);
  });
  assert.throws(() => createManifest(folder, version + "-preview.1", sha, "preview"), /SBOM is too large/);
});

test("a staged installer that grows during hashing cannot produce a manifest", t => {
  const folder = fixture();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, `IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`);
  const size = 2 * 1024 * 1024 + 11;
  fs.truncateSync(file, size);
  const read = fs.readSync;
  let edited = false;
  t.mock.method(fs, "readSync", (fd, ...args) => {
    const count = read(fd, ...args);
    if (!edited && fs.fstatSync(fd).size === size) {
      fs.appendFileSync(file, "late bytes");
      edited = true;
    }
    return count;
  });
  assert.throws(() => createManifest(folder, version + "-preview.1", sha, "preview"), /changed/);
  assert.ok(edited);
});

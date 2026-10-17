"use strict";
// Inherit existing ASAR, fuses and resource policy. Never change the NSIS target.
module.exports = {
  ...require("./package.json").build,
  extends: null,
  directories: { output: "store-release", buildResources: "build" },
  extraMetadata: { izdarDistribution: "microsoft-store" },
  publish: null,
  win: { target: [{ target: "appx", arch: ["x64"] }], signAndEditExecutable: true },
  appx: {
    identityName: "TTLabs.IZDARIndustrial",
    publisher: "CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9",
    publisherDisplayName: "T&T Labs",
    displayName: "IZDAR Industrial",
    applicationId: "IZDARIndustrial",
    artifactName: "IZDAR-Industrial-${version}-Microsoft-Store-${arch}.${ext}",
    minVersion: "10.0.19041.0",
    maxVersionTested: "10.0.26100.0",
    setBuildNumber: false,
    electronUpdaterAware: false,
    addAutoLaunchExtension: false,
    capabilities: [],
    languages: ["en-US", "ru-RU", "kk-KZ"],
  },
};

"use strict";
// Loaded with --require into the QA Electron (and inherited by its worker threads):
// point process.resourcesPath at the packaged app's resources so resource lookups
// (data contract, runtime config) see the packaged layout, not the dev Electron's.
const resources = process.env.IZDAR_QA_PACKAGED_RESOURCES;
if (resources) Object.defineProperty(process, "resourcesPath", { value: resources, enumerable: true, configurable: true });

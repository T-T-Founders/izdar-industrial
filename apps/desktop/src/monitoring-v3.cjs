"use strict";
// v1 and v2 stay replayable. Only missing-interval buckets change: they sit on the fixed UTC grid of interval
// multiples since the epoch instead of starting at the selected range start, so a bucket keeps the same start/end
// (and the issue register the same gap identity) in every window that contains it completely.
const v2 = require("./monitoring-v2.cjs");
const VERSION = "measurement-monitoring-v3";
const screen = (rows, settings, start, end) => v2.screen(rows, settings, start, end, true);
module.exports = { ...v2, VERSION, screen };

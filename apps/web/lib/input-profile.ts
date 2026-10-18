// Accepted input profile "input-profile-v1" for the Web validator facade (validate-csv.ts) and the mock data
// source: the whole-file refusals shared by API, Desktop and Web. One implementation for both JavaScript
// products (apps/desktop/src/input-profile.cjs, browser-safe, no dependencies) so the rules cannot drift; the
// Python twin is services/api/app/input_profile.py, and data/contracts/input-profile-cases.json is run by
// all three test suites. Applied before the v5 engine at import time only, never at replay.
import * as profile from "../../desktop/src/input-profile.cjs";

export type { ProfileProblem } from "../../desktop/src/input-profile.cjs";
export const { VERSION, MESSAGES, csvProblem, filenameProblem, storageProblem, correctionValueProblem, uploadRefusal, canonicalRefusal } = profile;

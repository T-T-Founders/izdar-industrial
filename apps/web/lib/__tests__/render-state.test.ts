// What the screens show must follow their state. render-perf.test.ts checks that the memoised values and the
// scoped layout effects do not run more than needed; these tests check that they still run when they have to:
// a stale row list, a frozen decision map or a step bar that is not measured again are wrong screens, not slow ones.
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { FixScreen } from "../../components/fix/FixScreen";
import { ReportView } from "../../components/ReportView";
import { Shell } from "../../components/Shell";
import { translate } from "../i18n";
import { click, fire, mount, queried, resetQueries, setChecked, setInnerHeight, withDom, type FakeElement } from "./helpers/fake-dom";

const OPEN = "tr.open[data-fix-line]", ACTIVE = "a.active";
const ru = (key: Parameters<typeof translate>[1]) => translate("ru", key);
const record = (row: number, value = "10") => ({ row, observation_id: "O-" + row, facility_id: "F1", source_id: "S1", observed_at_utc: "2026-10-01T12:00:00Z",
  indicator: "CO2", value, unit: "kg", status: "raw", value_kg: 10, quality: "valid" });
const suspect = (row: number) => ({ row, field: "value", code: "relative_outlier", severity: "error", message: "suspect" });
function report(rows: number[], bad: number[], extra: Record<string, unknown> = {}) {
  return { id: "imp-1", tenant_id: "t1", facility_id: "f1", created_at: "2026-10-05T12:00:00Z", dataset: { filename: "sample.csv", sha256: "0".repeat(64), schema: "v1", mode: "local" },
    summary: { rows: rows.length, accepted_rows: rows.length - bad.length, invalid_rows: bad.length, errors: bad.length, warnings: 0, facilities: 1 },
    totals: [{ indicator: "CO2", rows: rows.length, total_kg: 10 }], timeline: [], records: rows.map(row => record(row, bad.includes(row) ? "900" : "10")),
    issues: bad.map(suspect), confirmable_codes: ["relative_outlier"], integrity: { status: "verified", checks: { seal: true }, method: "local" }, disclaimer: "demo", ...extra };
}
const fix = (data: unknown, props: Record<string, unknown> = {}) => React.createElement(FixScreen, { report: data, siteName: "Site A", from: "imports",
  initial: { errors: false, date: null, sub: null, subName: "" }, canFix: true, onSave: async () => 0, more: null, ...props } as never);
const rowsOf = (nodes: FakeElement[]) => nodes.map(node => Number(node.dataset.fixLine));
const withText = (nodes: FakeElement[], text: string) => nodes.filter(node => node.textContent === text);

test("FixScreen lists the rows its filter and its current report give", () => withDom(async () => {
  const screen = mount(), first = report([2, 3, 4, 5, 6, 7], [5, 6]);
  screen.render(fix(first));
  await screen.login();
  assert.deepEqual(rowsOf(screen.all("tr[data-fix-line]")), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(rowsOf(screen.all(OPEN)), [5, 6]);
  assert.equal(withText(screen.all(".btn.ghost"), ru("fix.correct")).length, 2, "both suspect readings may be confirmed");

  setChecked(screen.all(".fix-only")[0].children[0], true);
  assert.deepEqual(rowsOf(screen.all("tr[data-fix-line]")), [5, 6], "«only rows with errors» narrows the list");
  setChecked(screen.all(".fix-only")[0].children[0], false);
  assert.deepEqual(rowsOf(screen.all("tr[data-fix-line]")), [2, 3, 4, 5, 6, 7]);
  setChecked(screen.all(".fix-only")[0].children[0], true);

  // The report read again after a saved correction: row 5 is corrected, and this import no longer lets a reading be confirmed.
  const reloaded = { ...report([2, 3, 4, 5, 6, 7], [6]), confirmable_codes: [],
    remediations: [{ sequence: 1, row_number: 5, kind: "replace", old_value: "900", new_value: "10", reason: "typo", actor: "qa", timestamp: "2026-10-06T00:00:00Z" }] };
  screen.render(fix(reloaded));
  assert.deepEqual(rowsOf(screen.all("tr[data-fix-line]")), [5, 6], "a row that had an error stays in the list");
  assert.deepEqual(rowsOf(screen.all(OPEN)), [6], "the corrected row is no longer open");
  assert.equal(withText(screen.all(".btn.ghost"), ru("fix.correct")).length, 0, "confirming follows the reloaded report's codes");
  screen.unmount();
}));

test("FixScreen measures the step buttons again when rows, corrections, page, viewport, language or site name change", () => withDom(async () => {
  // Layout of the fake DOM: a table row sits 48 px below the previous one and is 36 px high.
  const screen = mount(), data = report([2, 3, 4, 5, 6, 7], [5, 6]), steps = () => screen.all(".fix-step").length;
  setInnerHeight(200);
  screen.render(fix(data));
  await screen.login();
  assert.equal(steps(), 2, "all rows listed: the last open row ends at 324 px, below a 200 px window");

  setChecked(screen.all(".fix-only")[0].children[0], true);
  assert.equal(steps(), 0, "only the two open rows listed: they end at 180 px and fit");

  setInnerHeight(150); fire("resize");
  assert.equal(steps(), 2, "a lower window no longer fits them");

  click(withText(screen.all(".btn.ghost"), ru("fix.correct"))[1]);
  assert.deepEqual(rowsOf(screen.all(OPEN)), [5], "row 6 is marked as confirmed, not saved yet");
  assert.equal(steps(), 0, "one open row left: it ends at 84 px and fits");

  click(screen.all("[data-fix=\"6\"]")[0]);
  assert.deepEqual(rowsOf(screen.all(OPEN)), [5, 6], "row 6 reopened");
  assert.equal(steps(), 2, "two open rows again: measured again");

  // Nothing the layout depends on changed: no measurement at all (the property render-perf.test.ts protects).
  resetQueries();
  screen.render(fix(data, { more: React.createElement("p", null, "note") }));
  assert.equal(queried(OPEN) + queried(ACTIVE), 0);
  // Longer words and a longer site name can wrap the header and the tools: both screens measure again.
  screen.setLang("en");
  assert.ok(queried(OPEN) > 0, "language change: step buttons measured again");
  assert.ok(queried(ACTIVE) > 0, "language change: the navigation bar placed again");
  resetQueries();
  screen.render(fix(data, { siteName: "A much longer plant and site name" }));
  assert.ok(queried(OPEN) > 0, "site name change: step buttons measured again");
  screen.unmount();

  // Thirty rows, two pages; the only open row is the second row of page two.
  const paged = mount(), long = report(Array.from({ length: 30 }, (_, i) => i + 2), [28]);
  setInnerHeight(800);
  paged.render(fix(long));
  await paged.login();
  assert.deepEqual(rowsOf(paged.all(OPEN)), [], "page one shows no open row");
  assert.equal(paged.all(".fix-step").length, 2, "an open row on another page needs the step buttons");
  click(paged.all(".fix-pager")[0].children.filter(node => node.tagName === "BUTTON")[1]);
  assert.deepEqual(rowsOf(paged.all(OPEN)), [28]);
  assert.equal(paged.all(".fix-step").length, 0, "on its own page the open row fits: measured again after the page change");
  paged.unmount();
}));

test("Shell places the navigation bar when the signed-in user arrives", () => withDom(async () => {
  const screen = mount(), shell = React.createElement(Shell, { title: "Files", children: React.createElement("p", null, "content") });
  screen.render(shell, "/imports");
  assert.equal(screen.all(".nav-indicator").length, 0, "no navigation before the session has a user");
  await screen.login();
  const bar = screen.all(".nav-indicator")[0];
  assert.ok(bar, "navigation rendered for the user");
  assert.ok(bar.classList.contains("placed"), "the bar is placed on the active item without waiting for a route change");
  assert.equal(bar.style.transform, "translateY(90px)", "on «files», the second navigation element after the bar");
  screen.render(shell, "/analytics");
  assert.equal(bar.style.transform, "translateY(138px)", "moved to the next item on a route change");
  screen.unmount();
}));

test("ReportView shows the latest decision and the confirm action of the report it is given now", () => withDom(async () => {
  const screen = mount(), badges = () => screen.all(".badge.plain").map(node => node.textContent);
  const event = (sequence: number, kind: string) => ({ sequence, row_number: 2, kind, old_value: "900", new_value: "10", reason: "checked", actor: "qa", timestamp: "2026-10-06T00:00:0" + sequence + "Z" });
  const first = { ...report([2, 3], [3]), remediations: [event(1, "replace")] };
  const view = (data: unknown) => React.createElement(ReportView, { report: data, initialTab: "records", canRemediate: true, onRemediate: async () => {} } as never);
  screen.render(view(first));
  assert.deepEqual(badges(), [ru("quality.fixed")]);

  click(withText(screen.all(".link-button"), ru("report.fix"))[0]);
  assert.equal(withText(screen.all(".btn"), ru("report.fixConfirm")).length, 1, "row 3 carries a code this import lets the operator confirm");

  // Read again after the operator confirmed row 2; the reloaded report no longer lists a confirmable code.
  screen.render(view({ ...first, confirmable_codes: [], remediations: [event(1, "replace"), event(2, "confirm")] }));
  assert.deepEqual(badges(), [ru("quality.confirmed")], "the latest decision of the row decides its badge");
  assert.equal(withText(screen.all(".btn"), ru("report.fixConfirm")).length, 0);
  screen.unmount();
}));

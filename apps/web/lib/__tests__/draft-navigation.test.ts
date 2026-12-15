import assert from "node:assert/strict";
import test from "node:test";
import { replacesFile } from "../../components/fix/draft-navigation";

const page = { origin: "http://localhost", pathname: "/imports/one", search: "" };
const link = { ...page, target: "", pathname: "/imports" };
const click = { defaultPrevented: false, button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

test("prompt before a same-tab internal route replaces the file being corrected", () => {
  assert.ok(replacesFile(click, link, page));
  assert.ok(replacesFile(click, { ...link, target: "_self" }, page));
  assert.ok(replacesFile(click, { ...link, ...page, search: "?from=overview" }, page));
});

test("a new tab, browser shortcut or skip link leaves the current draft alone", () => {
  for (const key of ["defaultPrevented", "ctrlKey", "metaKey", "altKey", "shiftKey"]) {
    assert.equal(replacesFile({ ...click, [key]: true }, link, page), false, key);
  }
  assert.equal(replacesFile({ ...click, button: 1 }, link, page), false);
  assert.equal(replacesFile(click, { ...link, target: "_blank" }, page), false);
  assert.equal(replacesFile(click, { ...link, ...page }, page), false);
  assert.equal(replacesFile(click, { ...link, origin: "https://example.test" }, page), false);
});

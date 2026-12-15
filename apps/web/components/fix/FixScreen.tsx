"use client";

// «Исправить» (SCREENS.md 18): the file's rows with a correction line under each row that has an error.
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChartTip, usePlural } from "@/components/charts/HomeCharts";
import { dayMonth, reportingOffset } from "@/components/charts/home-model";
import { Icon } from "@/components/Icon";
import { Shell } from "@/components/Shell";
import { Toast } from "@/components/ui";
import { confirmableCodes } from "@/lib/confirmable";
import { number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { protectCorrectionDraft } from "./draft-navigation";
import type { Key } from "@/lib/locales/ru";
import { FIX_PAGE, ZONES, fileNumber, fixRows, formula, miniChart, plainNumber, plantTime, readUnitValue, readable, convertedShown, convertedSaved, zoneLabel,
  correctionState, reportingDayRows, settlePending, type FixReport, type FixRow, type Pending } from "./fix-model";

export interface FixFilter { errors: boolean; date: string | null; sub: string | null; subName: string }
export interface FixItem { row: number; action: "replace" | "confirm"; value: string }

const UNIT_KEYS: Record<string, Key> = { "g/s": "unit.gs", "mg/s": "unit.mgs", "kg/h": "unit.kgh", "kg/s": "unit.kgs", mg: "unit.mg", g: "unit.g", kg: "unit.kg", t: "unit.t" };
const CELL_KEYS = ["negative_value", "below_detection_limit", "not_detected", "invalid_number", "empty", "no_unit", "unsupported_unit", "invalid_timestamp", "future_timestamp",
  "stale_timestamp", "excel_date_assumed_utc", "duplicate_observation", "duplicate_measurement", "duplicate_import", "conflicting_import", "wrong_facility", "unknown_indicator",
  "unsupported_status", "invalid_identifier", "column_count", "demo_range", "scale_suspect", "facility_offline", "source_rejected", "ambiguous_thousands_separator",
  "relative_outlier", "relative_drop", "flatline", "approaching_limit", "limit_exceeded"];

export function FixScreen({ report, siteName, from, initial, canFix: allowed, structuralRow, onSave, refreshAlert, more }: {
  report: FixReport; siteName: string; from: "overview" | "imports"; initial: FixFilter; canFix: boolean; structuralRow: number | null;
  onSave: (items: FixItem[], reason: string) => Promise<number>; refreshAlert?: ReactNode; more: (editing: boolean) => ReactNode;
}) {
  const canFix = allowed && structuralRow === null;
  const { lang, t, issueText } = useI18n(), plural = usePlural();
  const unit = (code: string) => (UNIT_KEYS[code] ? t(UNIT_KEYS[code]) : code);
  const cell = (code: string | null, value = "") => code && CELL_KEYS.includes(code) ? t(`issue.cell.${code}` as Key, { value }) : issueText(code || "", code || "");
  // A reporting offset tells us what day to show. It cannot establish the
  // original time zone of Excel serial dates, which still need a warning.
  const zoneSet = false, zone = reportingOffset(report);
  const confirmable = confirmableCodes(report);
  const rows = useMemo(() => fixRows(report, zoneSet, confirmable), [report, confirmable]);
  // A missing record cannot match a Home shortcut's filter. Keep the
  // remaining rows readable under the file-level error.
  const [filter, setFilter] = useState<FixFilter>(structuralRow === null
    ? initial : { errors: false, date: null, sub: null, subName: "" });
  const [seen] = useState(() => new Set<number>());
  for (const row of rows) if (row.error) seen.add(row.rec.row);
  const [pending, setPending] = useState(new Map<number, Pending>());
  const [manual, setManual] = useState(new Set<number>());
  const [typed, setTyped] = useState(new Map<number, string>());
  const [drafts, setDrafts] = useState(new Map<number, string>());
  const [errors, setErrors] = useState(new Map<number, string>());
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [live, setLive] = useState("");
  const [zoneChoice, setZoneChoice] = useState("");
  const [zoneError, setZoneError] = useState(false);
  const [zoneApplied, setZoneApplied] = useState(false);
  const [steps, setSteps] = useState(false);
  const last = useRef<number | null>(null), focusNext = useRef<(() => void) | null>(null), saveRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null);

  const { open, needsReview, showPanel, unsaved } = correctionState(pending, drafts, typed, manual);
  useEffect(() => {
    if (unsaved && !saving) return protectCorrectionDraft(t("fix.discard"));
  }, [unsaved, saving, t]);
  const list = rows.filter(row => (!filter.errors || seen.has(row.rec.row)) && (!filter.date || reportingDayRows([row], filter.date, zone).length > 0) && (!filter.sub || row.rec.indicator === filter.sub));
  const left = rows.filter(open);
  const fixable = rows.filter(needsReview);
  const maxPage = Math.max(0, Math.ceil(list.length / FIX_PAGE) - 1), current = Math.min(page, maxPage);
  const paged = list.slice(current * FIX_PAGE, (current + 1) * FIX_PAGE);
  const fileRow = (row: number) => row;

  useEffect(() => { const run = focusNext.current; focusNext.current = null; run?.(); });
  // «Предыдущее / Следующее» only while the open rows do not fit in the window (18.4).
  useLayoutEffect(() => {
    const check = () => {
      const lines = document.querySelectorAll<HTMLElement>("tr.open[data-fix-line]"), lastLine = lines[lines.length - 1];
      const total = list.filter(open).length;
      let overflow = total > lines.length;
      if (lastLine && !overflow) {
        const end = document.querySelector<HTMLElement>(`[data-fix-detail="${lastLine.dataset.fixLine}"]`) || lastLine;
        let bottom = end.offsetHeight;
        for (let node: HTMLElement | null = end; node; node = node.offsetParent as HTMLElement | null) bottom += node.offsetTop;
        overflow = bottom > window.innerHeight;
      }
      setSteps(overflow);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  });

  const focusRow = (row: number, flash = false) => {
    const line = document.querySelector<HTMLElement>(`[data-fix-line="${row}"]`);
    if (!line) return;
    const control = document.querySelector<HTMLElement>(`[data-fix-focus="${row}"]`) || line.querySelector<HTMLElement>("[data-fix]");
    line.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    control?.focus({ preventScroll: true });
    if (control instanceof HTMLInputElement) control.select();
    if (flash) for (const tr of document.querySelectorAll(`[data-fix-line="${row}"], [data-fix-detail="${row}"]`)) { tr.classList.remove("fix-flash"); void (tr as HTMLElement).offsetWidth; tr.classList.add("fix-flash"); }
    last.current = row;
  };
  const show = (row: number, flash = false, inList = list) => {
    const index = inList.findIndex(item => item.rec.row === row);
    if (index < 0) return;
    const target = Math.floor(index / FIX_PAGE);
    if (target !== current) { setPage(target); focusNext.current = () => focusRow(row, flash); } else focusRow(row, flash);
  };
  const what = (row: FixRow) => {
    const read = row.kind === "unit" ? readUnitValue(row.rec.value, row.rec.unit) : null;
    return read ? t("fix.what.unit", { from: unit(read.partial ? read.from.replace("/s", "") : read.from), to: unit(row.rec.unit) }) : cell(row.code, row.rec.value);
  };
  function step(direction: number) {
    const items = list.filter(open);
    if (!items.length) return;
    const here = Number((document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-fix-line], [data-fix-detail]")?.dataset.fixLine
      || (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-fix-detail]")?.dataset.fixDetail || last.current);
    const at = items.findIndex(item => item.rec.row === here);
    const index = at < 0 ? (direction > 0 ? 0 : items.length - 1) : (at + direction + items.length) % items.length, target = items[index];
    show(target.rec.row, true);
    setLive(t("fix.live.step", { n: number(fileRow(target.rec.row)), i: number(index + 1), total: number(items.length), text: what(target) }));
  }
  function reopen(row: FixRow) {
    if (!canFix || saving) return;
    const r = row.rec.row, change = pending.get(r);
    const next = new Map(pending); next.delete(r); setPending(next);
    // Converted values are already in the column unit. Reopen the exact
    // proposed digits instead of suggesting the original conversion again.
    if (change?.action === "replace") setDrafts(new Map(drafts).set(r, change.value));
    if (!row.error || change?.action === "replace") setManual(new Set(manual).add(r));
    focusNext.current = () => focusRow(r);
  }
  function clearEditor(row: number) {
    const nextErrors = new Map(errors); nextErrors.delete(row); setErrors(nextErrors);
    const nextTyped = new Map(typed); nextTyped.delete(row); setTyped(nextTyped);
    const nextDrafts = new Map(drafts); nextDrafts.delete(row); setDrafts(nextDrafts);
    const nextManual = new Set(manual); nextManual.delete(row); setManual(nextManual);
  }
  function done(row: number, change: Pending) {
    const nextPending = new Map(pending).set(row, change);
    setPending(nextPending);
    clearEditor(row);
    const still = (item: FixRow) => item.error && !nextPending.has(item.rec.row);
    const remaining = rows.filter(still), position = list.findIndex(item => item.rec.row === row);
    const next = list.filter(still).find(item => list.indexOf(item) > position) || list.find(still);
    focusNext.current = () => { if (next) show(next.rec.row); else saveRef.current?.focus(); };
    setLive(remaining.length ? t("fix.live.fixed", { rows: plural("home.rows", remaining.length) }) : t("fix.live.ready"));
  }
  function check(row: FixRow, input: HTMLInputElement) {
    const text = input.value.trim(), r = row.rec.row;
    if (readUnitValue(text, row.rec.unit)) {
      setTyped(new Map(typed).set(r, text)); const m = new Set(manual); m.delete(r); setManual(m); const e = new Map(errors); e.delete(r); setErrors(e);
      focusNext.current = () => document.querySelector<HTMLElement>(`[data-fix-yes="${r}"]`)?.focus();
      return;
    }
    const value = plainNumber(text);
    const message = value === null ? t("fix.err.number") : value < 0 ? cell("negative_value") : !row.error && text === row.rec.value.trim() ? t("fix.err.same") : "";
    if (message) { setErrors(new Map(errors).set(r, message)); input.focus(); return; }
    done(r, { action: "replace", value: text });
  }
  function yes(row: FixRow) {
    const read = readUnitValue(typed.get(row.rec.row) || row.rec.value, row.rec.unit);
    if (read) done(row.rec.row, { action: "replace", value: convertedSaved(read) });
  }
  function openSave() {
    if (fixable.length) {
      const first = list.find(needsReview);
      if (first) show(first.rec.row, true);
      else {
        const hidden = fixable[0], all = hidden.error ? rows.filter(item => seen.has(item.rec.row)) : rows;
        setFilter({ errors: hidden.error, date: null, sub: null, subName: "" });
        setPage(Math.floor(all.indexOf(hidden) / FIX_PAGE));
        focusNext.current = () => focusRow(hidden.rec.row, true);
      }
      return;
    }
    setDialog(true); setReasonError(false); setSaveError("");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canFix || saving || !pending.size || fixable.length) return;
    if (!reason.trim()) { setReasonError(true); document.getElementById("fix-reason")?.focus(); return; }
    setSaving(true); setSaveError("");
    const items = [...pending].map(([row, change]) => ({ row, ...change }));
    try {
      const count = await onSave(items, reason.trim());
      setPending(new Map()); setDialog(false); setReason("");
      setToast(t("fix.savedToast", { n: number(count) }));
      focusNext.current = () => saveRef.current?.focus();
    } catch (error) {
      const failed = error as Error & { row?: number; saved?: number[]; stale?: boolean };
      const remaining = settlePending(pending, failed.saved ?? []);
      if (failed.stale) {
        // Keep unsent values editable, but never carry a confirmation or a
        // ready-to-submit value forward to a different, unreviewed state.
        const nextDrafts = new Map(drafts), nextManual = new Set(manual);
        for (const [row, change] of remaining) if (change.action === "replace") {
          nextDrafts.set(row, change.value);
          nextManual.add(row);
        }
        setDrafts(nextDrafts); setManual(nextManual); setPending(new Map());
      } else setPending(remaining);
      setSaveError((failed.row ? t("fix.rowFailed", { n: number(failed.row), text: failed.message }) : failed.message) + (failed.saved?.length ? " " + t("fix.partial", { n: number(failed.saved.length) }) : ""));
    } finally { setSaving(false); }
  }

  // The dialog keeps focus inside; Esc and the scrim close it and give focus back (12.9).
  const dialogRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!dialog) return;
    document.getElementById("fix-reason")?.focus();
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); if (saving) return; setDialog(false); focusNext.current = () => saveRef.current?.focus(); return; }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const items = [...dialogRef.current.querySelectorAll<HTMLElement>("button, input")].filter(el => !(el as HTMLButtonElement).disabled);
      const first = items[0], lastItem = items[items.length - 1];
      if (!dialogRef.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastItem.focus(); }
      else if (!e.shiftKey && document.activeElement === lastItem) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [dialog, saving]);

  const back = <Link href={from === "overview" ? "/workspace" : "/imports"} className="link-button back-link"><Icon name="chevron-left" size={16} /><span>{t(from === "overview" ? "fix.back.overview" : "fix.back.imports")}</span></Link>;
  const meta = [plural("home.rows", report.summary.rows || report.records.length), t("fix.meta.loaded", { date: plantTime(report.created_at, zone).slice(0, 10) }), siteName].filter(Boolean).join(" · ");
  // A successful earlier save cannot suppress a new batch on the same screen.
  const editing = saving || unsaved;
  const save = structuralRow !== null
    ? allowed && <Link href="/imports/new" className="btn primary"><Icon name="upload" /><span>{t("fix.reuploadButton")}</span></Link>
    : (!pending.size && !fixable.length) || !canFix
      ? <Link href="/analytics" className="btn primary" id="fix-next" ref={el => { saveRef.current = el; }}><Icon name="calculator" /><span>{t("fix.toCalc")}</span></Link>
      : <button type="button" className="btn primary" id="fix-save" ref={el => { saveRef.current = el; }} onClick={openSave}>
          <Icon name={fixable.length ? "pencil" : "check"} />
          <span>{fixable.length ? plural("fix.saveCount", fixable.length) : t("fix.saveNow")}</span>
        </button>;

  const chips: ReactNode[] = [];
  if (filter.date) { const [y, m, d] = filter.date.split("-").map(Number), label = dayMonth(lang, y, m - 1, d);
    chips.push(<button key="date" type="button" className="filter-chip" aria-label={t("fix.chipClear", { name: label })} onClick={() => { setFilter({ ...filter, date: null }); setPage(0); }}>{label}<Icon name="x" size={16} /></button>); }
  if (filter.sub) { const label = filter.subName || formula(filter.sub);
    chips.push(<button key="sub" type="button" className="filter-chip" aria-label={t("fix.chipClear", { name: label })} onClick={() => { setFilter({ ...filter, sub: null }); setPage(0); }}>{label}<Icon name="x" size={16} /></button>); }
  const only = <label className="fix-only"><input type="checkbox" checked={filter.errors} onChange={e => { setFilter({ ...filter, errors: e.target.checked }); setPage(0); }} /><span>{t("fix.onlyErrors")}</span></label>;

  const plate = (text: string) => <span className="fix-plate"><Icon name="triangle-alert" size={16} /><span>{text}</span></span>;
  const zoneRows = rows.filter(row => row.noZone);

  function panel(row: FixRow) {
    const r = row.rec.row, id = `fix-value-${r}`;
    const confirm = row.outlier ? <button type="button" className="btn ghost" onClick={() => done(r, { action: "confirm", value: "" })}>{t("fix.correct")}</button> : null;
    if (row.kind === "upload") return (
      <div className="fix-panel"><p className="fix-why"><Icon name="triangle-alert" size={16} /><span>{cell(row.code)}</span></p><p>{t("fix.reupload")}</p>
        <div className="fix-actions"><Link href="/imports/new" className="btn" data-fix-focus={r}><Icon name="upload" /><span>{t("fix.reuploadButton")}</span></Link>{confirm}</div></div>);
    const text = typed.get(r), read = text ? readUnitValue(text, row.rec.unit) : row.kind === "unit" && !manual.has(r) ? readUnitValue(row.rec.value, row.rec.unit) : null;
    if (read && !manual.has(r)) return (
      <div className="fix-panel">
        {read.partial && <p className="fix-note">{t("fix.unitNote", { raw: text || row.rec.value, unit: unit(read.from) })}</p>}
        <p className="fix-ask" id={`fix-ask-${r}`}>{t("fix.unitAsk", { from: readable(read.number, lang) + " " + unit(read.from), to: convertedShown(read, lang) + " " + unit(row.rec.unit) })}</p>
        <div className="fix-actions"><button type="button" className="btn" data-fix-yes={r} data-fix-focus={r} aria-describedby={`fix-ask-${r}`} onClick={() => yes(row)}><Icon name="check" /><span>{t("fix.yes")}</span></button>
          <button type="button" className="btn ghost" onClick={() => { const m = new Set(manual).add(r); setManual(m); const ty = new Map(typed); ty.delete(r); setTyped(ty); focusNext.current = () => document.getElementById(id)?.focus(); }}>{t("fix.manual")}</button>{confirm}</div>
      </div>);
    const shown = errors.get(r), base = row.error && !manual.has(r) && !text ? cell(row.code, row.rec.value) : "", message = shown || base;
    const initialValue = row.error ? "" : row.rec.value;
    const updateDraft = (value: string) => {
      const next = new Map(drafts);
      if (value === initialValue) next.delete(r); else next.set(r, value);
      setDrafts(next);
    };
    const keys = (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") { e.preventDefault(); check(row, e.currentTarget); }
      if (e.key === "Escape") { const d = new Map(drafts); d.delete(r); setDrafts(d); const er = new Map(errors); er.delete(r); setErrors(er); }
    };
    return (
      <div className="fix-panel">
        <label className="fix-label" htmlFor={id}>{t("fix.valueLabel", { unit: unit(row.rec.unit) })}</label>
        <div className="fix-field">
          <input id={id} className={"fix-input" + (row.error ? " warn" : "")} inputMode="decimal" maxLength={128} autoComplete="off" data-fix-focus={r} value={drafts.get(r) ?? initialValue}
            aria-invalid={shown ? true : undefined} aria-describedby={shown ? `fix-err-${r}` : undefined} onChange={e => updateDraft(e.target.value)} onKeyDown={keys} />
          <button type="button" className="btn" onClick={e => check(row, (e.currentTarget.previousElementSibling as HTMLInputElement))}>{t("fix.done")}</button>
          {!row.error && <button type="button" className="btn ghost" onClick={() => clearEditor(r)}>{t("common.cancel")}</button>}
          {confirm}
        </div>
        {message && <p className="field-error" id={`fix-err-${r}`}><Icon name="triangle-alert" size={16} /><span>{message}</span></p>}
      </div>);
  }

  function mini(row: FixRow) {
    const m = miniChart(row, rows, open, pending, report.history || []);
    if (!m) return null;
    const rec = row.rec, u = unit(rec.unit), when = row.rejectedTime ? rec.observed_at_utc : plantTime(rec.observed_at_utc, zone), n = number(fileRow(rec.row));
    const range = readable(m.from, lang) + "–" + readable(m.to, lang) + " " + u, last = plural("fix.mini.last", m.points.length + 1), substance = formula(rec.indicator);
    const tip = m.bad === null ? t("fix.mini.tipNone", { n, date: when }) : m.read || m.above ? t("fix.mini.tipUnit", { n, date: when, raw: rec.value, unit: u, value: readable(m.bad, lang) + " " + u }) : t("fix.mini.tipRaw", { n, date: when, raw: rec.value });
    const label = (text: string, y: number) => <text className="mini-label" x={(m.badX - 12).toFixed(1)} y={y.toFixed(1)} textAnchor="end">{text}</text>;
    const go = (target: number) => { let inList = list; if (!list.some(item => item.rec.row === target)) { const all = { errors: false, date: null, sub: null, subName: "" }; setFilter(all); inList = rows; } show(target, true, inList); };
    const activate = (e: KeyboardEvent<SVGElement>, run: () => void) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); run(); } };
    return (
      <figure className="mini">
        <figcaption>{`${rec.source_id} · ${substance} · ${last}`}</figcaption>
        <svg viewBox="0 0 320 88" width="320" height="88" role="group" data-rove aria-label={t("fix.mini.aria", { equipment: rec.source_id, substance, last, range, n })}>
          <rect className="mini-range" x="8" y={m.rangeY.toFixed(1)} width="304" height={m.rangeH.toFixed(1)} rx="4" />
          {m.zeroY !== null && <line className="mini-zero" x1="8" x2="312" y1={m.zeroY.toFixed(1)} y2={m.zeroY.toFixed(1)} />}
          <polyline className="mini-line" points={m.points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} />
          {m.points.map((p, i) => {
            const date = plantTime(new Date(p.at).toISOString(), zone), value = readable(p.value, lang) + " " + u;
            const pointTip = p.row === null ? t("fix.mini.tipFile", { date, value, file: p.file || "" }) : t("fix.mini.tip", { date, value, n: number(fileRow(p.row)) });
            const target = p.row;
            return <circle key={i} className="mini-dot" cx={p.x.toFixed(1)} cy={p.y.toFixed(1)} r="3.5" role={target === null ? "img" : "button"} tabIndex={-1} data-rove-item="" aria-label={pointTip} data-tip={pointTip}
              onClick={target === null ? undefined : () => go(target)} onKeyDown={target === null ? undefined : e => activate(e, () => go(target))} />;
          })}
          <g className="mini-mark" role="button" tabIndex={0} data-rove-item="" aria-label={tip} data-tip={tip} onClick={() => focusRow(rec.row)} onKeyDown={e => activate(e, () => focusRow(rec.row))}>
            {m.bad === null ? <><circle className="mini-bad empty" cx={m.badX.toFixed(1)} cy={m.badY.toFixed(1)} r="7" />{label(t("fix.mini.none"), m.badY + 5)}</>
              : m.above ? <><path className="mini-bad" d={`M${(m.badX - 7).toFixed(1)} 16 L${(m.badX + 7).toFixed(1)} 16 L${m.badX.toFixed(1)} 3 Z`} />{label(readable(m.bad, lang) + " " + u + " ↑", 16)}</>
                : <><circle className="mini-bad" cx={m.badX.toFixed(1)} cy={m.badY.toFixed(1)} r="7" />{label(readable(m.bad, lang) + " " + u, m.badY + 5)}</>}
          </g>
        </svg>
        <p className="mini-usual">{t("fix.mini.usual", { range })}</p>
      </figure>
    );
  }

  return (
    <Shell fileFacilityId={report.demo ? undefined : report.facility_id} title={report.dataset.filename} subtitle={<>{back}<p className="fix-meta">{meta}</p></>} actions={save}>
      {!dialog && refreshAlert}
      {structuralRow !== null ? (
        <div className="banner error" role="alert" id="fix-structural">
          <Icon name="triangle-alert" /><span>{t("fix.structural", { n: number(fileRow(structuralRow)) })}</span>
        </div>
      ) : left.length ? (
        <div className="card fix-tools" role="group" aria-label={t("fix.onlyErrors")}>
          <span className="fix-counter" aria-live="polite"><Icon name="triangle-alert" size={16} /><span>{plural("fix.count", left.length)}</span></span>
          {steps && <><button type="button" className="btn fix-step" onClick={() => step(-1)}><Icon name="chevron-left" size={16} /><span>{t("fix.prev")}</span></button>
            <button type="button" className="btn fix-step" onClick={() => step(1)}><span>{t("fix.next")}</span><Icon name="chevron-right" size={16} /></button></>}
          {chips}<span className="fix-spacer" />{only}
        </div>
      ) : (
        <div className="card fix-tools done" role="group" aria-label={t("fix.onlyErrors")}>
          <span className="fix-done-mark"><Icon name="check" size={24} /></span><p className="fix-done" aria-live="polite">{t(seen.size ? "fix.allFixed" : "fix.allOk")}</p>{chips}<span className="fix-spacer" />{only}
        </div>
      )}
      {structuralRow === null && zoneRows.length > 0 && !zoneSet && (
        <section className="fix-zone" aria-labelledby="fix-zone-title">
          <div className="fix-zone-text"><h2 id="fix-zone-title">{t("fix.zone.title")}</h2><p>{t("fix.zone.rows", { site: siteName, rows: zoneRows.slice(0, 6).map(r => number(fileRow(r.rec.row))).join(", ") + (zoneRows.length > 6 ? "…" : "") })}</p></div>
          <div className="fix-zone-pick">
            <label className="sr-only" htmlFor="fix-zone">{t("fix.zone.label")}</label>
            <select id="fix-zone" value={zoneChoice} aria-invalid={zoneError || undefined} aria-describedby={zoneError ? "fix-zone-error" : undefined} onChange={e => { setZoneChoice(e.target.value); setZoneError(false); }}>
              <option value="">{t("fix.zone.choose")}</option>{ZONES.map(o => <option key={o} value={o}>{t(`fix.zone.o${o}` as Key)}</option>)}
            </select>
            <button type="button" className="btn" onClick={() => { if (!zoneChoice) setZoneError(true); else setZoneApplied(true); }}>{t("fix.zone.apply")}</button>
          </div>
          {zoneError && <p className="field-error" id="fix-zone-error"><Icon name="triangle-alert" size={16} /><span>{t("fix.zone.error")}</span></p>}
          {zoneApplied && <div className="fix-zone-after"><p>{t("fix.reupload")}</p><Link href="/imports/new" className="btn"><Icon name="upload" /><span>{t("fix.reuploadButton")}</span></Link></div>}
        </section>
      )}
      <div className="card fix-table">
        <div className="table-scroll fix-wrap">
          <table>
            <caption className="sr-only">{t("fix.caption", { name: report.dataset.filename })}</caption>
            <thead><tr>
              <th scope="col" className="c-row">{t("fix.col.row")}</th><th scope="col" className="c-time">{t("fix.col.time", { zone: zoneLabel(zone) })}</th><th scope="col" className="c-eq">{t("fix.col.equipment")}</th>
              <th scope="col" className="c-sub">{t("fix.col.substance")}</th><th scope="col" className="c-val">{t("fix.col.value")}</th><th scope="col" className="c-unit">{t("fix.col.unit")}</th>
            </tr></thead>
            <tbody>
              {paged.map(row => {
                const rec = row.rec, r = rec.row, change = pending.get(r), isOpen = open(row), fixed = Boolean(change) || (row.remediated && !row.error);
                const panelShown = canFix && showPanel(row);
                const time = row.rejectedTime ? rec.observed_at_utc : plantTime(rec.observed_at_utc, zone);
                const value = change ? <span className="fix-ok"><Icon name="check" size={16} /><span>{change.action === "confirm" ? fileNumber(rec.value, lang) : change.value}</span></span>
                  : fixed ? <span className="fix-ok"><Icon name="check" size={16} /><span>{fileNumber(rec.value, lang)}</span></span>
                    : isOpen && row.field === "value" ? plate(rec.value.trim() ? rec.value : t("fix.cell.empty")) : fileNumber(rec.value, lang);
                const cls = [panelShown ? "fix-row" : "", isOpen ? "open" : "", isOpen && !panelShown ? "warn-row" : "", fixed ? "fixed" : ""].filter(Boolean).join(" ");
                return [
                  <tr key={r} className={cls || undefined} data-fix-line={r}>
                    <td className="c-row">{canFix ? <button type="button" className="row-link" data-fix={r} aria-label={t("fix.title", { n: number(fileRow(r)) })}
                      onClick={() => reopen(row)}>{number(fileRow(r))}</button> : number(fileRow(r))}</td>
                    <td className="c-time">{row.noZone && isOpen ? <>{time}<span className="fix-plate fix-zone-plate"><Icon name="triangle-alert" size={16} /><span>{t("fix.noZone")}</span></span></> : isOpen && row.field === "observed_at_utc" ? plate(rec.observed_at_utc) : time}</td>
                    <td className="c-eq">{isOpen && row.field === "source_id" ? plate(rec.source_id) : rec.source_id}</td>
                    <td className="c-sub">{isOpen && row.field === "indicator" ? plate(rec.indicator) : formula(rec.indicator)}</td>
                    <td className="c-val">{value}</td>
                    <td className="c-unit">{isOpen && row.field === "unit" ? plate(rec.unit.trim() || t("fix.cell.empty")) : unit(rec.unit)}</td>
                  </tr>,
                  panelShown ? (() => { const chart = row.kind === "unit" || row.kind === "value" ? mini(row) : null; return (
                    <tr key={`${r}-detail`} className="detail" data-fix-detail={r}><td colSpan={6}><div className={"fix-detail" + (chart ? "" : " single")}>{panel(row)}{chart}</div></td></tr>); })() : null,
                ];
              })}
              {!paged.length && <tr><td colSpan={6} className="fix-none">{t("fix.noRows")}</td></tr>}
            </tbody>
          </table>
        </div>
        {list.length > FIX_PAGE && (
          <div className="fix-pager"><span>{t("fix.shown", { a: number(current * FIX_PAGE + 1), b: number(current * FIX_PAGE + paged.length), n: number(list.length) })}</span>
            <button type="button" className="btn" disabled={current === 0} onClick={() => setPage(current - 1)}><Icon name="chevron-left" size={16} /><span>{t("fix.pageBack")}</span></button>
            <button type="button" className="btn" disabled={current === maxPage} onClick={() => setPage(current + 1)}><span>{t("fix.pageNext")}</span><Icon name="chevron-right" size={16} /></button></div>
        )}
      </div>
      <details className="more fix-more"><summary><Icon name="chevron-down" size={16} />{t("ui.more")}</summary>{more(editing)}</details>
      <p className="sr-only" role="status" aria-live="polite">{live}</p>
      {dialog && (
        <div className="scrim" onMouseDown={e => { if (!saving && e.target === e.currentTarget) { setDialog(false); focusNext.current = () => saveRef.current?.focus(); } }}>
          <form ref={dialogRef} className="dialog" role="dialog" aria-modal="true" aria-labelledby="fix-dialog-title" noValidate onSubmit={e => void submit(e)}>
            <h2 id="fix-dialog-title">{t("fix.dialog.title")}</h2>
            <p>{t("fix.dialog.text", { n: number(pending.size) })}</p>
            <div className="field"><label htmlFor="fix-reason">{t("fix.reason")}</label>
              <input id="fix-reason" readOnly={saving} required maxLength={1000} autoComplete="off" placeholder={t("fix.reasonPlaceholder")} value={reason} aria-invalid={reasonError || undefined}
                aria-describedby={reasonError ? "fix-reason-error" : undefined} onChange={e => { setReason(e.target.value); setReasonError(false); }} />
              {reasonError && <p className="field-error" id="fix-reason-error"><Icon name="triangle-alert" size={16} /><span>{t("fix.reasonEmpty")}</span></p>}</div>
            {refreshAlert}
            {saveError && <p className="field-error" role="alert"><Icon name="triangle-alert" size={16} /><span>{saveError}</span></p>}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={saving} onClick={() => { setDialog(false); focusNext.current = () => saveRef.current?.focus(); }}>{t("common.cancel")}</button>
              <button type="submit" className="btn primary" disabled={saving || !canFix || !pending.size}>{saving ? t("fix.saving") : t("fix.saveNow")}</button>
            </div>
          </form>
        </div>
      )}
      {toast && <Toast message={toast} onClose={() => setToast("")} />}
      <ChartTip />
    </Shell>
  );
}

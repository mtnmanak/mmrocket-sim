import { useLayoutEffect, useRef, useState } from 'react';
import { isComposingKey } from '../services/keyboardComposition.js';
import { fmtFieldValue, readDecimal } from '../prefs/units.js';
import { usePrefs } from '../prefs/PrefsContext.js';

/** An unfocused field has written no text of its own (`ownText`). */
const NO_TEXT: ReadonlySet<string> = new Set();

export interface NumFieldTransaction {
  /** Transaction boundaries around live commits. */
  onEditStart: () => void;
  onEditEnd: () => void;
  onEditRollback: () => boolean;
}

/**
 * Numeric input that lets the user TYPE anything mid-edit (including "-",
 * clearing the field, or pasting) without the value snapping back to 0 —
 * the classic failure of a controlled <input type="number">.
 *
 * Behavior:
 * - While focused, keystrokes edit a local draft string. Every draft that
 *   parses to a valid number is committed live; invalid drafts ("e", "abc",
 *   a negative where negatives aren't allowed, out-of-range, a grouped
 *   "10,000") show an error border and commit nothing — except a draft over
 *   `max` with `clampToMax`, which keeps the error border and commits `max`.
 *   `clampToBounds` also commits the minimum for a draft below it, reporting
 *   the requested and bounded values through `onClamp`.
 *   A single comma is a decimal separator ("1,5" is 1.5) — see `readDecimal`
 *   in prefs/units. Text the field wrote itself is read as it was written
 *   (see `ownText`).
 * - Blur/Enter keeps an accepted number followed by a unit or other text
 *   without digits ("450mm"), including an accepted clamp or step. A refused
 *   number (with or without a suffix), other text ("10 000", "1/2", "abc")
 *   or an incomplete draft rolls back to before typing, including a preceding
 *   step. A caller's transaction rolls back to focus. A blank is incomplete
 *   unless nullable. A retained invalid draft stays visible after blur.
 * - Unfocused, the box always shows `value`. The draft exists only while the
 *   input has focus, so a spinner click — which never focuses it — cannot
 *   leave one behind for the next component, an undo or a unit switch.
 * - Unfocused display uses the selected decimals, or 3 significant figures for
 *   a value too small for that (display only — the stored value keeps full
 *   precision). Focus seeds up to 12 significant digits to strip conversion
 *   noise; this formatting never commits, and typed drafts keep every digit.
 * - Clearing the field commits null when `nullable` (blank = auto/calculated
 *   fields); otherwise it's treated as an incomplete draft.
 * - ArrowUp/ArrowDown and the spinner buttons step by `step`, from the draft,
 *   the value or the auto value; a blank field with none of those commits
 *   nothing and just takes focus.
 */
export function NumField<T>({
  value, onCommit, nullable = false, min, max: configuredMax, retainAboveMax = false, allowNegative = false,
  integer = false, step = 1, placeholder, autoValue, ariaLabel, id, invalid = false, describedBy,
  clampToMax = false, clampToBounds = false, onClamp, validate, onEditStart, onEditEnd, onEditCancel,
  keepInvalidDraft = false, restore, onRefusedBlur, editContext, onEditRollback, onDraftInvalid,
}: {
  value: number | undefined;
  /** Return false to refuse the value. Typing distinguishes draft changes from steps. */
  onCommit: (v: number | null, editing: boolean, typing: boolean) => unknown;
  /** Optional transaction boundaries; valid prefixes still commit live. */
  onEditStart?: () => void;
  onEditEnd?: () => void;
  /** Optional transaction rollback on Escape or when the finished draft is refused. */
  onEditCancel?: () => void | boolean;
  /** Roll back an edit transaction on refusal while leaving Escape handling to the caller. */
  onEditRollback?: (stored: T | undefined) => boolean;
  /** Capture the stored value before typing and restore it without a unit round trip or commit side effects. */
  restore?: { value: T; apply: (previous: T) => void };
  /** Called after a refusal on blur for callers that already explain refusals. */
  onRefusedBlur?: (restored: boolean, refusedByCaller: boolean) => void;
  /** Called with the field's `id` when its draft becomes refused or unfinished ("-", ".") or stops being so. Pass a stable function. */
  onDraftInvalid?: (id: string, invalid: boolean) => void;
  /** Identity of the record being edited when a field can outlive that record. */
  editContext?: string | null;
  nullable?: boolean;
  min?: number;
  max?: number;
  /** A retained value above max is the ceiling until this edit loses focus. */
  retainAboveMax?: boolean;
  allowNegative?: boolean;
  integer?: boolean;
  step?: number;
  placeholder?: string;
  /**
   * The computed/auto value a BLANK field is standing in for, in the same unit
   * as `value`. Only the spinner and the arrow keys use it: they step from it,
   * and with no such figure at all they commit nothing (see `stepBy`).
   *
   * Why that matters. A blank field here does not mean "zero", it means "use
   * the computed value the placeholder is showing" — a measured mass of 245.3 g,
   * an LV-Haack shape parameter of 0.333, a rail button's kernel default. One
   * click on ▾ used to commit `0 - step` clamped to 0, i.e. a hard zero, and
   * one click on ▴ committed `step` itself: the measured-mass box then reported
   * "245.3 g LIGHTER than the model" for a rocket nobody had weighed, and the
   * nose shape parameter dropped from 0.333 to 0.05, moving the nose's volume,
   * mass and CP. Optional: when it is not given, a number inside `placeholder`
   * is used instead (see `autoBase` below), which covers every caller that
   * already renders the auto value there.
   */
  autoValue?: number;
  ariaLabel?: string;
  /**
   * Put on the real <input>, so a sibling `<label htmlFor>` can focus it.
   * Without this a label pointing at the field reached nothing — the wrapper
   * div is not a labelable element — and clicking the label did nothing while
   * a neighbouring <select>'s label worked, which is the inconsistency a user
   * notices.
   */
  id?: string;
  /**
   * The caller's verdict on the COMMITTED value, put on the input as
   * `aria-invalid` (v0.118: the weighed pad mass rendered greyed and not
   * applied because the motor set changed since the weighing). Separate from
   * the draft check above, which is about what is being typed; the error
   * border stays the draft's — the caller styles its own state.
   */
  invalid?: boolean;
  /** `aria-describedby`: the id of the line that explains the field's state. */
  describedBy?: string;
  /**
   * A typed value above `max` commits `max`, instead of nothing. The draft
   * stays as typed and flagged invalid, so blur is what shows the stored value.
   * For a count, where it matters because every draft commits live: typing
   * "12" into a field capped at 8 goes through "1" first, and refusing the
   * "12" left that 1 stored — twelve fins asked for, a ONE-fin set (review of
   * audit 2026-09-22). Below `min`, fractions and junk are still refused.
   */
  clampToMax?: boolean;
  /** Commit a bounded typed value; keep its invalid draft visible until blur. */
  clampToBounds?: boolean;
  onClamp?: (requested: number, bounded: number) => void;
  /** Extra draft/step check, e.g. a finite display value that overflows in SI. */
  validate?: (v: number) => boolean;
  /** Keep invalid text visible and marked after focus leaves the field. */
  keepInvalidDraft?: boolean;
}) {
  const { prefs } = usePrefs();
  const [draft, setDraft] = useState<string | null>(null);
  /**
   * Whether the input itself has focus. The draft is an EDITING state and means
   * nothing once focus is gone, so it is shown, stepped from and validated
   * only while this is true (audit 2026-09-22, HIGH).
   *
   * It used to be `draft !== null` alone, and the spinner broke that: ▴/▾
   * `preventDefault` their mousedown so a click never focuses the input, yet
   * `stepBy` wrote its result into the draft — which only onBlur clears, and
   * onBlur never came. The draft then outlived everything: PropertyPanel is
   * the same element for every selected component, so tube B's blank Mass
   * override showed tube A's 45.1 g, and one ▴ on B committed 45.2 g onto a
   * tube whose computed mass was 120 g. Undo and unit switches kept it too.
   */
  const [focused, setFocused] = useState(false);
  const live = focused || keepInvalidDraft ? draft : null;
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const edit = useRef<{
    before?: { display: number | undefined; stored: { value: T } | undefined } | null;
    justCommitted?: boolean;
    accepted?: number | null;
    typed?: boolean;
  }>({});
  const seen = useRef({ value, editContext });
  const [refusedByCaller, setRefusedByCaller] = useState(false);
  /**
   * The text this field put in the box itself since it took focus — the value
   * as it was displayed, the focus draft that spells it out, each focused
   * step's result — read back as it was WRITTEN: with a decimal point, as the
   * app prints every number, never as a thousands group (audit 2026-09-30). In
   * a decimal-comma locale `readDecimal` refuses "1.625", because that is how
   * 1625 is written there, so the field refused its own value: focusing 1.625
   * in (any eighth of an inch) turned it red before a key was pressed, and
   * deleting the 5 and typing it back left 1.62 stored. A number typed from
   * scratch is read exactly as before. Emptied on blur: the next value, and
   * its text, are the parent's.
   */
  const [ownText, setOwnText] = useState<ReadonlySet<string>>(NO_TEXT);
  const [focusSeed, setFocusSeed] = useState<{ text: string; value: number | undefined } | null>(null);
  useLayoutEffect(() => {
    const previous = seen.current;
    seen.current = { value, editContext };
    const { justCommitted } = edit.current;
    edit.current.justCommitted = false;
    if (focused && (previous.editContext !== editContext || (!justCommitted && !Object.is(value, previous.value)))) {
      edit.current.before = null;
      edit.current.accepted = undefined;
    }
  });

  const retainedMax = focusSeed ? focusSeed.value : value;
  const max = retainAboveMax && configuredMax !== undefined && retainedMax !== undefined
    ? Math.max(configuredMax, retainedMax) : configuredMax;
  const lowBound = min !== undefined ? min : (allowNegative ? undefined : 0);
  /**
   * iOS's decimal pad has no minus key, so a field that takes a negative gets
   * the full keyboard instead (audit 2026-09-22): with `inputMode="decimal"`
   * everywhere, no iPhone user could type a negative cant, offset or CG.
   * Fields that cannot go negative keep the compact pad.
   */
  const inputMode = lowBound === undefined || lowBound < 0 ? 'text' : 'decimal';

  const read = (s: string) => ownText.has(s.trim()) ? readDecimal(s, false) : readDecimal(s);

  /** `capped` false skips max, and also min for clampToBounds. */
  const parse = (s: string, capped = true): number | null => {
    // "1,5" is 1.5; "10,000" is refused rather than read as 10 (readDecimal) —
    // unless this field wrote the text itself, which reads as written (ownText).
    const t = s.trim();
    let v = read(s);
    if (v === null) return null;
    // The text this field remembered for a draft it snapped to this exact
    // bound (see change()) stays that bound's alias even after the displayed
    // precision changes. The value check retires it when the bound moves.
    const ownAlias = (bound: number) => lastTyped.current?.value === bound && t === lastTyped.current.text;
    if ((capped || !clampToBounds) && lowBound !== undefined) {
      // Only the displayed fractional floor and this field's own seed or
      // remembered text for that exact floor are aliases. Other smaller drafts
      // remain refused. Zero/integer minima read back exactly; unchanged.
      if (!Number.isInteger(lowBound) && (v === Number(fmtFieldValue(lowBound, prefs.fieldPrecision))
        || (focusSeed?.value === lowBound && t === focusSeed.text) || ownAlias(lowBound))) v = lowBound;
      else if (v < lowBound) return null;
    }
    if (capped && max !== undefined) {
      // Typing the displayed ceiling must still reach the exact stored limit.
      if (v === Number(fmtFieldValue(max, prefs.fieldPrecision)) || ownAlias(max)) v = max;
      else if (v > max) return null;
    }
    if (integer && !Number.isInteger(v)) return null;
    // Register: Batch/Drag typed overflows. Refuse and flag the same draft,
    // before any caller can store an infinite unit conversion.
    if (validate && !validate(v)) return null;
    return v;
  };

  // "-", ".", "-." (and their decimal-comma spellings) are incomplete — no
  // error styling — not invalid.
  const isIncomplete = (t: string) => /^-?[.,]?$/.test(t);

  // The selected decimals, or three significant figures where those would
  // round a real value away: in metres a 0.4 mm wall is 0.0004, and it used to
  // show as "0" (audit 2026-09-22). Values of 0.1 and up read exactly as before.
  // One definition (units.ts), which the weather UI's text also prints with.
  const fmtDisplay = (v: number | undefined) =>
    v === undefined ? '' : fmtFieldValue(v, prefs.fieldPrecision);
  /**
   * The text last typed here and the number it committed. Refocusing a value
   * the user just typed shows exactly what they typed, in every unit: a
   * conversion round trip (°F → K → °F, in → m → in) cannot then put noise
   * in front of their Backspace (N005 review, three rounds of unit-by-unit
   * cleanup before this).
   */
  const lastTyped = useRef<{ text: string; value: number } | null>(null);
  const fmtEdit = (v: number | undefined) => {
    if (v === undefined) return '';
    const typed = lastTyped.current;
    // An echo of the typed value through a unit round trip differs by ~1e-14;
    // anything farther apart is a different value (a cancel, an undo).
    if (typed && Math.abs(v - typed.value) <= 1e-12 * Math.max(1, Math.abs(typed.value))) return typed.text;
    // A value from elsewhere: 12 significant digits, counted from at least the
    // units place. Rounding relative to |v| alone kept an affine conversion's
    // noise near zero (0 °F read back as 1.4e-14, 0.01 °F as 0.00999999999999);
    // no field holds a meaningful value below 1e-12 of its display unit.
    const places = Math.max(0, 12 - Math.floor(Math.log10(Math.max(1, Math.abs(v)))));
    return String(Number(Number(v.toFixed(Math.min(places, 100))).toPrecision(12)));
  };

  const shown = live !== null ? live : fmtDisplay(value);
  const draftInvalid = live !== null && (refusedByCaller
    || (live.trim() === '' ? keepInvalidDraft && !nullable
      : (keepInvalidDraft || !isIncomplete(live.trim())) && parse(live) === null));
  const unsettled = draftInvalid || (live !== null && live.trim() !== '' && isIncomplete(live.trim()));
  useLayoutEffect(() => {
    if (!unsettled || !onDraftInvalid || id === undefined) return;
    onDraftInvalid(id, true);
    return () => onDraftInvalid(id, false);
  }, [unsettled, onDraftInvalid, id]);
  // A refused text that a unit change makes readable was never entered: show the value in force again.
  useLayoutEffect(() => {
    if (keepInvalidDraft && !focused && draft !== null && !unsettled) setDraft(null);
  }, [keepInvalidDraft, focused, draft, unsettled]);

  const commit = (next: number | null, typing: boolean, entered = next): boolean => {
    if (focused && edit.current.before === null) {
      // Rebase an interrupted transaction before the next commit.
      edit.current.before = undefined;
      onEditStart?.();
    }
    const before = { display: value, stored: restore };
    if (onCommit(next, focused, typing) === false) return false;
    if (focused) {
      edit.current.justCommitted = true;
      edit.current.accepted = entered;
      if (typing || onEditCancel || onEditRollback) edit.current.before ??= before;
      else edit.current.before = undefined;
    }
    return true;
  };

  const change = (s: string) => {
    setDraft(s);
    setRefusedByCaller(false);
    edit.current.typed = true;
    const v = parse(s);
    if (v !== null) {
      // Canonical, not literal: "1,625" typed in a decimal-comma locale is
      // remembered as "1.625", the form the field's own text is read back in
      // (a literal comma + three digits reads as a thousands group there).
      // String() of the parsed number keeps every typed digit.
      // A draft snapped to a bound (its displayed alias, e.g. "-76" at a
      // -76.00000000000006 floor or "3.142" at a Math.PI ceiling) is remembered
      // as the TYPED number with the exact bound as its value: refocus shows
      // the alias, which snaps again, never the bound's float noise, and never
      // a 12-digit rounding that can fall just outside the bound.
      const raw = read(s) ?? v;
      lastTyped.current = { text: String(raw), value: v };
      setRefusedByCaller(!commit(v, true, raw));
    } else if (!s.trim()) {
      if (nullable) setRefusedByCaller(!commit(null, true));
    } else if (clampToBounds || (clampToMax && max !== undefined)) {
      const requested = parse(s, false);
      if (requested !== null) {
        const bounded = Math.min(max ?? Infinity, Math.max(lowBound ?? -Infinity, requested));
        if (clampToBounds) lastTyped.current = null;
        const accepted = commit(bounded, true, read(s) ?? requested);
        setRefusedByCaller(!accepted);
        if (clampToBounds && accepted) onClamp?.(requested, bounded);
      }
    }
  };

  /**
   * The value a blank field is standing in for. `autoValue` wins; failing that
   * we read the number back out of the placeholder, because in every call site
   * in the app a placeholder that CONTAINS a number is the field's own auto
   * value rendered in the field's own unit — "245.3" (MeasuredMassBox),
   * "auto: 12.345" and "default: 0.333" (PropertyPanel), "design: 76.2"
   * (App.tsx's max motor length). Placeholders that name a state rather than a
   * number — "—", "auto", "standard", "plugged", "no limit" — contain no
   * digits, so there is no base and the spinner commits nothing (`stepBy`).
   *
   * If you add a placeholder that contains a number which is NOT the auto value
   * (an "e.g. 25" hint, say), pass `autoValue` explicitly or the spinner will
   * step from your example.
   */
  const autoBase = (): number | undefined => {
    if (autoValue !== undefined && Number.isFinite(autoValue)) return autoValue;
    const m = placeholder?.match(/-?\d+(?:\.\d+)?/);
    if (!m) return undefined;
    const v = Number(m[0]);
    return Number.isFinite(v) ? v : undefined;
  };

  const stepBy = (dir: 1 | -1) => {
    // An invalid retained draft steps from the committed value.
    const base = (live !== null && !(keepInvalidDraft && draftInvalid) ? parse(live) : null) ?? value ?? autoBase();
    // A blank field with no figure behind it: nothing to step FROM, so commit
    // nothing and put the caret in the box for typing instead. This used to
    // seed from 0, and a blank there is rarely "zero" (audit 2026-09-22): ▴ on
    // a blank Cd override ("auto") committed 0.05 and ▾ committed 0, either
    // one replacing the component's whole computed drag; the launch time step
    // ("standard", i.e. 0.05 s) committed its 0.01 s floor, making every
    // simulation 3.7-6.0x slower to run; ▴ on a plugged motor's delay
    // committed a 1 s ejection; and a mass override with no computed mass to
    // show committed 0.1 g.
    if (base === undefined) {
      if (!focused) inputRef.current?.focus();
      return;
    }
    let next = base + dir * step;
    // Snap float noise (0.30000000000000004) to the step's precision.
    const decimals = Math.max(0, -Math.floor(Math.log10(step)) + 1);
    next = Number(next.toFixed(Math.min(9, decimals + 1)));
    if (lowBound !== undefined && next < lowBound) next = lowBound;
    if (max !== undefined && next > max) next = max;
    if (integer) next = Math.round(next);
    if (!Number.isFinite(next) || (validate && !validate(next))) return;
    // Focused, the draft follows the step so the box shows it and a second
    // step works off it. Unfocused, the parent's re-render with the committed
    // value is what the box shows — see `focused` above.
    setRefusedByCaller(!commit(next, false));
    edit.current.typed = false;
    if (focused) {
      const text = next === lowBound && !Number.isInteger(next) ? fmtDisplay(next) : String(next);
      setOwnText((prev) => new Set(prev).add(text));
      setDraft(text);
    } else if (keepInvalidDraft) setDraft(null);
  };

  return (
    <div className="numfield">
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode={inputMode}
        className={draftInvalid ? 'num-invalid' : undefined}
        value={shown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={draftInvalid || invalid || undefined}
        aria-describedby={describedBy}
        onFocus={() => {
          cancelled.current = false;
          const seed = keepInvalidDraft && draftInvalid ? draft! : fmtEdit(value);
          // The number in the box is accepted already: a unit typed after it refuses nothing.
          edit.current = { accepted: readDecimal(seed, false) ?? undefined };
          setRefusedByCaller(false);
          onEditStart?.();
          setFocused(true);
          setFocusSeed({ text: seed, value });
          setOwnText(new Set([fmtDisplay(value), seed]));
          setDraft(seed);
        }}
        onChange={(e) => change(e.target.value)}
        onBlur={() => {
          const { typed } = edit.current;
          const end = draft?.trim() ?? '';
          // "12.5." and "12.5 in" lead with 12.5.
          const leading = end.match(/^[+-]?(?:\d[\d.,]*|[.,]\d[\d.,]*)(?:[eE][+-]?\d+)?/)?.[0].replace(/[.,]+$/, '');
          const prefix = leading === undefined ? null : read(leading);
          const digitsAfter = leading !== undefined && /\d/.test(end.slice(leading.length));
          let refusedNumber = false;
          let callerRefused = refusedByCaller;
          if (typed && !refusedByCaller && !cancelled.current && end !== '' && !isIncomplete(end) && parse(end) === null
            && (keepInvalidDraft || prefix === null || digitsAfter || prefix !== edit.current.accepted)) {
            // A box that keeps showing the refused text must not fly its first digits meanwhile.
            // Digits corrected in front of a unit ("450mm" to "456mm") were never offered on their own. A pasted
            // "2 in" is not taken: nothing here reads units, and it would store 2 of the box's own.
            const corrected = !edit.current.before || keepInvalidDraft || digitsAfter || prefix === null ? null : parse(leading!);
            if (corrected === null) refusedNumber = true;
            else if (commit(corrected, true, prefix)) lastTyped.current = { text: String(prefix), value: corrected };
            else callerRefused = true;
          }
          const { before } = edit.current;
          const refused = typed && (callerRefused || refusedNumber || (end === '' ? !nullable : isIncomplete(end)));
          let restored = false;
          let rolledBackTransaction = false;
          if (!cancelled.current && refused && before) {
            rolledBackTransaction = onEditRollback?.(before.stored?.value) ?? (onEditCancel !== undefined && onEditCancel() !== false);
            restored = rolledBackTransaction;
            if (!restored && restore && before.stored) {
              restore.apply(before.stored.value);
              restored = true;
            } else if (!restored && !Object.is(value, before.display) && (before.display !== undefined || nullable)) {
              restored = onCommit(before.display ?? null, true, false) !== false;
            }
            if (restored) lastTyped.current = null;
          }
          if (!cancelled.current && refused) onRefusedBlur?.(restored, callerRefused);
          setFocused(false);
          if (!keepInvalidDraft || !draftInvalid || cancelled.current) {
            setDraft(null);
            setRefusedByCaller(false);
          }
          setOwnText(NO_TEXT);
          setFocusSeed(null);
          if (!cancelled.current && !rolledBackTransaction) onEditEnd?.();
        }}
        onKeyDown={(e) => {
          if (isComposingKey(e.nativeEvent)) return;
          if (e.key === 'ArrowUp') { e.preventDefault(); stepBy(1); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); stepBy(-1); }
          else if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          else if (e.key === 'Escape' && onEditCancel) {
            e.preventDefault();
            cancelled.current = true;
            lastTyped.current = null;
            onEditCancel();
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      <span className="numfield-spin">
        <button type="button" tabIndex={-1} aria-label="Increment"
          onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(1)}>▴</button>
        <button type="button" tabIndex={-1} aria-label="Decrement"
          onMouseDown={(e) => e.preventDefault()} onClick={() => stepBy(-1)}>▾</button>
      </span>
    </div>
  );
}

import { NoteLabel, noteClass, type NoteTier } from './Note.js';
import { WarningCode } from './WarningCode.js';
import { importNoteCode } from '../services/noteExplanations.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { changesText, highestTier, orderedLines, tierRank, type NoteGroup } from '../services/importNotes.js';

/**
 * The app's transient-message strip (issues-2026-08-23a.md, Big Dog via TRF).
 *
 * It replaces the `.file-note` block that sat between the workspace tabs and
 * the tab panel. Two things were wrong with that block and both are structural:
 *
 *  - It was BIG and it was in the way. An imported file's note is one sentence
 *    per honesty item plus one per motor mount, joined with newlines into a
 *    `white-space: pre-line` box with no max height, so a staged multi-config
 *    file produced a ten-line slab across the top of the workspace. On desktop
 *    the Design tab's hero canvas has a fixed height that did not budget for
 *    it, so the note did not shrink the drawing — it shoved it below the fold.
 *    (Since v0.074 the bar publishes its measured height as `--notice-h`, and
 *    the canvas and the footer band both budget for it — see the effect below.)
 *
 *  - Everything used the same tan box: import trivia, "share link copied",
 *    export failures, and HIGH-priority flight-safety warnings alike. There was
 *    no severity, so nothing could be made quieter without making errors
 *    quieter too.
 *
 * So: one line at the bottom of the window, out of the workspace entirely,
 * carrying a severity. Routine information stays collapsed and announces
 * politely; a warning or an error opens itself and announces assertively.
 *
 * The announcing is done by two ALWAYS-MOUNTED regions beside the bar, not by
 * the bar (audit 2026-09-22). The bar used to be the live region itself, and
 * it rendered null while empty, so the region arrived in the same commit as
 * its first message — the case a screen reader announces least reliably. And
 * collapsed it showed only its lead notice, so a routine note arriving beside
 * another one changed the live text by "+1" and nothing else. The regions say
 * what is NEW, in words, and the collapsed bar leads with the newest notice.
 */

export type NoticeSeverity = 'info' | 'warn' | 'error';

export interface Notice {
  /** Stable within a kind; unchanged severity and text do not re-open the bar. */
  id: string;
  severity: NoticeSeverity;
  tier?: NoteTier;
  text: string;
  /**
   * A file-open/restore note's lines, each with its producer's tier (D7 §4).
   * `text` still holds the whole note, for the announcer key and the ×'s name;
   * the bar draws the group instead: collapsed, its most important line and
   * "N changes" under the highest line's tier; expanded, Danger → Caution →
   * Information, each line in its own treatment.
   */
  group?: NoteGroup;
  /** Open this informational note once on arrival; later collapse still wins. */
  expand?: boolean;
  /** Present when the user is allowed to dismiss this one. */
  onDismiss?: () => void;
  /**
   * Said by the announcers but never drawn on the bar: a message whose one
   * visible block lives beside the operation that failed (a failed save or
   * export's Danger note in the header). Drawing it here as well showed the
   * same words twice (review of NOTES-1, finding 7).
   */
  announceOnly?: boolean;
}

const RANK: Record<NoticeSeverity, number> = { info: 0, warn: 1, error: 2 };

// Warn and error carried the same glyph until v0.076 — severity then hung on
// a 1–2px border color alone.
const GLYPH: Record<NoticeSeverity, string> = { info: 'i', warn: '⚠', error: '⛔' };

const LABEL: Record<NoticeSeverity, string> = {
  info: 'Notice', warn: 'Warning', error: 'Error',
};

/** First line only — what the collapsed bar shows. */
const firstLine = (text: string): string => {
  const line = text.split('\n', 1)[0] ?? '';
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
};

/** A group's lines, most important first; empty for a plain notice. */
const groupLines = (n: Notice) => orderedLines(n.group?.lines ?? []);

/** The notice's visual tier: its own, else (a group) its highest line's. */
const tierOf = (n: Notice): NoteTier => n.tier ?? (n.group ? highestTier(n.group.lines) : 'information');

/** The severity whose glyph and tint a tier needs: Caution is drawn as a warning, Danger as an error. */
const TIER_LOOK: Record<NoteTier, NoticeSeverity> = { information: 'info', caution: 'warn', danger: 'error' };

/**
 * What a notice LOOKS like: the higher of its severity and its filled tier.
 * A Caution line on an info notice drew the information glyph "i" on an
 * untinted bar (review of b9-int, finding 13). Announcements keep the
 * severity itself (LABEL, the polite/assertive split): only the look follows.
 */
const lookOf = (n: Notice): NoticeSeverity => {
  const tier = TIER_LOOK[tierOf(n)];
  return RANK[tier] > RANK[n.severity] ? tier : n.severity;
};

/**
 * The one line a collapsed group shows and the announcer says: its most
 * important line and how many there are — not "Loaded …", which is the
 * group's heading. A group with no lines is its heading alone.
 */
const groupSummary = (n: Notice): string | null => {
  const lines = groupLines(n);
  // A headless one-line group (a configuration switch's receipt) reads as itself.
  if (!lines.length || (!n.group?.heading && lines.length === 1)) return null;
  return `${firstLine(lines[0]!.text)} — ${changesText(lines.length)}`;
};

/**
 * What makes a notice NEW for expansion, the announcer and "newest first": its words
 * as well as its id. The file note is ONE id ('file-note') whose text is
 * replaced — "Saved “X”", then "Share link copied" — so an id-only key would
 * never hear the second.
 */
const noticeKey = (n: Notice): string => `${n.id}\u0000${n.severity}\u0000${n.text}`;
const sameGroup = (before: Notice, after: Notice) => before.id === after.id && !!before.group && !!after.group
  && before.group.heading === after.group.heading;
const isQuietUpdate = (before: Notice, after: Notice): boolean => {
  if (before.id !== after.id || RANK[after.severity] > RANK[before.severity]) return false;
  if (!before.group || !after.group) return !before.group && !after.group && before.text === after.text;
  if (!sameGroup(before, after) || before.group.lines.length < after.group.lines.length) return false;
  const lines = before.group.lines.slice();
  return after.group.lines.every(line => {
    const index = lines.findIndex(old => old.kind === line.kind && old.tier === line.tier && old.text === line.text);
    if (index < 0) return false;
    lines.splice(index, 1);
    return true;
  });
};
const noticeCount = (count: number): string => `${count} notice${count === 1 ? '' : 's'}`;

type NoticeView = 'closed' | 'all' | ReadonlySet<string>;

/**
 * What the announcer says for one notice: routine information as the one line
 * the collapsed bar shows, a problem in full, because a problem is what opens
 * the bar — the same text a sighted user is shown.
 */
const spoken = (n: Notice): string => {
  // A group is announced once, as its summary (D7 §4): the lines stay on the
  // bar to be read, rather than dozens of sentences said at once.
  const summary = groupSummary(n);
  if (summary !== null) {
    const tier = tierOf(n);
    const word = tier === 'danger' ? 'Danger: ' : tier === 'caution' ? 'Caution: ' : '';
    return `${LABEL[n.severity]}: ${n.group?.heading ? `${n.group.heading} ` : ''}${word}${summary}.`;
  }
  return `${LABEL[n.severity]}: ${n.severity === 'info' && !n.expand ? firstLine(n.text) : n.text}`;
};

/** A group of one Caution or Danger line, whose label already draws the group's icon. */
const iconInOnlyLine = (n: Notice) => !!n.group && !n.group.heading && n.group.lines.length === 1
  && tierOf(n) !== 'information' && TIER_LOOK[tierOf(n)] === lookOf(n);

export function NoticeBar({ notices: all }: { notices: Notice[] }) {
  /** What the bar draws; the announcers below still speak for every notice. */
  const notices = useMemo(() => all.filter((n) => !n.announceOnly), [all]);

  // The bar's tint follows what its notices look like, filled tiers included.
  const worst = notices.reduce<NoticeSeverity>(
    (acc, n) => (RANK[lookOf(n)] > RANK[acc] ? lookOf(n) : acc), 'info');
  const key = notices.map((n) => `${n.id}:${n.severity}`).join('|');
  const textKey = notices.map(noticeKey).join('\u0001');

  /**
   * When each notice on the bar first appeared, as a batch number: notices
   * that arrive together share one, so on the first render the App's own
   * order still decides. Update the view in the same render so a dismissal
   * can restore focus to the toggle in its final state.
   */
  const [age, setAge] = useState<{
    textKey: string;
    notices: readonly Notice[];
    batch: ReadonlyMap<string, number>;
    next: number;
    view: NoticeView;
  }>({ textKey: '', notices: [], batch: new Map(), next: 0, view: 'closed' });
  const { view } = age;
  if (age.textKey !== textKey) {
    const batch = new Map<string, number>();
    const previousKeys = new Map<Notice, string>();
    for (const n of notices) {
      const k = noticeKey(n);
      const earlier = age.batch.has(k) ? k : age.notices.find(old => isQuietUpdate(old, n));
      const previous = typeof earlier === 'string' ? earlier : earlier && noticeKey(earlier);
      if (previous !== undefined) previousKeys.set(n, previous);
      batch.set(k, (previous === undefined ? undefined : age.batch.get(previous)) ?? age.next);
    }
    let nextView = view;
    if (notices.length === 0) {
      nextView = 'closed';
    } else if (view !== 'all') {
      // What is in view stays until it goes or the user closes the bar, and whatever
      // arrives while it is open joins it, even in the update that takes the last one
      // away: a receipt ("Saved") must not hide behind the count.
      const arriving = notices.filter(n => !previousKeys.has(n));
      const inView = view === 'closed' ? [] : notices.filter(n => view.has(previousKeys.get(n) ?? noticeKey(n)));
      // A new caution can explain why the file's opening note lost a line.
      // Keep that revised note beside the caution when it opens the bar.
      const revised = arriving.some(n => n.severity !== 'info') ? notices.filter(n => {
        const previous = previousKeys.get(n);
        return n.group?.heading && previous !== undefined && previous !== noticeKey(n);
      }) : [];
      const visible = view !== 'closed' || arriving.some(n => n.severity !== 'info' || n.expand
        // A group without a heading is a new routine note each time, such as a configuration switch.
        || (!!n.group?.heading && age.notices.some(old => sameGroup(old, n))))
        ? [...inView, ...arriving, ...revised] : [];
      nextView = visible.length ? new Set(visible.map(noticeKey)) : 'closed';
    }
    setAge({ textKey, notices, batch, next: age.next + 1, view: nextView });
  }
  const expanded = view !== 'closed';
  const shown = view === 'all' ? notices : view === 'closed' ? [] : notices.filter(n => view.has(noticeKey(n)));
  const more = expanded ? notices.length - shown.length : 0;

  /**
   * The announcers' text: every notice not on the bar last time, routine ones
   * politely and problems assertively. Set AFTER commit (an effect), so even
   * on the very first render the regions already exist, empty, when their
   * text arrives. `seq` keys the spoken element: the same words said again
   * after they went away are a new event, and replacing the element is a DOM
   * change a screen reader hears where re-setting identical text is not.
   * Leave the last announcement in place on a quiet update, except when
   * a warning has been downgraded and should leave the assertive region.
   */
  const onBar = useRef<readonly Notice[]>([]);
  const [said, setSaid] = useState({ seq: 0, polite: '', assertive: [] as Notice[] });
  const spokenKey = all.map(noticeKey).join('\u0001');
  useEffect(() => {
    const before = onBar.current;
    onBar.current = all;
    const keys = new Set(before.map(noticeKey));
    const fresh = all.filter(n => !keys.has(noticeKey(n)) && !before.some(old => isQuietUpdate(old, n)));
    if (fresh.length === 0) {
      const downgraded = all.filter(n => before.some(old => RANK[old.severity] > RANK[n.severity] && isQuietUpdate(old, n)));
      if (downgraded.length) {
        setSaid(prev => ({ ...prev, assertive: prev.assertive.filter(n =>
          !downgraded.some(current => RANK[current.severity] < RANK[n.severity] && isQuietUpdate(n, current))) }));
      }
      return;
    }
    setSaid((prev) => ({
      seq: prev.seq + 1,
      polite: fresh.filter(n => n.severity === 'info').map(spoken).join(' '),
      assertive: fresh.filter(n => n.severity !== 'info'),
    }));
  }, [spokenKey, all]);

  useEffect(() => {
    document.body.classList.toggle('has-notice', notices.length > 0);
    return () => document.body.classList.remove('has-notice');
  }, [notices.length]);

  // Publish the bar's LIVE height as --notice-h so everything that would
  // otherwise end up underneath it (the footer band, the Design tab's hero
  // canvas) can budget for it. A static reserve cannot do this job: the bar
  // is `position: fixed`, and expanded it may grow to 40vh. Measured rather
  // than assumed, and re-measured on every resize — a long notice reflows to
  // two lines when the window narrows.
  const barRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const outsideFocus = useRef<HTMLElement | null>(null);
  const focusedControl = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const removed = focusedControl.current;
    const target = toggleRef.current ?? outsideFocus.current;
    // The way back ends with the bar: reused by a later bar, it would scroll
    // the page to a control the user left long ago.
    if (!toggleRef.current) outsideFocus.current = null;
    if (!removed || removed.isConnected) return;
    focusedControl.current = null;
    // Respect a destination chosen by the notice's owner (for example a field
    // editor); otherwise return to the strip toggle or where focus entered it.
    if ((document.activeElement === document.body || document.activeElement === removed) && target?.isConnected) target.focus();
  });
  useEffect(() => {
    const el = barRef.current;
    const clear = () => document.documentElement.style.removeProperty('--notice-h');
    if (!el) { clear(); return; }
    const publish = () => {
      const h = el.offsetHeight;
      // happy-dom (and any pre-layout frame) reports 0 — leave the property
      // unset there so the stylesheet's own 0px default governs, rather than
      // writing a "0px" that looks measured.
      if (h > 0) document.documentElement.style.setProperty('--notice-h', `${h}px`);
      else clear();
    };
    publish();
    if (typeof ResizeObserver === 'undefined') return clear;
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => { ro.disconnect(); clear(); };
  }, [key, expanded, more, notices.length]);

  // Show the most serious one when collapsed — an error must never hide behind
  // "Loaded Rocket.ork" — and among equals the NEWEST (audit 2026-09-22): the
  // first of equals was whichever standing notice the App lists first, so the
  // stale-session note hid every "Saved" and "Share link copied" behind it.
  // A notice missing from `age` is this render's newcomer (in the render
  // React throws away for the setAge above); Array.sort is stable, so a tie
  // keeps the App's order. No notices → no lead → no bar.
  const newest = (n: Notice) => age.batch.get(noticeKey(n)) ?? age.next;
  // Visual tier breaks a severity tie: an amber group leads a quiet receipt.
  const lead = [...notices].sort((a, b) =>
    RANK[b.severity] - RANK[a.severity] || tierRank(tierOf(b)) - tierRank(tierOf(a)) || newest(b) - newest(a))[0];
  const leadSummary = lead ? groupSummary(lead) : null;
  const showCount = !expanded && notices.length > 1;

  // ONE shape with and without a bar: [bar-or-nothing, polite, alert]. The
  // empty case used to return the announcers' fragment on its own and the busy
  // case `<>{bar}{announcers}</>`, so React matched the polite region's <div>
  // to the bar's by position and rebuilt both regions whenever the bar came or
  // went — creating them in the same commit as their first words, and
  // re-inserting a dismissed error's text as a fresh role="alert" (review of
  // the audit 2026-09-22 branch, measured). An empty slot keeps its position.
  return (
    <>
      {lead && (
        /* A named region, not a live one: the announcers below speak for it,
           and a live bar re-read itself whenever expanding rewrote it. */
        <div
          ref={barRef}
          onFocusCapture={e => {
            if (!e.currentTarget.contains(e.target)) return;
            focusedControl.current = e.target;
            if (e.relatedTarget instanceof HTMLElement && e.relatedTarget !== document.body
              && !e.currentTarget.contains(e.relatedTarget)) outsideFocus.current = e.relatedTarget;
          }}
          onBlurCapture={e => {
            // A window blur can leave the same control focused in the document.
            if (e.relatedTarget || document.activeElement !== e.target) focusedControl.current = null;
            // A click on the page itself leaves nothing to go back to.
            if (!e.relatedTarget && document.activeElement !== e.target) outsideFocus.current = null;
          }}
          className={`notice-bar notice-${worst}${expanded ? ' expanded' : ''}`}
          role="region"
          aria-label="Notices"
        >
          {expanded ? (
            <ul className="notice-list">
              {shown.map((n) => (
                <li key={n.id} className={`notice-item notice-${n.severity} ${n.group ? 'notice-group' : noteClass(tierOf(n))}`}>
                  {!iconInOnlyLine(n) && <span className={`notice-glyph notice-look-${lookOf(n)}`} aria-hidden="true">{GLYPH[lookOf(n)]}</span>}
                  {n.group ? (
                    // Each line its own tier, so a routine translation does not
                    // inherit an amber slab from the one line that earned it.
                    <span className="notice-text">
                      <span className="sr-only">{`${LABEL[n.severity]}: `}</span>
                      {n.group.heading && <span className="notice-group-heading">{n.group.heading}</span>}
                      {n.group.lines.length > 0 && (
                        <ul className="notice-lines" aria-label={changesText(n.group.lines.length)}>
                          {groupLines(n).map((line, i) => (
                            <li key={i} className={`notice-line ${noteClass(line.tier)}`}>
                              <NoteLabel tier={line.tier} />{line.text}<WarningCode code={importNoteCode(line.kind)} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </span>
                  ) : (
                    <span className="notice-text">
                      <span className="sr-only">{`${LABEL[n.severity]}: `}</span>
                      <NoteLabel tier={tierOf(n)} />{n.text}
                    </span>
                  )}
                  {n.onDismiss && (
                    <button
                      className="notice-dismiss"
                      onClick={n.onDismiss}
                      aria-label={`Dismiss: ${firstLine(n.text)}`}
                    >×</button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className={`notice-item notice-${lead.severity} ${noteClass(tierOf(lead))}`}>
              <span className={`notice-glyph notice-look-${lookOf(lead)}`} aria-hidden="true">{GLYPH[lookOf(lead)]}</span>
              <span className="notice-text notice-oneline">
                <span className="sr-only">{`${LABEL[lead.severity]}: `}</span>
                <NoteLabel tier={tierOf(lead)} />{leadSummary ?? firstLine(lead.text)}
              </span>
            </div>
          )}
          <button
            ref={toggleRef}
            className={showCount ? 'notice-toggle notice-count' : 'notice-toggle'}
            onClick={() => setAge(previous => ({ ...previous, view: previous.view === 'closed' ? 'all' : 'closed' }))}
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse notices' : showCount ? undefined : 'Show 1 notice in full'}
          >{expanded ? '⌄' : showCount ? `${noticeCount(notices.length)} — Show` : '⌃'}</button>
          {more > 0 && (
            <button
              type="button"
              className="notice-more notice-count"
              onClick={() => setAge(previous => ({ ...previous, view: 'all' }))}
            >{`${more} more notice${more === 1 ? '' : 's'} — Show`}</button>
          )}
        </div>
      )}
      <div className="notice-announce sr-only" role="status" aria-live="polite">
        {said.polite && <span key={said.seq}>{said.polite}</span>}
      </div>
      <div className="notice-announce sr-only" role="alert" aria-live="assertive">
        {said.assertive.map((n, i) => <span key={`${said.seq}:${noticeKey(n)}`}>{i > 0 && ' '}{spoken(n)}</span>)}
      </div>
    </>
  );
}

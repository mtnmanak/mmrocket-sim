import { noticeQuantity } from '../prefs/units.js';
import type { AtmosphereModel } from '../services/atmosphere.js';
import { effectiveAero } from '../prefs/aeroChoice.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { coordinateLabel, weatherPlaceLabel } from '../services/coordinates.js';
import { deviceMirrorsDesign, likelyFlippedLongitude } from '../services/longitudeCheck.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { flownLongitudeDeg, type LaunchConditions } from './LaunchPanel.js';
import { createSequencer } from '../services/latestWins.js';
import {
  compassPoint, coordinatesLabel, DateRefusal, fetchWeather, formatValidTime, hoursOnLocalDate, isCancel,
  isTownCentre, placeFromDevice, placeFromGeo, searchPlace, usableTimeZone, weatherErrorText, ymdInZone,
  type GeoPlace, type LocalHour, type WeatherAnswer, type WeatherPlace,
} from '../services/openMeteo.js';
import {
  applicable, buildProposal, defaultAltitudeChoice, densityAfter, patchOf, snapshotOf,
  type AltitudeChoice, type ProposalRow, type RowRefusal,
} from '../services/weatherProposal.js';
import { weatherPlaceUsesGeoNames, type WeatherPatch, type WeatherSnapshot } from '../services/weatherSnapshot.js';
import { densityAltitudeM, padAir } from '../services/atmosphere.js';
import { sigmaFromGust } from '../services/gustSigma.js';
import { useDialog } from './useDialog.js';
import { handoffFocus, handoffFocusAfterCommit } from './useFocusHandoff.js';
import { WeatherCredit } from './WeatherCredit.js';
import { WeatherSkyInfo } from './WeatherSkyInfo.js';
import { WindProfileTable } from './WindProfile.js';
import { windProfileSummary } from '../services/windProfile.js';
import {
  capitalise, farNoticeText, FIELD_LABEL, fieldNoticeText, fieldText, gustNote, showsYear, sourceHeading, sourceWord,
} from './weatherText.js';

/**
 * ☁ GET WEATHER (weather build, step 3): fetch one hour's weather (a
 * forecast, or the ERA5 reanalysis for an older date) for one place, REVIEW
 * it beside the launch conditions, then apply what you tick.
 *
 * NOTHING IS WRITTEN UNTIL APPLY. Cancel, Escape, closing and every failure
 * write nothing; Apply hands App ONE patch of the ticked fields plus the
 * provenance record, and App merges it with a functional update.
 *
 * Built on `useDialog` (the focus trap and Escape `Modal` uses), in the wider
 * scrolling card the Scale and Preferences dialogs use — a review table does
 * not fit Modal's 440 px confirmation card. A click on the backdrop does NOT
 * close it: that would throw away a fetched forecast for a stray tap.
 */

/** Per-viewer conveniences: the country last picked, the last search, the hour last applied. */
const PREFS_KEY = 'online-openrocket.weather.v1';
// Keep lasts for this page session, without storing coordinates (register, Tier 0 row 44).
const keptLongitudeSites = new Set<string>();
interface DialogMemory { country?: string; lastQuery?: string; lastHour?: number }

function readMemory(): DialogMemory {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const m = raw ? (JSON.parse(raw) as unknown) : null;
    if (!m || typeof m !== 'object') return {};
    const o = m as Record<string, unknown>;
    return {
      // A code the picker lists, or '' (Any country): it is sent with every search.
      ...(typeof o['country'] === 'string' && (o['country'] === '' || COUNTRY_CODES.includes(o['country']))
        ? { country: o['country'] } : {}),
      ...(typeof o['lastQuery'] === 'string' ? { lastQuery: o['lastQuery'] } : {}),
      ...(typeof o['lastHour'] === 'number' && Number.isInteger(o['lastHour']) ? { lastHour: o['lastHour'] } : {}),
    };
  } catch {
    return {};
  }
}

function writeMemory(m: DialogMemory): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(m));
  } catch {
    /* private window or full storage: a convenience, nothing more */
  }
}

/** Every ISO 3166-1 country code, named by the browser in its own language. */
const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO '
  + 'FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE '
  + 'JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO '
  + 'MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW '
  + 'PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM '
  + 'TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

function countryOptions(): { code: string; name: string }[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    names = null;
  }
  return COUNTRY_CODES
    .map((code) => ({ code, name: names?.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The region of the browser's language ("en-US" → "US"), as a first guess at the country. */
function browserCountry(): string {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    return region && COUNTRY_CODES.includes(region) ? region : '';
  } catch {
    return '';
  }
}

export const WEATHER_DIALOG_COPY = {
  title: 'Weather for launch conditions',
  /**
   * Two kinds of sentence, held to different sources (review of 2026-09-23).
   * What the APP sends is the app's to say, and the requests openMeteo.ts
   * builds are the evidence: a searched name (geocodeUrl), the chosen place's
   * coordinates, the dates and the elevations (forecastUrl, elevationUrl).
   * What OPEN-METEO does with a request is only ever what its own published
   * terms say — https://open-meteo.com/en/terms, "Free Non-Commercial API
   * Service", read 2026-09-23 — and this paraphrases nothing else. The first
   * build said the logs "include your IP address" and that Open-Meteo "shares
   * them with no one"; the terms say IP addresses MAY be collected, the logs
   * MAY contain coordinates, and the logs go to no third party.
   * scripts/check-upstream.mjs §6 re-reads those sentences before a release,
   * so a change to them is caught rather than repeated. The guide's "What
   * leaves your browser" says the same, at more length.
   */
  intro: 'Fetches one hour’s weather for one place from Open-Meteo, a free weather service. The app sends '
    + 'Open-Meteo a place name you search for, the chosen place’s coordinates, the date and your site '
    + 'altitude — nothing about your rocket. Open-Meteo’s terms say it may collect IP addresses for '
    + 'technical reasons, such as server maintenance or preventing misuse, and that its server logs, which '
    + 'may contain coordinates, are shared with no third party and deleted after 90 days.',
  placeholder: 'Town, State · US ZIP · or coordinates',
  locate: '📍 Use my location',
  locateNote: 'Your browser asks first. The position is rounded to about 1 km before it is sent or '
    + 'saved — latitude and longitude travel with any .ork or share link made from this design.',
  refused: 'Location permission was refused — type a town or paste coordinates.',
  unavailable: 'This browser cannot share a location here — type a town or paste coordinates.',
  failed: 'Could not get a location — type a town or paste coordinates.',
  townCentre: 'Town centre — for a field out of town, paste the field’s coordinates instead.',
  archive: 'ERA5 reanalysis — the weather as it was, not a forecast',
  /**
   * After "Wind from 294° (WNW) — ". The app's wind is not directionless: it
   * always blows from the east, and Rod aim is measured from it — the frame
   * the guide and the landing bearing's "downwind" use. The first build said
   * "the app's wind has no direction", which the guide contradicted a few
   * paragraphs away (review of 2026-09-23).
   */
  windNotApplied: 'not applied: the app’s surface wind always blows from the east, and Rod aim is measured from it — '
    + 'set Rod aim for how your rail leans against this wind.',
  noHours: 'Open-Meteo sent no hours for that date here.',
} as const;

/** How the review says a row cannot be applied. */
function refusalText(key: ProposalRow['key'], r: RowRefusal, fmt: (k: ProposalRow['key'], v: number) => string,
    alt: (m: number) => string): string {
  if (r.why === 'missing') return 'Open-Meteo has no value for this hour.';
  if (r.why === 'sea-level') return `Reads as sea-level pressure for a pad at ${alt(r.altitudeM)} — not offered.`;
  const [lo, hi] = r.range;
  const accepts = hi === Infinity ? `nothing below ${fmt(key, lo)}` : `${fmt(key, lo)} to ${fmt(key, hi)}`;
  return `Outside what the ${FIELD_LABEL[key]} field accepts (${accepts}).`;
}

export function WeatherDialog({
  launch, flownAtmosphere, initialPlace, initialHour, onApply, onClose, fetchImpl, now = Date.now, geolocation,
}: {
  launch: LaunchConditions;
  flownAtmosphere?: AtmosphereModel;
  /**
   * Where the last applied weather was for — both ways in start there. With
   * its zone (the applied answer's), so "today" is the site's today.
   */
  initialPlace?: WeatherPlace | null;
  /**
   * The strip's FETCH AGAIN: the hour the applied weather was for, in the
   * site's zone. The dialog opens on its date — not today — and a fetch picks
   * that hour, so fetching again for a moved Site altitude asks for the same
   * hour's air, and an ERA5 re-fly asks the archive again (review of
   * 2026-09-23: it opened on today, and Fetch then brought today's weather
   * for Saturday's launch, with only the review heading showing the swap).
   * Absent for ☁ Get weather, which opens on today.
   */
  initialHour?: { validUnix: number; timezone: string } | null;
  /** ONE write: the ticked fields, and where they came from. */
  onApply: (patch: WeatherPatch, snapshot: WeatherSnapshot) => void;
  onClose: () => void;
  /** Tests only: every request goes through it. */
  fetchImpl?: typeof fetch;
  /** Tests only: the clock "today" is read from. */
  now?: () => number;
  /** Tests only: null = no geolocation API; undefined = the browser's own. */
  geolocation?: Pick<Geolocation, 'getCurrentPosition'> | null;
}) {
  const { prefs, aeroOverride } = usePrefs();
  const atmosphereModel = useMemo(() => flownAtmosphere ?? effectiveAero(prefs, aeroOverride),
    [flownAtmosphere, prefs, aeroOverride]);
  const units = prefs.units;
  const dialogRef = useDialog<HTMLDivElement>(onClose);
  const memory = useMemo(readMemory, []);
  const countries = useMemo(countryOptions, []);

  const [query, setQuery] = useState(memory.lastQuery ?? '');
  const placeInput = useRef<HTMLInputElement>(null);
  const searchCancel = useRef<HTMLButtonElement>(null);
  const [country, setCountry] = useState(memory.country ?? browserCountry());
  const [places, setPlaces] = useState<GeoPlace[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [placeAnnouncement, setPlaceAnnouncement] = useState('');
  const [locateNote, setLocateNote] = useState<string | null>(null);
  const [locatedHere, setLocatedHere] = useState(false);
  const [place, setPlace] = useState<WeatherPlace | null>(initialPlace ? { ...initialPlace } : null);
  const [keptSites, setKeptSites] = useState(() => new Set(keptLongitudeSites));
  const placeMatches = useRef<HTMLUListElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const [designSite, setDesignSite] = useState(false);
  const [date, setDate] = useState(() => {
    const zone = usableTimeZone(initialHour?.timezone) ?? usableTimeZone(initialPlace?.timezone);
    return zone ? ymdInZone(initialHour ? initialHour.validUnix * 1000 : now(), zone) : '';
  });
  // Fetch again's date is the applied weather's, chosen as surely as a typed
  // one: picking another place keeps it rather than jumping to today.
  // A REF, not state: a location fix or a search's one answer chooses its
  // place through the render that STARTED the request, and a state value read
  // there was that render's — so a date typed while the request was out was
  // put back on today when the place landed (review of the audit fixes,
  // 2026-10-01). Nothing renders it; choosePlace reads it when the place lands.
  const dateTouched = useRef(!!initialHour && date !== '');
  const pendingDateInstant = initialHour && !dateTouched.current ? initialHour.validUnix * 1000 : undefined;
  const [dateNote, setDateNote] = useState<string | null>(null);
  const [fetchedAnswer, setAnswer] = useState<WeatherAnswer | null>(null);
  const siteAltitudeM = padAir(launch, atmosphereModel).altitudeM;
  const altitudeChanged = fetchedAnswer !== null && fetchedAnswer.elevationsM[0] !== siteAltitudeM;
  const answer = altitudeChanged ? null : fetchedAnswer;
  const [hourUnix, setHourUnix] = useState<number | null>(null);
  const [choice, setChoice] = useState<AltitudeChoice>('site');
  const [ticked, setTicked] = useState<Set<ProposalRow['key']>>(new Set());
  const [aloftTicked, setAloftTicked] = useState(true);
  const [busy, setBusy] = useState<'search' | 'fetch' | 'locate' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Every request is cancellable, and only the LATEST may touch state: a slow
  // answer to an earlier press must not paint over a newer one.
  const seq = useRef(createSequencer());
  const abort = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    seq.current.begin(); // Device location can still reply after abort.
    abort.current?.abort();
  }, []);

  const begin = (what: 'fetch' | 'locate' | null) => {
    abort.current?.abort();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    abort.current = ctrl;
    setBusy(what);
    setError(null);
    return { id: seq.current.begin(), signal: ctrl?.signal };
  };
  const focusEmptyPlace = () => {
    if (searchCancel.current && placeInput.current?.value.trim() === '') {
      handoffFocus(searchCancel.current, placeInput.current);
    }
  };
  const cancel = () => {
    focusEmptyPlace();
    abort.current?.abort();
    seq.current.begin(); // whatever was running is no longer current
    setBusy(null);
  };

  const choosePlace = (p: WeatherPlace, fromDesign = false, nextDate?: string) => {
    // A new place ends whatever is still out for the old one, as a new date
    // does (audit 2026-09-30). The result list stays live while a fetch or a
    // location request runs, and a pick there cancelled nothing: the old
    // place's forecast then passed the sequencer, nothing newer having begun,
    // and showed, ready to Apply, its air under the new place's name and
    // coordinates; a late device fix replaced the place just picked. When a
    // search's own answer calls this, that request has already answered, and
    // cancel() only clears `busy` as its `finally` would.
    if (busy !== null) cancel();
    setDesignSite(fromDesign);
    setLocatedHere(false);
    setPlace(p);
    setPlaces(null);
    setAnswer(null);
    setNote(null);
    setPlaceAnnouncement('');
    setDateNote(null);
    // "Today" follows the site unless a chosen or reviewed date is preserved.
    // A chosen one is left alone rather than written back: `date` here may be
    // the starting render's, older than the box.
    if (nextDate !== undefined) setDate(nextDate);
    else if (!dateTouched.current) {
      const zone = usableTimeZone(p.timezone);
      setDate(zone && !initialHour ? ymdInZone(now(), zone) : '');
    }
  };

  const runSearch = async () => {
    const { id, signal } = begin(null);
    setNote(null);
    setPlaceAnnouncement('');
    setPlaces(null);
    try {
      const out = await searchPlace(query, country || undefined, { signal, fetchImpl, onRequest: () => setBusy('search') });
      if (!seq.current.isCurrent(id)) return;
      if (out.kind === 'none') setNote(out.message);
      else if (out.kind === 'places' && out.places.length !== 1) setPlaces(out.places);
      else {
        const selected = out.kind === 'place' ? out.place : placeFromGeo(out.places[0]!);
        choosePlace(selected);
        setPlaceAnnouncement(`Selected ${selected.label}.`);
      }
    } catch (err) {
      if (seq.current.isCurrent(id) && !isCancel(err)) setError(weatherErrorText(err));
    } finally {
      if (seq.current.isCurrent(id)) {
        focusEmptyPlace();
        setBusy(null);
      }
    }
  };

  const runLocate = () => {
    const geo = geolocation === undefined
      ? (typeof navigator !== 'undefined' && typeof window !== 'undefined' && window.isSecureContext !== false
        ? navigator.geolocation ?? null : null)
      : geolocation;
    if (!geo) {
      setLocateNote(WEATHER_DIALOG_COPY.unavailable);
      return;
    }
    const { id } = begin('locate');
    setLocateNote(null);
    geo.getCurrentPosition((pos) => {
      if (!seq.current.isCurrent(id)) return;
      setBusy(null);
      // Rounded to 2 dp HERE, before it is sent anywhere or kept.
      const p = placeFromDevice(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      const active = document.activeElement;
      handoffFocusAfterCommit(placeMatches.current?.contains(active) ? active : null, () => {
        choosePlace(p);
        setLocatedHere(true);
        setLocateNote(`Located to within ${farNoticeText(units.distance, Math.max(p.accuracyM ?? 0, 1000))}.`);
      }, () => dateField.current);
    }, (err) => {
      if (!seq.current.isCurrent(id)) return;
      setBusy(null);
      setLocateNote(err.code === 1 ? WEATHER_DIALOG_COPY.refused : WEATHER_DIALOG_COPY.failed);
    }, { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 });
  };

  const hours: LocalHour[] = useMemo(
    () => (answer ? hoursOnLocalDate(answer.variants[0]?.samples ?? [], answer.timezone, answer.date) : []),
    [answer],
  );

  const runFetch = async (target = place) => {
    if (!target) return;
    const { id, signal } = begin('fetch');
    setDateNote(null);
    setAnswer(null);
    try {
      const a = await fetchWeather({
        place: target, siteM: siteAltitudeM, date: date || (dateTouched.current ? '' : undefined),
        dateInstantMs: pendingDateInstant,
      }, { signal, fetchImpl, now, units });
      if (!seq.current.isCurrent(id)) return;
      if (pendingDateInstant !== undefined) dateTouched.current = true;
      setDate(a.date);
      const hs = hoursOnLocalDate(a.variants[0]?.samples ?? [], a.timezone, a.date);
      const nowUnix = now() / 1000;
      // Fetch again's own hour first — by the instant, not the clock hour, so
      // a DST day's two 1 AMs cannot be confused; on another date it matches
      // nothing and the usual choice follows.
      const pick = (initialHour ? hs.find((h) => h.unix === initialHour.validUnix) : undefined)
        ?? hs.find((h) => h.hour === memory.lastHour)
        ?? (a.date === ymdInZone(now(), a.timezone) ? hs.find((h) => h.unix + 3600 > nowUnix) : undefined)
        ?? hs.find((h) => h.hour === 12)
        ?? hs[0];
      setAnswer(a);
      setAloftTicked(true);
      setHourUnix(pick?.unix ?? null);
      setChoice(defaultAltitudeChoice(launch, a));
      setTicked(new Set(['temperatureC', 'pressureHPa', 'windAverage', 'latitudeDeg', 'longitudeDeg']));
    } catch (err) {
      if (!seq.current.isCurrent(id)) return;
      if (err instanceof DateRefusal) setDateNote(err.message);
      else if (!isCancel(err)) setError(weatherErrorText(err));
    } finally {
      if (seq.current.isCurrent(id)) setBusy(null);
    }
  };

  const proposal = useMemo(() => (answer && place && hourUnix !== null
    ? buildProposal({ launch, answer, place, unix: hourUnix, choice, atmosphereModel })
    : null), [launch, answer, place, hourUnix, choice, atmosphereModel]);
  const patch: WeatherPatch = proposal ? patchOf(proposal, ticked, {
    aloft: { ticked: aloftTicked, place, currentLevels: launch.windLevels },
  }) : {};
  const applyingWind = patch.windAverage !== undefined;
  const canApply = proposal !== null && Object.keys(patch).length > 0;
  // ONE highlighted button, on the next step: Search until a place is chosen,
  // then Fetch until there is weather to review, then Apply. Apply lit from
  // the start read as the next step before anything had been searched
  // (Eric, issues-2026-10-13a.md: "potter, ny" typed, Apply looked like the
  // way on). A list of places to pick from keeps Search lit — no place is
  // chosen yet — and the list itself is the step.
  const nextStep: 'search' | 'fetch' | 'apply' = !place ? 'search' : !answer ? 'fetch' : 'apply';
  const tier = (step: typeof nextStep) => (nextStep === step ? 'file-btn file-btn-primary' : 'file-btn');
  // The step-4 preview: what the panel's σ chip will offer from this hour.
  const gust = sigmaFromGust(proposal?.sample.windSpeedMs, proposal?.sample.windGustMs);

  const apply = () => {
    if (!proposal || !answer || !place || !canApply) return;
    const hour = hours.find((h) => h.unix === proposal.sample.unix)?.hour;
    writeMemory({ country, lastQuery: query, ...(hour !== undefined ? { lastHour: hour } : {}) });
    onApply(patch, snapshotOf({
      launch, answer, place, proposal, patch,
      retrievedAt: new Date(answer.retrievedAt),
    }));
    onClose();
  };

  const alt = (m: number, parenthesized = false) => noticeQuantity('altitude', m, units, { parenthesized, grouped: true });
  const fmt = (k: ProposalRow['key'], v: number) => fieldText(k, v, units, prefs.fieldPrecision);
  const designLongitude = flownLongitudeDeg(launch);
  const siteKey = place ? `${place.latitudeDeg},${place.longitudeDeg}` : '';
  const checkLongitude = answer && place && !keptSites.has(siteKey) && likelyFlippedLongitude({
    designSite: designSite && place.latitudeDeg === launch.latitudeDeg && place.longitudeDeg === launch.longitudeDeg,
    longitudeDeg: place.longitudeDeg, siteM: launch.launchAltitudeM, demM: answer.demM,
    utcOffsetHours: -new Date(now()).getTimezoneOffset() / 60,
  });
  const source = sourceWord(answer?.endpoint ?? 'forecast');
  const applicableKeys = new Set(proposal ? applicable(proposal).map((r) => r.key) : []);

  return (
    <div className="prefs-overlay" role="presentation">
      <div className="prefs-dialog weather-dialog panel" role="dialog" aria-modal="true"
        aria-label={WEATHER_DIALOG_COPY.title} ref={dialogRef} tabIndex={-1}>
        <div className="weather-dialog-head">
          <h2>{WEATHER_DIALOG_COPY.title}</h2>
          <button className="file-btn" onClick={onClose} aria-label="Close the weather dialog">✕ Close</button>
        </div>
        <p className="comp-stats weather-intro">{WEATHER_DIALOG_COPY.intro}</p>

        <form className="weather-place" role="search" onSubmit={(e) => { e.preventDefault(); void runSearch(); }}>
          <input ref={placeInput} type="text" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={WEATHER_DIALOG_COPY.placeholder} aria-label="Place" autoComplete="off" />
          <label className="weather-country">
            Country{' '}
            <select value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">Any country</option>
              {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </label>
          {busy === 'search'
            ? <button ref={searchCancel} type="button" className="file-btn" onClick={cancel}>Cancel</button>
            : <button type="submit" className={tier('search')} disabled={busy !== null || query.trim() === ''}>Search</button>}
        </form>
        <div className="weather-place-alt">
          {/* A Cancel while the browser is asked, as for a search or a fetch: its
              `timeout` only starts once permission is given, so a permission
              prompt left unanswered would otherwise hold every button here
              disabled until the dialog was closed. */}
          {busy === 'locate'
            ? <button type="button" className="file-btn" onClick={cancel}>Cancel</button>
            : (
              <button type="button" className="file-btn" onClick={runLocate} disabled={busy !== null}>
                {WEATHER_DIALOG_COPY.locate}
              </button>
            )}
          {designLongitude !== null && (
            <button type="button" className="file-btn" disabled={busy !== null} onClick={() => choosePlace({
              label: coordinatesLabel(launch.latitudeDeg, designLongitude),
              latitudeDeg: launch.latitudeDeg, longitudeDeg: designLongitude, method: 'coordinates',
            }, true)}>
              This design’s site ({coordinatesLabel(launch.latitudeDeg, designLongitude)})
            </button>
          )}
        </div>
        <p className="weather-small">{WEATHER_DIALOG_COPY.locateNote.replace('1 km', farNoticeText(units.distance, 1000))}</p>
        <p className={locateNote ? 'weather-small' : 'sr-only'} role="status">{locateNote}</p>
        <div role="status">{locatedHere && place?.method === 'device' && deviceMirrorsDesign(launch, place) && (
          <div className="weather-note">
            You are at {place.latitudeDeg.toFixed(2)}, {place.longitudeDeg.toFixed(2)}; this design’s Longitude is{' '}
            {launch.longitudeDeg! > 0 ? '+' : ''}{launch.longitudeDeg} — the same number, {launch.longitudeDeg! < 0 ? 'west' : 'east'}.
            <div className="weather-actions">
              <button type="button" className="file-btn" disabled={busy !== null} onClick={e => {
                handoffFocusAfterCommit(e.currentTarget, () => choosePlace({
                  label: coordinatesLabel(launch.latitudeDeg, -launch.longitudeDeg!),
                  latitudeDeg: launch.latitudeDeg, longitudeDeg: -launch.longitudeDeg!, method: 'coordinates',
                }), () => dateField.current);
              }}>Use this design’s site, {launch.longitudeDeg! < 0 ? 'east' : 'west'}</button>
            </div>
          </div>
        )}</div>
        <p className={note ? 'weather-note' : 'sr-only'} role="status">
          {places ? `${places.length} places found. Choose a place.` : note ?? placeAnnouncement}
        </p>

        {places && (
          <ul ref={placeMatches} className="weather-places" aria-label="Places found">
            {places.map((g, i) => (
              <li key={`${g.latitudeDeg},${g.longitudeDeg},${i}`}>
                <button type="button" className="file-btn file-btn-ghost" onClick={e => {
                  handoffFocusAfterCommit(e.currentTarget, () => choosePlace(placeFromGeo(g)), () => dateField.current);
                }}>
                  {[g.name, g.admin1, g.countryCode].filter(Boolean).join(', ')}
                  {g.elevationM !== null ? ` — ${alt(g.elevationM)}` : ''}
                </button>
                {isTownCentre(g) && <span className="weather-small"> {WEATHER_DIALOG_COPY.townCentre}</span>}
              </li>
            ))}
          </ul>
        )}

        <div className={place ? 'weather-when' : 'sr-only'}>
          {place && (<>
            <p className="weather-chosen">
              <strong>{weatherPlaceLabel(place)}</strong>
              {/* Typed and located places are labelled BY their coordinates already. */}
              {place.method === 'search' && <> ({coordinatesLabel(place.latitudeDeg, place.longitudeDeg)})</>}
              {place.townCentre && <span className="weather-small"> {WEATHER_DIALOG_COPY.townCentre}</span>}
            </p>
            <label>
              Date{' '}
              <input ref={dateField} type="date" value={date} onChange={(e) => {
                // Another day's answer must not stay applicable under this one —
                // neither the answer on screen nor one still on its way: a fetch
                // for the old date that lands after this would otherwise pass
                // the sequencer (nothing newer had begun) and show, and Apply,
                // a day the Date box no longer says. So a running fetch is
                // cancelled, and Fetch asks again for the new date.
                if (busy === 'fetch') cancel();
                setDate(e.target.value);
                dateTouched.current = true;
                setDateNote(null);
                setAnswer(null);
              }} />
            </label>
            {date === '' && !dateTouched.current && <span className="weather-small">
              {pendingDateInstant === undefined ? ' Fetch uses today at the selected site.' : ' Fetch uses the date of the previously applied hour.'}
            </span>}
            {answer?.timezone === 'UTC' && <span className="weather-small"> Date and hours shown in UTC.</span>}
            {busy === 'fetch'
              ? <button type="button" className="file-btn" onClick={cancel}>Cancel</button>
              : <button type="button" className={tier('fetch')} onClick={() => void runFetch()} disabled={busy !== null}>Fetch</button>}
            {answer && hours.length > 0 && (
              <label>
                Hour{' '}
                <select value={hourUnix ?? ''} onChange={(e) => setHourUnix(Number(e.target.value))}>
                  {hours.map((h) => <option key={h.unix} value={h.unix}>{h.label}</option>)}
                </select>
              </label>
            )}
          </>)}
          <p className={dateNote ? 'weather-note' : 'sr-only'} role="status">{dateNote}</p>
        </div>

          <p className={busy !== null ? 'weather-small' : 'sr-only'} role="status">
            {busy === null ? '' : busy === 'locate' ? 'Waiting for your browser’s location…' : 'Asking Open-Meteo…'}
          </p>
        {/* Always mounted (audit 2026-09-22): an alert inserted with its text already in place is announced unreliably. */}
        <div className="weather-alert" role="alert">
          {altitudeChanged
            ? <p className="weather-error">Site altitude changed. Fetch again for temperature and pressure at the new altitude.</p>
            : error && <p className="weather-error">{error}</p>}
        </div>

        {answer && hours.length === 0 && <p className="weather-note">{WEATHER_DIALOG_COPY.noHours}</p>}

        <div className={proposal && answer && place ? 'weather-review' : 'sr-only'}>
          {proposal && answer && place && (<>
            {/* Every label that names the source reads `source`: an ERA5 answer is
                the weather as it was, and saying "forecast" over it is wrong. */}
            <h3>
              {sourceHeading(answer.endpoint)} {weatherPlaceLabel(place)}
              {' · '}{formatValidTime(proposal.sample.unix, answer.timezone, showsYear(answer.endpoint))}
            </h3>
            {answer.endpoint === 'archive' && <p className="weather-small">{WEATHER_DIALOG_COPY.archive}</p>}
            <table>
              <thead>
                <tr>
                  <th scope="col"><span className="sr-only">Apply</span></th>
                  <th scope="col"><span className="sr-only">Field</span></th>
                  <th scope="col">Now</th>
                  <th scope="col">{capitalise(source)}</th>
                </tr>
              </thead>
              <tbody>
                {proposal.rows.map((r) => {
                  const on = applicableKeys.has(r.key);
                  return (
                    <tr key={r.key} data-row={r.key} className={r.refusal ? 'weather-row-refused' : undefined}>
                      <td>
                        <input type="checkbox" aria-label={`Apply ${FIELD_LABEL[r.key]}`} disabled={!on}
                          checked={on && ticked.has(r.key)}
                          onChange={(e) => setTicked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(r.key); else next.delete(r.key);
                            return next;
                          })} />
                      </td>
                      <th scope="row">{FIELD_LABEL[r.key]}</th>
                      <td>
                        {r.now === null
                          ? <>blank (80.6° W flown)</>
                          : fmt(r.key, r.now)}
                        {r.nowFromSite && <span className="weather-small"> (standard for {alt(proposal.altitude.siteM, true)})</span>}
                      </td>
                      <td>
                        {r.value !== null ? r.refusal?.why === 'range'
                          ? (() => {
                            const below = r.value < r.refusal.range[0];
                            const text = fieldNoticeText(r.key, r.value, units, prefs.fieldPrecision, false,
                              below ? r.refusal.range[0] : r.refusal.range[1]);
                            return text.startsWith('just ') ? `just ${below ? 'below the minimum' : 'above the maximum'}` : text;
                          })()
                          : fmt(r.key, r.value) : '—'}
                        {r.key === 'windAverage' && r.value !== null
                          && <span className="weather-small"> ({source} at {noticeQuantity('altitude', 10, units, { parenthesized: true })})</span>}
                        {r.key === 'latitudeDeg' && place.townCentre
                          && <span className="weather-small"> ({place.label} — town centre)</span>}
                        {r.refusal && (
                          <span className="weather-refusal"> {refusalText(r.key, r.refusal, (k, v) => fieldNoticeText(k, v, units, prefs.fieldPrecision, true), alt)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <WeatherSkyInfo sample={proposal.sample} distanceUnit={units.distance} altitudeUnit={units.altitude} />
          </>)}
        <div role="status" className={proposal && answer && place && checkLongitude ? undefined : 'sr-only'}>
            {proposal && !checkLongitude && 'Weather is ready to review.'}
            {proposal && answer && place && checkLongitude && (
              <div className="weather-note">
                <strong>Check the longitude’s sign.</strong> Open-Meteo puts{' '}
                {coordinatesLabel(place.latitudeDeg, place.longitudeDeg)} in {answer.timezone}, with the ground at{' '}
                {alt(answer.demM!)}; your Site altitude is {alt(launch.launchAltitudeM)}.
                {' '}Your browser’s UTC offset is closer to the opposite longitude. This may be a sign mistake.
                {' '}East is positive; west is negative.
                <div className="weather-place-alt">
                  <button type="button" className="file-btn" disabled={busy !== null} onClick={e => {
                    const flipped: WeatherPlace = {
                      label: coordinatesLabel(place.latitudeDeg, -place.longitudeDeg),
                      latitudeDeg: place.latitudeDeg, longitudeDeg: -place.longitudeDeg, method: 'coordinates',
                    };
                    // Correct the longitude for the reviewed day, even across midnight.
                    handoffFocusAfterCommit(e.currentTarget, () => choosePlace(flipped, false, date), () => dateField.current);
                    void runFetch(flipped);
                  }}>Fetch for {coordinateLabel(-place.longitudeDeg, 'longitude')} instead</button>
                  <button type="button" className="file-btn" disabled={busy !== null} onClick={e => {
                    handoffFocusAfterCommit(e.currentTarget, () => {
                      keptLongitudeSites.add(siteKey);
                      setKeptSites(new Set(keptLongitudeSites));
                    }, () => dateField.current);
                  }}>Keep {coordinateLabel(place.longitudeDeg, 'longitude')}</button>
                </div>
              </div>
            )}
        </div>
          {proposal && answer && place && (<>

            <div className="wind-profile">
              {proposal.windLevels.length ? <>
                <label><input type="checkbox" aria-label="Apply Winds aloft"
                  checked={aloftTicked && applyingWind} disabled={!applyingWind}
                  onChange={(e) => setAloftTicked(e.target.checked)} /> Winds aloft</label>
                <p>{windProfileSummary(proposal.windLevels, units.altitude)}, strongest{' '}
                  {noticeQuantity('windspeed', Math.max(...proposal.windLevels.map((l) => l.speed)), units)} at{' '}
                  {alt(proposal.windLevels.reduce((a, b) => b.speed > a.speed ? b : a).altitude)}.</p>
                <details><summary>View wind levels</summary>
                  <WindProfileTable levels={proposal.windLevels} surfaceFromDeg={proposal.sample.windFromDeg!} />
                </details>
                <p className="weather-small">Apply Wind avg with winds aloft so the surface wind and Rod aim agree. Untick to use surface weather only.</p>
              </> : <p>Winds aloft are unavailable for this place and hour. Apply uses surface weather only.</p>}
            </div>

            <AltitudeReviewBlock proposal={proposal} choice={choice} onChoice={setChoice} alt={alt} />

            <ul className="weather-context">
              {proposal.sample.windFromDeg !== null && (
                // Display only, never applied — and never written into Rod aim
                // either: the aim is the rod's angle TO the wind, which a
                // bearing cannot tell without knowing the rail (weather build,
                // step 2, trap 8). Only the user at the pad knows that.
                <li>
                  {`Wind from ${Math.round(proposal.sample.windFromDeg)}° (${compassPoint(proposal.sample.windFromDeg)}) — `}
                  {WEATHER_DIALOG_COPY.windNotApplied}
                </li>
              )}
              {proposal.sample.windGustMs !== null && (
                <li>Gust {noticeQuantity('windspeed', proposal.sample.windGustMs, units, { digits: prefs.fieldPrecision === 4 ? 4 : 3, otherDigits: 3 })} (strongest in the hour before)
                  {' — '}{gustNote(proposal.sample.windSpeedMs, proposal.sample.windGustMs, prefs.units)}</li>
              )}
              {gust.ok && (
                <li>σ from this gust ≈ {noticeQuantity('windspeed', gust.sigmaMs, units, { digits: prefs.fieldPrecision === 4 ? 4 : 3, otherDigits: 3 })} — offered beside Wind gusts σ
                  once this wind is applied; Apply never sets σ.</li>
              )}
              {proposal.gridDistanceM !== null && (
                <li>{capitalise(source)} grid point {farNoticeText(units.distance, proposal.gridDistanceM)} from your site.</li>
              )}
              <li>Density altitude {alt(densityAltitudeM(launch, atmosphereModel))} → {alt(densityAfter(launch, patch, atmosphereModel))}.</li>
            </ul>
          </>)}
        </div>

        <div className="modal-actions weather-actions">
          <button type="button" className={tier('apply')} onClick={apply} disabled={!canApply}>Apply</button>
          <button type="button" className="file-btn" onClick={onClose}>Cancel</button>
        </div>

        <p className="weather-credit">
          <WeatherCredit geoNames={!!places?.length || weatherPlaceUsesGeoNames(place)} />
        </p>
      </div>
    </div>
  );
}

/** The Site altitude part of the review: a choice when both were fetched, a line when they agree. */
function AltitudeReviewBlock({ proposal, choice, onChoice, alt }: {
  proposal: NonNullable<ReturnType<typeof buildProposal>>;
  choice: AltitudeChoice;
  onChoice: (c: AltitudeChoice) => void;
  alt: (m: number) => string;
}) {
  const a = proposal.altitude;
  if (a.unchecked) return <p className="weather-note">No ground height — check Site altitude first.</p>;
  if (a.demM === null) return null;
  if (a.agree) return <p className="weather-small">Site altitude: ground here {alt(a.demM)} · yours {alt(a.siteM)}</p>;
  if (a.groundRefused) {
    return <p className="weather-small">The terrain model puts the ground at {alt(a.demM)}, which the Site altitude field cannot take.</p>;
  }
  return (
    <fieldset className="weather-altitude">
      <legend>Site altitude</legend>
      <label>
        <input type="radio" name="weather-altitude" checked={choice === 'site'} onChange={() => onChoice('site')} />
        {' '}Keep yours, {alt(a.siteM)}
      </label>
      <label>
        <input type="radio" name="weather-altitude" checked={choice === 'ground'} onChange={() => onChoice('ground')} />
        {' '}Use the ground height, {alt(a.demM)} (terrain model)
      </label>
      {a.belowSeaLevel && choice === 'ground' && (
        <p className="weather-small">
          Ground is below sea level here; Site altitude cannot go below 0, so the pad is set to 0 with the air
          measured at {alt(a.demM)}.
        </p>
      )}
    </fieldset>
  );
}

import { flushSync } from 'react-dom';
import { noticeQuantity } from '../prefs/units.js';
import { Note } from './Note.js';
import { useOnline } from '../hooks/useOnline.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { weatherPlaceLabel } from '../services/coordinates.js';
import { noteField } from '../services/noteField.js';
import type { LaunchConditions } from './LaunchPanel.js';
import { formatDay, formatValidTime } from '../services/openMeteo.js';
import {
  fieldProvenance, staleness, weatherDialogSource, weatherPlaceUsesGeoNames, weatherReceiptOrigins, windProfileUsesGeoNames, type ApplyKey, type WeatherSnapshot,
} from '../services/weatherSnapshot.js';
import { WEATHER_OFFLINE_TITLE } from './WeatherButton.js';
import { WeatherCredit } from './WeatherCredit.js';
import { fieldNoticeText, fieldText, showsYear, sourceHeading, sourceWord } from './weatherText.js';

export function separateWeatherReceipt(launch: LaunchConditions, weather: WeatherSnapshot) {
  const sources = weatherReceiptOrigins(launch, weather);
  if (!sources) return null;
  const describe = (source: NonNullable<typeof sources.temperature>) => {
    const place = noteField(weatherPlaceLabel(source.place));
    const archive = source.endpoint === 'archive' ? 'ERA5 reanalysis · ' : '';
    return `${place} (${archive}${formatValidTime(source.validUnix, source.timezone, showsYear(source.endpoint))})`;
  };
  const aloft = sources.aloft;
  const aloftText = aloft?.kind === 'open-meteo'
    ? `Winds aloft from ${noteField(aloft.place) || 'Open-Meteo'} (${formatValidTime(aloft.validUnix, 'UTC', true)}).`
    : aloft && 'Winds aloft from the imported design.';
  return {
    text: [
      sources.mixed && 'Mixed weather sources.',
      sources.temperature && `Temperature from ${describe(sources.temperature)}.`,
      sources.pressure && `Station pressure from ${describe(sources.pressure)}.`,
      sources.other && `Other settings from ${describe(sources.other)}.`,
      aloftText,
    ].filter(Boolean).join(' '),
    geoNames: [sources.temperature, sources.pressure, sources.other].some(source => weatherPlaceUsesGeoNames(source?.place))
      || windProfileUsesGeoNames(aloft),
  };
}

/**
 * WHERE THE APPLIED WEATHER CAME FROM, under the Launch panel's grid (weather
 * build, step 3): the place and hour, when it was fetched, Undo and Dismiss,
 * and Open-Meteo's CC BY 4.0 credit — the licence asks for it wherever their
 * numbers are shown, and these fields now show them.
 *
 * It also catches the one way applied weather goes stale on its own: the Site
 * altitude moving under an applied temperature and pressure, which then are
 * one altitude's air flown at another pad. It offers the two honest fixes —
 * fetch again for the new altitude, or clear both so the site's standard air
 * follows it — and applies neither by itself.
 */
export function WeatherStrip({ weather, launch, onUndo, onDismiss, onFetchAgain, onChange }: {
  weather: WeatherSnapshot | null | undefined;
  launch: LaunchConditions;
  onUndo: () => void;
  onDismiss: () => void;
  onFetchAgain?: () => void;
  onChange: (v: LaunchConditions) => void;
}) {
  const { prefs } = usePrefs();
  // Fetch again opens the same dialog ☁ Get weather does, whose every request
  // fails offline — so it greys out with the same reason (review of
  // 2026-09-23: it was the one way into the dialog that stayed live offline).
  const online = useOnline();
  const alt = (m: number) => noticeQuantity('altitude', m, prefs.units, { grouped: true });
  const stale = weather ? staleness(launch, weather) : null;
  const separate = weather ? separateWeatherReceipt(launch, weather) : null;
  // Both dates in ONE format (formatDay), and both with their year for an
  // ERA5 answer: the valid time in the site's zone, the fetch in yours.
  const year = weather ? showsYear(weather.endpoint) : false;
  const fetchedText = weather ? formatDay(Date.parse(weather.retrievedAt), undefined, year) : '';
  const editWeather = (button: HTMLButtonElement, commit: () => void) => {
    const panel = button.closest('.panel');
    flushSync(commit);
    panel?.querySelector<HTMLInputElement>('[data-launch-field="launchAltitudeM"] input')?.focus();
  };
  return (
    <Note tier={stale ? 'caution' : 'information'} className={weather ? 'weather-strip' : undefined} data-weather={weather ? 'strip' : undefined}>
      <span role="status" data-weather="status">
        {separate ? separate.text : weather && <>
          {sourceHeading(weather.endpoint)}{' '}
          <strong>{noteField(weatherPlaceLabel(weather.place))}</strong> · {formatValidTime(weather.validUnix, weather.timezone, year)} · fetched {fetchedText}
        </>}
      </span>
      {weather && <>
        {' '}
        {/* Undo takes back a σ the gust chip worked out from this weather too
            (weatherSnapshot.sigmaEstimate); Dismiss keeps every value, σ
            included, and drops only the notes — the chip's goes with the rest. */}
        {(!weather.retainedAir || Object.keys(weather.applied).length > 0 || weather.sigmaEstimate) && <button type="button" className="file-btn"
          onClick={e => editWeather(e.currentTarget, onUndo)}
          title={'Put back what the applied fields held, and Wind gusts σ if you took the estimate — '
            + 'any you have edited since stay as they are'}>Undo</button>}
        {' '}
        <button type="button" className="file-btn file-btn-ghost" onClick={e => editWeather(e.currentTarget, onDismiss)}
          title="Keep every value, an estimated Wind gusts σ included, and stop showing where they came from">Dismiss</button>
        {' — '}
        <WeatherCredit geoNames={separate?.geoNames ?? weatherPlaceUsesGeoNames(weather.place)} />
      </>}
      <div className={stale ? 'weather-stale' : undefined} data-weather={stale ? 'stale' : undefined} data-weather-slot="stale">
        <span role="status">{stale && weather && <>
          {weather.retainedAir ? <>The launch still uses weather values for a previous altitude. Check the notes by Temperature and Station pressure. Site altitude is
          now {alt(stale.nowAltitudeM)}.</> : <>These came from the {sourceWord(weather.endpoint)} for {alt(stale.forAltitudeM)}; Site altitude is
          now {alt(stale.nowAltitudeM)}.</>}
        </>}</span>
        {stale && weather && <>
          {' '}
          {weatherDialogSource(launch, weather) === null ? <>Use Get weather to choose the place and time.</> : onFetchAgain && (
            <button type="button" className="file-btn" onClick={onFetchAgain} disabled={!online}
              title={online ? undefined : WEATHER_OFFLINE_TITLE}>Fetch again</button>
          )}
          {' '}
          <button type="button" className="file-btn"
            onClick={e => editWeather(e.currentTarget, () => onChange({ ...launch, temperatureC: null, pressureHPa: null }))}>
            Clear both — standard air for {alt(stale.nowAltitudeM)}
          </button>
        </>}
      </div>
    </Note>
  );
}

/**
 * Which source each weather-set field names in its provenance line: the air
 * and the wind come from the forecast — or the ERA5 reanalysis, for an old
 * enough date — the ground height from the terrain model, and the place from
 * whatever chose it.
 */
function sourceOf(key: ApplyKey, weather: WeatherSnapshot): string {
  switch (key) {
    case 'temperatureC': case 'pressureHPa': return sourceWord(weather.retainedAir?.[key]?.endpoint ?? weather.endpoint);
    case 'windAverage': return sourceWord(weather.endpoint);
    case 'launchAltitudeM': return 'terrain model';
    case 'latitudeDeg': case 'longitudeDeg': return 'weather place';
  }
}

/**
 * One field's provenance line — "forecast", or "edited — forecast said
 * 22.9 °C" once the user has changed it ("reanalysis" for an ERA5 date) — or
 * undefined for a field the weather did not set.
 */
export function provenanceText(launch: LaunchConditions, weather: WeatherSnapshot | null | undefined, key: ApplyKey,
    units: Parameters<typeof fieldText>[2], precision: Parameters<typeof fieldText>[3] = 'auto'): string | undefined {
  const p = fieldProvenance(launch, weather ?? null, key);
  if (p === null || !weather) return undefined;
  const source = sourceOf(key, weather);
  if (p.kind === 'forecast' && (key === 'temperatureC' || key === 'pressureHPa')) {
    // The air was fetched for a Site altitude that has since changed: say so
    // WITH the number it qualifies, not only in the strip (D7 §5, L12).
    const stale = staleness(launch, weather, key);
    if (stale) return `${source} for the previous altitude, ${noticeQuantity('altitude', stale.forAltitudeM, units, { grouped: true })}`;
  }
  return p.kind === 'forecast' ? source : `edited — ${source} said ${fieldNoticeText(key, p.said, units, precision)}`;
}

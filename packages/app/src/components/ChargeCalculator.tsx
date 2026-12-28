import { useId, useMemo } from 'react';
import type { ComponentNode } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtFieldValue, noticeQuantity, siToUi, uiToSi } from '../prefs/units.js';
import type { ChargeBay } from '../services/chargeBay.js';
import {
  BP_CALCULATOR_VERSION, calculateCharge, CHARGE_DEFAULTS, CHARGE_LIMITS, LBF_N, MAX_PINS, PACKINGS, PIN_CHOICES, PSI_KPA,
  type ChargeInputs, type OpeningHeight,
} from '../services/chargeCalculator.js';
import { noteField, noteText } from '../services/noteField.js';
import type { ChargeRole } from '../tree/chargeFields.js';
import { Note } from './Note.js';
import { NumField } from './NumField.js';

/** What the user typed for one device. An absent key follows the design or the default. */
export type ChargeTyped = Partial<Omit<ChargeInputs, 'siteAltitudeM' | 'padTemperatureK' | 'travelM'>>;

/** What the design, the launch conditions and the last flight say about one device. */
export interface ChargeSource {
  bay: ChargeBay;
  opening: OpeningHeight | null;
  siteAltitudeM: number;
  padTemperatureK: number;
  /** Recovery weight of what this device brings down, and the nose cone with its contents (kg). */
  wholeKg: number | null;
  pushedKg: number | null;
  travelM: number | null;
}

export interface ChargeCalculatorHost {
  source: (device: ComponentNode) => ChargeSource;
  typed: Readonly<Record<string, ChargeTyped>>;
  onTyped: (deviceId: string, typed: ChargeTyped) => void;
  /** Write the grams as one Undo step, adding the charge when there is none. False when refused. */
  onUse: (deviceId: string, role: ChargeRole, grams: number) => boolean;
}

type NumberKey = 'boreM' | 'lengthM' | 'heightM' | 'frictionLbf' | 'safetyPct' | 'extraPct' | 'wholeKg' | 'pushedKg';

export function ChargeCalculator({ id, device, name, role, host, onUse }: {
  id: string; device: ComponentNode; name: string; role: ChargeRole; host: ChargeCalculatorHost; onUse: (grams: number) => void;
}) {
  const uid = useId();
  const { prefs } = usePrefs();
  const { length, altitude, mass, velocity } = prefs.units;
  const source = useMemo(() => host.source(device), [host, device]);
  const typed = host.typed[device.id!] ?? {};
  const set = (patch: ChargeTyped) => {
    const next = Object.fromEntries(Object.entries({ ...typed, ...patch }).filter(([, value]) => value !== undefined));
    host.onTyped(device.id!, next as ChargeTyped);
  };

  // A design value outside the calculator's range is left for the user to type.
  const usable = (key: NumberKey, value: number | null | undefined) => {
    const [min, max] = CHARGE_LIMITS[key];
    return value !== null && value !== undefined && value >= min && value <= max ? value : undefined;
  };
  const design: ChargeTyped = {
    boreM: usable('boreM', source.bay.boreM), lengthM: usable('lengthM', source.bay.lengthM),
    heightM: usable('heightM', source.opening?.heightM),
    wholeKg: usable('wholeKg', source.wholeKg), pushedKg: usable('pushedKg', source.pushedKg),
  };
  const backup = role === 'backup';
  const inputs: ChargeInputs = {
    ...CHARGE_DEFAULTS, ...design, ...typed,
    ...(backup ? {} : { extraPct: 0 }),
    ...(source.travelM !== null ? { travelM: source.travelM } : {}),
    siteAltitudeM: source.siteAltitudeM, padTemperatureK: source.padTemperatureK,
  };
  const result = calculateCharge(inputs, length !== 'in' && length !== 'ft');
  const what = `${role} charge for ${name}`;

  const identity = (value: number) => value;
  const field = (key: NumberKey, label: string, unit: string, toUi: (si: number) => number, toSi: (ui: number) => number, hint?: string) => {
    const [min, max] = CHARGE_LIMITS[key];
    const own = typed[key];
    const from = design[key];
    // A typed value can outlive the design it was typed for: say what the design has now.
    const differs = own !== undefined && from !== undefined && fmtFieldValue(toUi(own), prefs.fieldPrecision) !== fmtFieldValue(toUi(from), prefs.fieldPrecision);
    const note = differs ? `You typed this. The design has ${fmtFieldValue(toUi(from), prefs.fieldPrecision)} ${unit}. Clear the box to use that.` : hint;
    return <div className="field">
      <label htmlFor={`${uid}-${key}`}>{label} ({unit})</label>
      <NumField id={`${uid}-${key}`} ariaLabel={`${label} (${unit}), ${what}`} nullable
        value={inputs[key] === undefined ? undefined : toUi(inputs[key])} min={toUi(min)} max={toUi(max)}
        editContext={device.id!} describedBy={note ? `${uid}-${key}-hint` : undefined}
        onCommit={value => set({ [key]: value === null ? undefined : toSi(value) })} />
      {note && <p className="hint" id={`${uid}-${key}-hint`}>{note}</p>}
    </div>;
  };
  const si = (quantity: 'length' | 'altitude' | 'mass', symbol: string) =>
    [(value: number) => siToUi(quantity, symbol, value), (value: number) => uiToSi(quantity, symbol, value)] as const;
  const { bay, opening } = source;
  const bayEnds = bay.lengthM === null ? undefined
    : `In the design: from ${noteField(bay.front ?? 'an open end')} to ${noteField(bay.back ?? 'an open end')}.`;
  const pins = inputs.pins;

  return <div id={id} className="charge-calculator" role="group" aria-label={`Calculator for the ${what}`}>
    <div className="charge-calculator-grid">
      {field('boreM', 'Bay inner diameter', length, ...si('length', length))}
      {field('lengthM', 'Bay length', length, ...si('length', length), bayEnds ?? 'From the rear bulkhead to where the rocket separates.')}
      <div className="field">
        <label htmlFor={`${uid}-packing`}>How full is the bay?</label>
        <select id={`${uid}-packing`} aria-label={`How full is the bay, ${what}`} value={inputs.packing} onChange={e => set({ packing: Number(e.target.value) })}>
          {PACKINGS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {field('heightM', 'Opens at, above the launch site', altitude, ...si('altitude', altitude),
        opening?.source === 'flight' ? 'From your last flight of this design.'
          : opening ? 'From the deployment setting.'
            : 'Fly this design, or type the height where it opens.')}
      <div className="field">
        <label htmlFor={`${uid}-pins`}>Shear pins</label>
        <select id={`${uid}-pins`} aria-label={`Shear pins, ${what}`} value={pins === undefined ? '' : pins === 'none' ? 'none' : pins.type}
          onChange={e => set({ pins: e.target.value === '' ? undefined : e.target.value === 'none' ? 'none'
            : { type: e.target.value, ...(typeof pins === 'object' && pins.count !== undefined ? { count: pins.count } : {}) } })}>
          <option value="">Choose</option>
          <option value="none">None</option>
          {PIN_CHOICES.map(({ type, label, lbf }) => <option key={type} value={type}>{label} ({lbf} lbf each)</option>)}
        </select>
      </div>
      {typeof pins === 'object' && <div className="field">
        <label htmlFor={`${uid}-count`}>Number of pins</label>
        <NumField id={`${uid}-count`} ariaLabel={`Number of shear pins, ${what}`} integer nullable min={1} max={MAX_PINS}
          value={pins.count} editContext={device.id!}
          onCommit={count => set({ pins: { type: pins.type, ...(count === null ? {} : { count }) } })} />
      </div>}
      {field('frictionLbf', 'Friction in the joint', 'lbf', identity, identity, 'A sliding fit is 1 to 2 lbf, a snug fit more.')}
      {field('safetyPct', 'Safety factor', '%', identity, identity)}
      {backup && field('extraPct', 'Extra for the backup', '%', identity, identity, 'A backup is usually 20 to 30 % larger, to free a half-open or jammed rocket.')}
      {field('wholeKg', 'Whole rocket, as it comes down', mass, ...si('mass', mass))}
      {field('pushedKg', 'Part that is pushed off', mass, ...si('mass', mass),
        inputs.wholeKg === undefined || inputs.pushedKg === undefined ? 'Both weights are needed for the separation speed only.' : undefined)}
    </div>
    {bay.note && <Note as="p" tier="caution" className="comp-stats">{noteText(bay.note)}</Note>}
    {result.state === 'missing' && <p className="charge-calculator-missing">Still needed: {result.missing.join(', ')}.</p>}
    {result.state === 'ok' && <>
      <p className="charge-calculator-result">Start ground testing at <strong>{result.grams.toFixed(2)} g</strong></p>
      <p className="comp-stats">
        {result.pressurePsi.toFixed(1)} psi ({(result.pressurePsi * PSI_KPA).toFixed(0)} kPa), {result.forceLbf.toFixed(0)} lbf
        ({(result.forceLbf * LBF_N).toFixed(0)} N) on the bulkhead
        {result.speed !== null && <>; the parts separate at about {noticeQuantity('velocity', result.speed, velocity, { digits: 1 })}</>}.
      </p>
    </>}
    {result.state !== 'missing' && result.warnings.map(({ tier, text }) =>
      <Note as="p" key={text} tier={tier} className="comp-stats">{text}</Note>)}
    <p className="charge-calculator-test"><strong>Only a ground test in the rocket as it will fly tells you the right charge.</strong> This number is where to start.</p>
    {result.state === 'ok' && <>
      <div className="config-part-actions">
        <button type="button" className="file-btn" disabled={!(result.grams > 0)} aria-label={`Use ${result.grams.toFixed(2)} g as the ${what}`}
          onClick={() => onUse(result.grams)}>Use {result.grams.toFixed(2)} g</button>
        <a href={result.link} target="_blank" rel="noopener noreferrer">Open in the BP Calculator (new tab)</a>
      </div>
      <p className="comp-stats">
        FFFFg powder, with the formulas of the BP Calculator v{BP_CALCULATOR_VERSION.replace(/\.0$/, '')} (Thomas Fetter’s model).
        The classic formula, which RockSim’s calculator uses, gives {result.classicGrams.toFixed(2)} g at the same pressure.
      </p>
    </>}
  </div>;
}

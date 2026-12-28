import { useCallback, useId, useMemo, useState } from 'react';
import type { ComponentNode } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtFieldValue, niceStep, noticeQuantity, siToUi, uiToSi } from '../prefs/units.js';
import {
  BP_CALCULATOR_VERSION, calculateCharge, CHARGE_DEFAULTS, CHARGE_LIMITS, LBF_N, MAX_PINS, PACKINGS, PIN_CHOICES, PSI_KPA,
  type ChargeInputs, type ChargeTyped,
} from '../services/chargeCalculator.js';
import type { ChargeSource, OpeningHeight } from '../services/chargeSource.js';
import { noteField, noteText } from '../services/noteField.js';
import type { ChargeRole } from '../tree/chargeFields.js';
import { Note } from './Note.js';
import { NumField } from './NumField.js';

export interface ChargeCalculatorHost {
  source: (device: ComponentNode) => ChargeSource;
  typed: (deviceId: string) => ChargeTyped;
  onTyped: (deviceId: string, typed: ChargeTyped) => void;
  /** Write the grams as one Undo step, adding the charge when there is none. False when refused. */
  onUse: (deviceId: string, role: ChargeRole, grams: number) => boolean;
}

/** One press of an arrow, in SI (forces in lbf). */
const STEPS = { boreM: 0.001, lengthM: 0.01, heightM: 10, frictionLbf: 0.5, safetyPct: 5, extraPct: 5, wholeKg: 0.1, pushedKg: 0.05 } as const;
const OPENING_HINT: Record<OpeningHeight['source'], string> = {
  flight: 'Above the launch site, from your last flight of this design.',
  setting: 'Above the launch site, from the deployment setting.',
  never: 'Its deployment is set to Never. Type the height above the launch site where it would open.',
  'not-opened': 'It did not open in your last flight. Type the height above the launch site.',
  unknown: 'Fly this design, or type the height above the launch site.',
};
type NumberKey = 'boreM' | 'lengthM' | 'heightM' | 'frictionLbf' | 'safetyPct' | 'extraPct' | 'wholeKg' | 'pushedKg';

export function ChargeCalculator({ id, device, name, role, host, onUse }: {
  id: string; device: ComponentNode; name: string; role: ChargeRole; host: ChargeCalculatorHost; onUse: (grams: number) => void;
}) {
  const uid = useId();
  const { prefs } = usePrefs();
  const { length, altitude, mass, velocity } = prefs.units;
  const source = useMemo(() => host.source(device), [host, device]);
  const typed = host.typed(device.id!);
  // While a box shows a refused number, the result would belong to another one.
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set());
  const markRefused = useCallback((field: string, invalid: boolean) => setRefused(now => {
    if (now.has(field) === invalid) return now;
    const next = new Set(now);
    if (invalid) next.add(field); else next.delete(field);
    return next;
  }), []);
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
    heightM: usable('heightM', source.opening.heightM),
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
  const answered = refused.size === 0 ? result : null;

  const identity = (value: number) => value;
  const field = (key: NumberKey, label: string, unit: string, toUi: (si: number) => number, toSi: (ui: number) => number, hint?: string) => {
    const [min, max] = CHARGE_LIMITS[key];
    const own = typed[key];
    const from = design[key];
    // A typed value can outlive the design it was typed for: say what the design has now.
    const differs = own !== undefined && from !== undefined && fmtFieldValue(toUi(own), prefs.fieldPrecision) !== fmtFieldValue(toUi(from), prefs.fieldPrecision);
    const raw = key === 'boreM' || key === 'lengthM' ? source.bay[key] : key === 'heightM' ? source.opening.heightM
      : key === 'wholeKg' || key === 'pushedKg' ? source[key] : null;
    const giver = key === 'heightM' && source.opening.source === 'flight' ? 'The last flight' : 'The design';
    const note = differs ? `You typed this. ${giver} has ${fmtFieldValue(toUi(from), prefs.fieldPrecision)} ${unit}. Clear the box to use that.`
      : own !== undefined && from === undefined && key === 'heightM' ? 'You typed this, for this flight configuration only.'
        : own === undefined && from === undefined && raw !== null ? `${giver} gives ${fmtFieldValue(toUi(raw), prefs.fieldPrecision)} ${unit}, which the formulas do not cover.`
          : hint;
    return <div className="field">
      <label htmlFor={`${uid}-${key}`}>{label} ({unit})</label>
      <NumField id={`${uid}-${key}`} ariaLabel={`${label} (${unit}), ${what}`} nullable
        value={inputs[key] === undefined ? undefined : toUi(inputs[key])} min={toUi(min)} max={toUi(max)}
        step={niceStep(toUi(STEPS[key]))} onDraftInvalid={markRefused}
        editContext={device.id!} describedBy={note ? `${uid}-${key}-hint` : undefined}
        onCommit={value => set({ [key]: value === null ? undefined : toSi(value) })} />
      {note && <p className="hint" id={`${uid}-${key}-hint`}>{note}</p>}
    </div>;
  };
  const si = (quantity: 'length' | 'altitude' | 'mass', symbol: string) =>
    [(value: number) => siToUi(quantity, symbol, value), (value: number) => uiToSi(quantity, symbol, value)] as const;
  const { bay, opening } = source;
  const bayEnds = bay.lengthM === null ? undefined
    : `In the design: from ${noteField(bay.front ?? 'an open end')} to ${noteField(bay.back ?? 'an open end')}.${bay.closedShoulderM
      ? ` This counts ${noticeQuantity('length', bay.closedShoulderM, length, { digits: 2 })} that a closed shoulder fills.` : ''}`;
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
      {field('heightM', 'Opening height', altitude, ...si('altitude', altitude), OPENING_HINT[opening.source])}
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
          value={pins.count} editContext={device.id!} onDraftInvalid={markRefused}
          onCommit={count => set({ pins: { type: pins.type, ...(count === null ? {} : { count }) } })} />
      </div>}
      {field('frictionLbf', 'Joint friction', 'lbf', identity, identity, 'A sliding fit is 1 to 2 lbf, a snug fit more.')}
      {field('safetyPct', 'Safety factor', '%', identity, identity)}
      {backup && field('extraPct', 'Backup extra', '%', identity, identity, 'A backup is usually 20 to 30 % larger, to free a half-open or jammed rocket.')}
      {field('wholeKg', 'Whole rocket', mass, ...si('mass', mass), 'As it comes down.')}
      {field('pushedKg', 'Part pushed off', mass, ...si('mass', mass),
        inputs.wholeKg !== undefined && inputs.pushedKg !== undefined && inputs.pushedKg >= inputs.wholeKg
          ? 'Has to be lighter than the whole rocket.' : 'The two weights give the separation speed. They do not change the charge.')}
    </div>
    {bay.note && <Note as="p" tier="caution" className="comp-stats">{noteText(bay.note)}{bay.motorSpaceM !== undefined
      && ` That space is worth about ${noticeQuantity('length', Math.abs(bay.motorSpaceM), length, { digits: 1 })} of bay length: type a ${bay.motorSpaceM > 0 ? 'longer' : 'shorter'} bay to count it.`}</Note>}
    {!answered && <p className="charge-calculator-missing">Finish or correct the number you are typing to see a result.</p>}
    {answered?.state === 'missing' && <p className="charge-calculator-missing">Still needed: {answered.missing.join(', ')}.</p>}
    {answered?.state === 'ok' && <>
      <p className="charge-calculator-result">Start ground testing at <strong>{answered.grams.toFixed(2)} g</strong></p>
      <p className="comp-stats">
        Sized for {answered.pressurePsi.toFixed(1)} psi ({(answered.pressurePsi * PSI_KPA).toFixed(0)} kPa), {answered.forceLbf.toFixed(0)} lbf
        ({(answered.forceLbf * LBF_N).toFixed(0)} N) on the bulkhead
        {answered.speed !== null && <>, a separation at about {noticeQuantity('velocity', answered.speed, velocity, { digits: 1 })}</>}
        {inputs.extraPct > 0 && <>, before the extra {fmtFieldValue(inputs.extraPct, prefs.fieldPrecision)} %</>}.
      </p>
    </>}
    {answered && answered.state !== 'missing' && answered.warnings.map(({ tier, text }) =>
      <Note as="p" key={text} tier={tier} className="comp-stats">{text}</Note>)}
    <p className="charge-calculator-test"><strong>Only a ground test in the rocket as it will fly tells you the right charge.</strong> The calculated number is where to start.</p>
    {answered?.state === 'ok' && <>
      <div className="config-part-actions">
        <button type="button" className="file-btn" disabled={!(answered.grams > 0)} aria-label={`Use ${answered.grams.toFixed(2)} g as the ${what}`}
          onClick={() => onUse(answered.grams)}>Use {answered.grams.toFixed(2)} g</button>
        <a href={answered.link} target="_blank" rel="noopener noreferrer">Open in the BP Calculator (new tab)</a>
      </div>
      <p className="comp-stats">
        {inputs.extraPct > 0 && 'The BP Calculator shows this number on its “extra cushion” line. '}
        Calculated for {noticeQuantity('altitude', answered.altitudeM, altitude, { digits: 0 })} above sea level (the site altitude in the launch conditions plus the opening height) and air at {noticeQuantity('temperature', answered.temperatureK, prefs.units.temperature, { digits: 0 })}.
        FFFFg powder, with the formulas of the BP Calculator v{BP_CALCULATOR_VERSION.replace(/\.0$/, '')} (Thomas Fetter’s model), for a charge that fires straight into the bay. With a piston less powder is needed: use the BP Calculator.
        The classic formula, which RockSim’s calculator uses, gives {answered.classicGrams.toFixed(2)} g at the same pressure{inputs.extraPct > 0 && ', with the same extra'}.
      </p>
    </>}
  </div>;
}

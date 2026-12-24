import { Note, type NoteTier } from './Note.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeNumber, noticeQuantity } from '../prefs/units.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Modal } from './Modal.js';
import { handoffFocus } from './useFocusHandoff.js';
import { describeRow, matchingExMotors } from '../services/motorMatch.js';
import { importMotorFiles } from '../services/importMotorFiles.js';
import { noteFlags } from '../services/importNotes.js';
import { acknowledgeExMotorIdRepair, exToDbEntry, loadExMotors, type ExMotor } from '../services/exMotors.js';
import { OpenMotorOffersChanged, type OpenMotorChoice, type OpenMotorIdentity } from '../services/openMotorChoices.js';
import { noteField } from '../services/noteField.js';

export function OpenMotorDialog({ identities, onApply, onLater }: {
  identities: OpenMotorIdentity[];
  onApply: (choices: Record<string, OpenMotorChoice>) => Promise<void>;
  onLater: () => void;
}) {
  const id = useId();
  const { prefs } = usePrefs();
  const [choices, setChoices] = useState<Record<string, OpenMotorChoice>>(() =>
    Object.fromEntries(identities.flatMap(g => g.candidates[0] ? [[g.key, { kind: 'catalogue', motor: g.candidates[0] }]] : [])));
  const [updatedOffers, setUpdatedOffers] = useState<Record<string, OpenMotorIdentity['candidates']>>({});
  const offersFor = (group: OpenMotorIdentity) => updatedOffers[group.key] ?? group.candidates;
  const [initialLibrary] = useState(() => {
    const notes: string[] = [];
    const motors = loadExMotors(notes, prefs.units, false);
    const caution = noteFlags(notes).find(note => note.kind === 'I15.ex-library-unreadable' || note.kind === 'I15.ex-library-ids');
    return { motors, caution };
  });
  const [library, setLibrary] = useState(initialLibrary.motors);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialLibrary.caution?.text ?? null);
  const [tier, setTier] = useState<NoteTier>('information');
  const [noticeTier, setNoticeTier] = useState<NoteTier>(initialLibrary.caution?.tier ?? 'information');
  const fileInputs = useRef(new Map<string, HTMLInputElement>());
  const pending = useRef(false);
  const importing = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (initialLibrary.caution?.kind === 'I15.ex-library-ids') acknowledgeExMotorIdRepair();
  }, [initialLibrary]);
  useEffect(() => () => { importing.current?.abort(); }, []);
  const choose = (key: string, choice: OpenMotorChoice) => setChoices(prev => ({ ...prev, [key]: choice }));
  const later = () => { if (!pending.current) onLater(); };
  const run = async (action: () => Promise<void>) => {
    if (pending.current) return;
    const active = document.activeElement;
    if (active?.matches('button, input') && heading.current?.closest('[role="dialog"]')?.contains(active)) {
      handoffFocus(active, heading.current);
    }
    pending.current = true;
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) {
      if (e instanceof OpenMotorOffersChanged) {
        setUpdatedOffers(previous => ({ ...previous, [e.questionKey]: e.candidates }));
        setChoices(previous => {
          const next = { ...previous };
          delete next[e.questionKey];
          return next;
        });
      }
      setError(e instanceof Error ? e.message : String(e));
      setTier('caution');
    }
    finally { pending.current = false; setBusy(false); }
  };
  // @atestani TRF #162, Eric 2026-10-06: a library replacement changes every
  // section. Render and Apply use the same current definition or visible default.
  const resolveChoices = (previous: Record<string, OpenMotorChoice>, motors: ExMotor[]): Record<string, OpenMotorChoice> => {
    const next = { ...previous };
    for (const group of identities) {
      const choice = previous[group.key];
      if (choice?.kind !== 'ex') continue;
      const motor = matchingExMotors(group.ref, motors).find(m => m.motorId === choice.motor.motorId);
      const fallback = offersFor(group)[0];
      if (motor) next[group.key] = { kind: 'ex', motor };
      else if (fallback) next[group.key] = { kind: 'catalogue', motor: fallback };
      else delete next[group.key];
    }
    return next;
  };
  const importFiles = (group: OpenMotorIdentity, files: File[]) => run(async () => {
    const operation = new AbortController();
    importing.current = operation;
    let result: Awaited<ReturnType<typeof importMotorFiles>>;
    try { result = await importMotorFiles(files, prefs.units, operation.signal); }
    catch (e) { if (operation.signal.aborted) return; throw e; }
    if (operation.signal.aborted) return;
    setError(result.error);
    setNotice(result.notice);
    setTier(result.tier);
    setNoticeTier(result.noticeTier);
    if (!result.write) return;
    const motors = result.write.motors;
    setLibrary(motors);
    const matches = matchingExMotors(group.ref, motors);
    // @atestani TRF #162, Eric 2026-10-06: use the open's EX rule, including ambiguity.
    setChoices(previous => {
      const next = resolveChoices(previous, motors);
      if (matches.length === 1) next[group.key] = { kind: 'ex', motor: matches[0]! };
      return next;
    });
    if (matches.length !== 1) setNotice([result.notice, matches.length ? 'Several imported motors match. Choose one above.'
      : 'No imported motor matches this file’s maker, designation and dimensions.'].filter(Boolean).join(' '));
  });
  return (
    <Modal label="Choose motors for this file" onClose={later}>
      <h2 ref={heading} tabIndex={-1}>Choose motors for this file</h2>
      <div className="open-motor-choices" aria-busy={busy}>
      {identities.map((group, index) => {
        const selected = choices[group.key];
        const exMatches = matchingExMotors(group.ref, library);
        // Dec21:S3d-b1: distinguish variants with the figures of their flown curves.
        const exLabels = exMatches.map(motor => {
          const db = exToDbEntry(motor);
          const dimensions = noticeQuantity('motorDimensions', db.diameter / 1000, prefs.units);
          const details = exMatches.length < 2 ? '' : `, ${noticeNumber(db.totImpulseNs, 1)} Ns, ${noticeNumber(db.burnTimeS, 2)} s burn, ${noticeQuantity('motorDimensions', db.length / 1000, prefs.units)} long`;
          return `${noteField(motor.realManufacturer)} ${noteField(db.designation)} (EX, ${dimensions}${details})`;
        });
        const labelCounts = new Map<string, number>();
        for (const label of exLabels) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
        const catalogue = offersFor(group);
        const fileName = `${noteField(group.ref.manufacturer)} ${noteField(group.ref.designation)}`;
        const fileSize = [group.ref.diameter, group.ref.length].filter(m => m > 0)
          .map(m => noticeQuantity('motorDimensions', m, prefs.units)).join(' × ');
        return (
          <fieldset key={group.key} disabled={busy}>
            <legend>{fileName}{fileSize && ` (${fileSize})`}</legend>
            <p>The file names {fileName}. The motor database has no {fileName}.</p>
            <p>{group.carriedBy.join('; ')}</p>
            {catalogue.map(motor => (
              <label key={motor.motorId}>
                <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'catalogue' && selected.motor.motorId === motor.motorId}
                  onChange={() => choose(group.key, { kind: 'catalogue', motor })} />
                {describeRow(motor, catalogue, prefs.units)}
              </label>
            ))}
            {exMatches.map((motor, variantIndex) => {
              const label = exLabels[variantIndex]!;
              return (
                <label key={motor.motorId}>
                  <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'ex' && selected.motor.motorId === motor.motorId}
                    onChange={() => choose(group.key, { kind: 'ex', motor })} />
                  {label}{(labelCounts.get(label) ?? 0) > 1 && ` [${noteField(motor.motorId)}]`}
                </label>
              );
            })}
            <label>
              <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'empty'}
                onChange={() => choose(group.key, { kind: 'empty' })} />
              Leave the mount empty
            </label>
            <button type="button" className="file-btn" onClick={() => fileInputs.current.get(group.key)?.click()}>Import .eng/.rse/.txt…</button>
            <input ref={input => {
              if (input) fileInputs.current.set(group.key, input);
              else fileInputs.current.delete(group.key);
            }} type="file" accept=".eng,.rse,.txt" multiple hidden aria-label={`Import motor files for ${group.ref.manufacturer} ${group.ref.designation}`}
              onChange={e => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                // The input owns its file reference, even without a preceding button click.
                if (files.length) void importFiles(group, files);
              }} />
          </fieldset>
        );
      })}
      </div>
      <Note as="p" tier={noticeTier} role="status" className={notice ? undefined : 'sr-only'}>{notice}</Note>
      {/* Always mounted, like the status line above (audit 2026-09-22): an
          alert inserted with its text already in place is announced unreliably. */}
      <div role="alert">{error && <Note as="p" tier={tier}>{error}</Note>}</div>
      <div className="modal-actions">
        <button type="button" className="file-btn" disabled={busy || identities.some(group => !choices[group.key])}
          onClick={() => { void run(() => onApply(choices)); }}>Apply</button>
        <button type="button" className="file-btn" disabled={busy} onClick={later}>Decide later</button>
      </div>
    </Modal>
  );
}

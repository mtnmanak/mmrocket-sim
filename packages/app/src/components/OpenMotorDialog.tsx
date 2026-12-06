import { Note, type NoteTier } from './Note.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity } from '../prefs/units.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Modal } from './Modal.js';
import { describeRow, matchingExMotors } from '../services/motorMatch.js';
import { importMotorFiles } from '../services/importMotorFiles.js';
import { noteFlags } from '../services/importNotes.js';
import { exToDbEntry, loadExMotors, type ExMotor } from '../services/exMotors.js';
import type { OpenMotorChoice, OpenMotorIdentity } from '../services/openMotorChoices.js';

export function OpenMotorDialog({ identities, onApply, onLater }: {
  identities: OpenMotorIdentity[];
  onApply: (choices: Record<string, OpenMotorChoice>) => Promise<void>;
  onLater: () => void;
}) {
  const id = useId();
  const { prefs } = usePrefs();
  const [choices, setChoices] = useState<Record<string, OpenMotorChoice>>(() =>
    Object.fromEntries(identities.map(g => [g.key, { kind: 'catalogue', motor: g.candidates[0]! }])));
  const [initialLibrary] = useState(() => {
    const notes: string[] = [];
    const motors = loadExMotors(notes, prefs.units);
    const caution = noteFlags(notes).find(note => note.kind === 'I15.ex-library-unreadable');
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
  useEffect(() => () => { importing.current?.abort(); }, []);
  const choose = (key: string, choice: OpenMotorChoice) => setChoices(prev => ({ ...prev, [key]: choice }));
  const later = () => { if (!pending.current) onLater(); };
  const run = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setTier('caution'); }
    finally { pending.current = false; setBusy(false); }
  };
  // @atestani TRF #162, Eric 2026-10-06: a library replacement changes every
  // section. Render and Apply use the same current definition or visible default.
  const resolveChoices = (previous: Record<string, OpenMotorChoice>, motors: ExMotor[]): Record<string, OpenMotorChoice> => Object.fromEntries(identities.map(group => {
    const choice = previous[group.key];
    if (choice?.kind !== 'ex') return [group.key, choice];
    const motor = matchingExMotors(group.ref, motors).find(m => m.motorId === choice.motor.motorId);
    return [group.key, motor ? { kind: 'ex', motor } : { kind: 'catalogue', motor: group.candidates[0]! }];
  }));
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
      : 'No imported motor matches this file’s maker, designation and diameter.'].filter(Boolean).join(' '));
  });
  return (
    <Modal label="Choose motors for this file" onClose={later}>
      <h2>Choose motors for this file</h2>
      <div className="open-motor-choices" aria-busy={busy}>
      {identities.map((group, index) => {
        const selected = choices[group.key];
        const exMatches = matchingExMotors(group.ref, library);
        return (
          <fieldset key={group.key} disabled={busy}>
            <legend>{group.ref.manufacturer} {group.ref.designation}</legend>
            <p>The file names {group.ref.manufacturer} {group.ref.designation}. The motor database has no {group.ref.manufacturer} {group.ref.designation}.</p>
            <p>{group.carriedBy.join('; ')}</p>
            {group.candidates.map(motor => (
              <label key={motor.motorId}>
                <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'catalogue' && selected.motor.motorId === motor.motorId}
                  onChange={() => choose(group.key, { kind: 'catalogue', motor })} />
                {describeRow(motor, group.candidates, prefs.units)}
              </label>
            ))}
            {exMatches.map(motor => {
              // Choice labels describe the same snapshot used by matching and
              // Launch (audit 2026-10-11, S1c-2 follow-up).
              const db = exToDbEntry(motor);
              return (
                <label key={motor.motorId}>
                  <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'ex' && selected.motor.motorId === motor.motorId}
                    onChange={() => choose(group.key, { kind: 'ex', motor })} />
                  {motor.realManufacturer} {db.designation} (EX, {noticeQuantity('motorDimensions', db.diameter / 1000, prefs.units)})
                </label>
              );
            })}
            <label>
              <input type="radio" name={`${id}-${index}`} checked={selected?.kind === 'empty'}
                onChange={() => choose(group.key, { kind: 'empty' })} />
              Leave the mount empty
            </label>
            <button type="button" className="file-btn" onClick={() => fileInputs.current.get(group.key)?.click()}>Import .eng/.rse…</button>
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
        <button type="button" className="file-btn" disabled={busy} onClick={() => { void run(() => onApply(choices)); }}>Apply</button>
        <button type="button" className="file-btn" disabled={busy} onClick={later}>Decide later</button>
      </div>
    </Modal>
  );
}

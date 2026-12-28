import type { StageMassOverride } from '../services/stageMassOverrides.js';
import { mountMotorCount } from '../tree/treeModel.js';
import type { IgnitionEvent, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { MotorMeta } from '../services/simReport.js';
import type { OrkDeployOverride, OrkMotorRef, OrkSeparationOverride } from '../services/orkFile.js';
import { cleanNoteControls, noteField, noteText } from '../services/noteField.js';
import { configuredMountMotorLabel } from '../services/motorLabels.js';

/** Complete parameter objects, not field patches (FC-SPEC decision 1). SI: m and s. */
export interface DeploymentTuple {
  deployEvent: string;
  deployAltitude: number;
  deployDelay: number;
}
export interface SeparationTuple {
  separationEvent: string;
  separationDelay: number;
  separationAltitude: number;
}
export interface IgnitionTuple { event: IgnitionEvent; delay: number }

/** Missing entry inherits the component default; a present entry owns the whole tuple. */
export interface FlightOverrides {
  deployments?: Record<string, DeploymentTuple>;
  separations?: Record<string, SeparationTuple>;
  ignitions?: Record<string, IgnitionTuple>;
}

/**
 * Recovery/separation defaults live on components; ignition defaults are keyed by
 * mount id here, independently of whether a motor is currently loaded. Root
 * metadata is not lowered to kernel components. Keep removed ids for undo.
 */
export interface FlightTree extends RocketTree {
  legacyPositionCheck?: { pending: string[]; provenance?: 'current' } | true;
  /** The source .ork had distinct conditions which a save replaces with shared settings. */
  distinctOrkLaunch?: true;
  ignitionDefaults?: Record<string, IgnitionTuple>;
  /** Reusable document metadata; parts retain their own flight densities. */
  documentMaterials?: DocumentMaterial[];
  /** Desktop's custom plot expressions, carried through a save and never calculated here. */
  documentExpressions?: DocumentExpression[];
  /** C-A9: design notes travel with the root, outside the physical component tree. */
  provenance?: DesignProvenance;
}

export interface DocumentMaterial {
  kind: 'bulk' | 'surface' | 'line';
  name: string;
  density: number;
  group?: string;
}

export interface DocumentExpression { name: string; symbol: string; unit: string; expression: string }

export interface DesignRevision { date: string; text: string }
export interface DesignProvenance {
  designer?: string;
  kitName?: string;
  kitManufacturer?: string;
  kitPartNumber?: string;
  comment?: string;
  /** Desktop OR's free-text revision is separate from the app's dated log. */
  revision?: string;
  designType?: string;
  revisions?: DesignRevision[];
}

/**
 * Strict post-migration type. SavedConfig remains the legacy/import boundary
 * until FC-2/FC-4 convert their partial maps. Nozzle and stage-mass maps keep
 * their existing Apply-time semantics (FC-SPEC decision 2), outside these layers.
 */
export type LayeredSavedConfig = Omit<SavedConfig, 'deployments' | 'separations'> & FlightOverrides;

/** Session schema payload; FC-4 will wire this into SessionState and autosave. */
export interface ConfigurationLayers {
  configLayers: 1;
  tree: FlightTree;
  savedConfigs: LayeredSavedConfig[];
  detachedOverrides: FlightOverrides;
}

/**
 * THE DESIGN'S DOMAIN TYPES — what a mount's motor and a stored flight
 * configuration ARE, apart from the component that happens to hold them.
 *
 * They lived in App.tsx until the 2026-09-22 audit (row 497), which made every
 * module that needed the shape of a motor import the whole application to get
 * it: 17 files besides main.tsx, all but one as an erased `import type`. The
 * one that was not, ConfigPanel, imported `savedConfigLabel` as a VALUE — a
 * real App ⇄ ConfigPanel import cycle one top-level use away from a TDZ error,
 * and the reason ConfigPanel's test spent 1.7 s collecting App's entire import
 * graph for 28 ms of tests.
 *
 * This module imports TYPES only, so nothing that reads it pulls a component,
 * the kernel or a service in at runtime.
 */

/** One mount's assigned motor (Release C: every mount can hold its own). */
export interface MountMotor {
  label: string;
  spec: MotorSpec;
  meta: MotorMeta;
  /**
   * When this motor ignites. Given a PROPELLANT-aware default at selection
   * time: a motor above the launch stage is electronics-timed (burnout + 1 s)
   * unless it burns black powder, which an ejection charge can light.
   * Everything else is AUTOMATIC. See App's assignMotor.
   */
  ignition: { event: IgnitionEvent; delay: number };
  /**
   * The rocket weighed ready to fly WITH this motor set in (kg, finite > 0).
   * PRESENT ONLY on the primary mount's record, and only after the user
   * committed a value (or a file / v0.116 session carried one). ABSENT
   * otherwise — never null, never undefined: dirtyState's fingerprint hashes
   * keys, so the key exists exactly when a value does. Cleared by DELETING
   * both keys. See services/hardwareMass.ts.
   */
  padMassKg?: number;
  /**
   * EITHER `motorSetIdentity(...)` of the assigned motor SET at the moment
   * the value was committed (at import: the configuration's own set),
   * OR the literal `LEGACY_PAD_MASS_KEY` ('legacy') for a value carried in
   * from v0.116/v0.117 that the app has not yet checked against the loaded
   * motor (App's legacy pad-mass reconcile decides it after the first build).
   * Present iff `padMassKg` is. A pad weight is a measurement of the whole
   * stack with every motor in, so the arithmetic refuses to apply it to a
   * different set (hardwareMass 'stale-set'). Delay, plugged and ignition are
   * excluded on purpose; cluster count is included.
   */
  padMassWeighedWith?: string;
  /**
   * The open's sentence for a motor a design file named and did not confirm —
   * another maker's than the file names, one of several equal matches, an
   * out-of-production guess (motorMatch.unconfirmedMatchNote). Carried on the
   * motor so that applying a flight configuration says it again (second review
   * of audit 2026-09-23): the open says it only for the configuration it
   * shows, and in 119 of the 1,070 corpus files (the owner's RockSim
   * collection, the tester uploads, the fixtures) such motors sit only in
   * configurations the open does not show. A motor loaded any other way has
   * none, so the sentence goes when the motor does.
   */
  openNote?: string;
  /** The file's explicit listed delay outside the motor's documented range. */
  fileCustomDelay?: number;
  /** A delay in the file's motor name that this motor is not sold with. The app chose 0 s. */
  fileUnsoldDelay?: number;
}

/**
 * One of the imported file's flight configurations, kept as a ready-to-apply
 * preset (Stage B). `mountMotors` stays the live working set every consumer
 * reads; applying a preset copies its motors in and marks it active.
 */
export interface SavedConfig {
  /** Sparse ignition tuples; legacy motor-record ignition is migration input only. */
  ignitions?: Record<string, IgnitionTuple>;
  /** Unresolved imported loadout: human-readable, with no component ids. Cleared by a motor assignment. */
  motorLoadoutRefusal?: string;
  /** Guide lengths stated by the RockSim simulations represented by this configuration. */
  statedGuides?: StatedGuide[];
  /** Per-stage mass/CG snapshots derived from each RASAero simulation. */
  stageMassOverrides?: Record<string, StageMassOverride>;
  /** Import-time cautions shown again when applying the RASAero configuration. */
  stageMassNotes?: string[];
  /** Producer codes parallel to stageMassNotes; absent on older sessions.
   * Keep both stored names for autosaves. They also hold configuration-specific RockSim import notes. */
  stageMassNoteKinds?: string[];
  /** File stage activeness by node id. Preserved for round trips and disclosed when ignored in simulation. */
  stageActiveness?: Record<string, boolean>;
  /** The .ork configid — stable through save, so desktop round-trips keep it. */
  id: string;
  /** null = unnamed in the file (the desktop shows its motor list instead). */
  name: string | null;
  isDefault: boolean;
  /** Matched motors keyed by mount node id; unmatched refs dropped out. */
  motors: Record<string, MountMotor>;
  /** Designations that couldn't be matched at import — reported when applied. */
  unmatched?: string[];
  /** Import-time loading failures by mount, repeated when this configuration is applied. */
  motorLoadNotes?: Record<string, string>;
  /**
   * The unmatched motor REFERENCES themselves, keyed by mount node id.
   *
   * `unmatched` above is display text; this is what the file said. Without it,
   * a motor the bundled database lacks (an EX load, a newly certified motor,
   * or any motor whose curve failed to download) was reduced to its
   * designation string at import, so pressing Save .ork wrote that
   * configuration with NO motor on the mount — and the original reference,
   * including the `<digest>` that is desktop's silent-match tier, was gone
   * from the user's only copy. `exportConfigs` re-emits these verbatim for
   * mounts that still have nothing matched.
   */
  unmatchedRefs?: Record<string, OrkMotorRef>;
  /**
   * This configuration's stage-separation settings, keyed by stage node id.
   * Separation is per-configuration in the .ork exactly as motors and recovery
   * are, so switching configurations has to carry it: without this, a design
   * that says "never separate" on the configuration you switch TO still flew
   * the configuration you OPENED with, and a 0 s motor delay tore the stages
   * apart at burnout.
   */
  separations?: Record<string, OrkSeparationOverride>;
  /**
   * This configuration's recovery-deployment settings as they were in the file,
   * keyed by recovery-device node id. Carried untouched so saving while another
   * configuration is open cannot rewrite this one's chute deployment.
   */
  deployments?: Record<string, OrkDeployOverride>;
  /**
   * This configuration's nozzle exit diameter per stage (metres, keyed by
   * stage node id; 0 = explicit OFF, null = automatic). A RASAero `<Simulation>` carries the nozzle of
   * the motor it flies, so it switches with the configuration exactly as the
   * motor does — see `OrkFlightConfig.nozzles`. Absent for .ork files.
   */
  nozzles?: Record<string, number | null>;
}

/** Name of a loaded mount with the number of physical copies. */
export function installedMotorLabel(label: string, count: number): string {
  const name = noteText(label ?? '').trim() || 'Unknown motor';
  return count > 1 ? `${count}× ${name}` : name;
}

/**
 * Display name for a working-set configuration. Same rule as the .ork picker's
 * `configLabel` (services/orkFile.ts) — a nameless configuration reads as its
 * motor set, never as a GUID — but SavedConfig's motors are already MATCHED
 * (`label`), with the ones we could not match moved aside into `unmatched`.
 * Both belong in the label, or a configuration whose only motor is unmatched
 * would read as "No motors".
 */
export function savedConfigLabel(c: SavedConfig, tree?: RocketTree,
  labelFor: (motor: MountMotor, id: string) => string = motor => configuredMountMotorLabel(motor),
  count: (id: string) => number = id => tree ? mountMotorCount(tree, id) : 1): string {
  if (c.name) return c.name;
  const refs = Object.entries(c.unmatchedRefs ?? {});
  const labels = [
    ...Object.entries(c.motors).map(([id, m]) => installedMotorLabel(labelFor(m, id), count(id))),
    ...(refs.length ? refs.map(([id, ref]) => {
      const name = cleanNoteControls(ref.designation ?? '').trim();
      const copies = count(id);
      return name && copies > 1 ? `${copies}× ${name}` : name;
    }) : c.unmatched ?? []),
  ].filter(Boolean);
  return labels.length ? `[${labels.join(', ')}]` : 'No motors';
}

/** Name the working configuration separately from the refusal recorded at import. */
export function loadoutRefusalMessage(config: SavedConfig | undefined, tree: RocketTree, count?: (id: string) => number): string | undefined {
  if (!config?.motorLoadoutRefusal) return undefined;
  return `Flight configuration “${noteField(savedConfigLabel(config, tree, undefined, count))}”. ${loadoutRefusalEvidence(config.motorLoadoutRefusal)}`;
}

export interface StatedGuide {
  simulation: number;
  lengthM: number | null;
  name?: string;
  originalFile?: true;
}

/** Older RockSim saves contain the same refusal with an undecorated simulation name. */
export function loadoutRefusalEvidence(refusal: string): string {
  return noteText(refusal).replace(/^(Launch refused for Simulation \d+ \(\u201c[^\u201d]+\u201d)\):/, '$1, name in the file):');
}

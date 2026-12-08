import { useRef, useState } from 'react';
import type { FlightTree, IgnitionTuple, MountMotor } from '../model/design.js';
import type { LaunchConditions } from '../services/launchConditions.js';
import type { LinkNote } from '../services/motorLinkOpen.js';
import type { LinkResultStamp } from '../services/motorLinkFlight.js';

export type PreparedLinkFlight = { mountId: string; notes: LinkNote[] };
export type PendingLinkFlight = PreparedLinkFlight & {
  gen: number;
  tree: FlightTree;
  motor: MountMotor;
  motorDelay: number;
  ignition: IgnitionTuple;
  previousTree: FlightTree;
  previousMotor: MountMotor | undefined;
  committed: boolean;
};

type MotorLinkNotes = LinkResultStamp & { launch: LaunchConditions; runId: string; notes: LinkNote[] };

export function useMotorLinkFlight() {
  const preparedFlights = useRef(new WeakMap<object, PreparedLinkFlight>());
  const pendingLinkFlight = useRef<PendingLinkFlight | null>(null);
  const [motorLinkNotes, setMotorLinkNotes] = useState<MotorLinkNotes | null>(null);

  const takeReadyLinkFlight = (gen: number, tree: FlightTree, motors: Record<string, MountMotor>,
      effectiveMotors: Record<string, MountMotor>, ready: boolean): PendingLinkFlight | undefined => {
    const pending = pendingLinkFlight.current;
    if (!pending) return;
    if (pending.gen !== gen) {
      pendingLinkFlight.current = null;
      return;
    }
    const currentMotor = motors[pending.mountId];
    const currentIgnition = effectiveMotors[pending.mountId]?.ignition;
    // Catalogue relabels replace records and metadata, but preserve the loaded spec.
    const sameMotor = currentMotor !== undefined
      && currentMotor.meta.motorId === pending.motor.meta.motorId
      && currentMotor.spec.ejectionDelay === pending.motorDelay
      && (currentMotor.meta.autoDelay === true) === (pending.motor.meta.autoDelay === true)
      && currentMotor.padMassKg === pending.motor.padMassKg
      && currentMotor.padMassWeighedWith === pending.motor.padMassWeighedWith
      && currentIgnition?.event === pending.ignition.event
      && currentIgnition?.delay === pending.ignition.delay
      && currentMotor.spec === pending.motor.spec;
    if (tree !== pending.tree || !sameMotor) {
      // A sync render can still carry either pre-import value.
      if (pending.committed || (tree !== pending.tree && tree !== pending.previousTree)
        || (!sameMotor && currentMotor !== pending.previousMotor)) {
        pendingLinkFlight.current = null;
      }
      return;
    }
    pending.committed = true;
    if (!ready) return;
    pendingLinkFlight.current = null;
    return pending;
  };

  return { preparedFlights, pendingLinkFlight, motorLinkNotes, setMotorLinkNotes, takeReadyLinkFlight };
}

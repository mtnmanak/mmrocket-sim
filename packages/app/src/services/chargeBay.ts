import type { ComponentNode, RocketTree } from '@online-openrocket/engine';

/** RECOVERY-CHARGES-1: the space one deployment charge has to fill, read from the design. */
export interface ChargeBay {
  /** Inner diameter (m); null when the design does not say. */
  boreM: number | null;
  /** Free length (m) between the parts that close the bay; null when it cannot be read. */
  lengthM: number | null;
  /** What closes each end, as shown to the user ("Nose cone", "Bulkhead"); null = nothing in the design does. */
  front: string | null;
  back: string | null;
  /** The nose cone that closes the front and is pushed off, when that is what the design shows. */
  nose: ComponentNode | null;
  /** One plain sentence for the user when a value is missing or doubtful. */
  note?: string;
}

/** `motorLengthM`: length of the motor loaded in a mount, or null when none is loaded. */
export function chargeBay(
  tree: RocketTree, device: ComponentNode, motorLengthM: (mountId: string) => number | null,
): ChargeBay {
  void tree; void device; void motorLengthM;
  return { boreM: null, lengthM: null, front: null, back: null, nose: null };
}

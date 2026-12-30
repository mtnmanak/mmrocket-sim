interface ReviewedTotal {
  motor: string;
  listedNs: number;
  evidence: string;
}

/** Raised with every change of the rule or an entry. */
export const CURVE_IMPULSE_POLICY: number;
export const HELD_TOTALS: Readonly<Partial<Record<string, ReviewedTotal>>>;
export const CONFIRMED_TOTALS: Readonly<Partial<Record<string, ReviewedTotal>>>;

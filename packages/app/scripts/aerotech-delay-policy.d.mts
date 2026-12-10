export const VERIFIED_FIXED_DELAY_SUFFIXES: Readonly<Record<string, Readonly<Record<string, string>>>>;

export const AEROTECH_DMS_ALIASES: Readonly<Record<string, string>>;
export const AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM: ReadonlySet<string>;

export const AEROTECH_DELAY_POLICY: Readonly<Record<string, {
  kind: 'fixed';
  soldDelays: readonly number[];
  plugged: boolean;
  pluggedName?: string;
  source: string;
  checked: string;
}>>;

export const VERIFIED_FIXED_DELAY_SUFFIXES: Readonly<Record<string, Readonly<Record<string, string>>>>;

export const AEROTECH_DMS_ALIASES: Readonly<Record<string, string>>;
export const AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM: ReadonlySet<string>;
export const AEROTECH_MATRIX_LOADABLES: ReadonlySet<string>;
export const AEROTECH_RMS_SHIPPED_DELAYS: ReadonlyMap<string, number>;
export const AEROTECH_RMS_SHIPPED_DELAY_SOURCE: string;
export const AEROTECH_PURCHASE_NAME_MODELS: ReadonlySet<string>;
export const AEROTECH_G80T_DELAY: {
  fixed: ReadonlyMap<number, string>;
  adjustableName: string;
  settings: readonly number[];
  source: string;
};
export const AEROTECH_ADJUSTABLE_DELAY_SETTINGS: Readonly<Record<string, {
  settings: readonly number[];
  source: string;
}>>;

export const AEROTECH_DELAY_POLICY: Readonly<Record<string, {
  kind: 'fixed';
  soldDelays: readonly number[];
  plugged: boolean;
  pluggedName?: string;
  source: string;
  checked: string;
}>>;
export const LEGACY_AEROTECH_DELAY_POLICY: typeof AEROTECH_DELAY_POLICY;
export const QUEST_FIXED_DELAY_POLICY: typeof AEROTECH_DELAY_POLICY;

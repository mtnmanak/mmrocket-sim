export const AEROTECH_DELAY_POLICY: Readonly<Record<string, {
  kind: 'fixed';
  soldDelays: readonly number[];
  plugged: boolean;
  pluggedName?: string;
  source: string;
  checked: string;
}>>;

import type { ComponentNode } from '@online-openrocket/engine';

/** File/catalogue presence; trustedBlanks proves desktop or a marked app save. */
export const ORK_PRESET_IMPORT_STATE = 'orkPresetImportState';
export const ORK_PRESET_KEPT_ATTRIBUTE = 'mmrsim-kept';

export function presetOverrideFields(type: ComponentNode['type']): readonly string[] {
  return type === 'parachute' ? ['cd', 'overrideMass']
    : type === 'railbutton' ? ['overrideCD', 'overrideMass'] : [];
}

export function presetImportState(node: ComponentNode): Record<string, boolean> | undefined {
  const raw = node[ORK_PRESET_IMPORT_STATE];
  const fields = presetOverrideFields(node.type);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !fields.length) return undefined;
  const record = raw as Record<string, unknown>;
  const hasProof = Object.hasOwn(record, 'trustedBlanks');
  if (Object.keys(record).length !== fields.length + (hasProof ? 1 : 0)
    || (hasProof && typeof record['trustedBlanks'] !== 'boolean')
    || !fields.every(key => Object.hasOwn(record, key) && typeof record[key] === 'boolean')) return undefined;
  return record as Record<string, boolean>;
}

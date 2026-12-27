const DISPLAY_ELEMENTS = new Set([
  'name', 'comment', 'designer', 'revision', 'kitname', 'designtype', 'mmrsimprovenance',
  'appearance', 'insideappearance', 'color', 'colour', 'decal', 'preset', 'linestyle',
  'simulations', 'simulation', 'conditions', 'docprefs', 'masscomponenttype',
  'mmrsim-tube-holes', 'conformal',
]);
const MATERIAL_ELEMENTS = new Set(['material', 'linematerial', 'filletmaterial']);
const TEXT_ELEMENTS = new Set(['designation', 'manufacturer', 'digest', 'overrideincludesmotor']);
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numberText = (value: string): string => {
  const s = value.trim();
  return NUMBER.test(s) && Number.isFinite(Number(s)) ? String(Number(s)) : value;
};

/** The app writer's .ork reduced to what flies: no names, colours, simulations or ids, numbers as numbers, configurations in a fixed order. */
export function canonicalOrk(xml: string): string {
  const rows = new Map<string, string[]>();
  let part = 0;

  // Scan only the app writer's XML. It uses double-quoted, escaped
  // attributes, escaped leaf text and indentation between children.
  const shared: string[] = [];
  let output = shared;
  let configDepth = -1;
  const parents: string[] = [];
  let excluded = 0;
  const body = xml.slice(xml.indexOf('?>') + 2);
  let end = 0;
  for (const token of body.matchAll(/<(\/)?([\w-]+)((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    if (token.index !== end) throw new Error('Unsupported .ork writer output');
    const [raw, closing, tag, attrs, selfClosing, leaf] = token;
    end += raw.length;
    if (tag === undefined) {
      if (excluded || !leaf || !leaf.trim()) continue;
      const parent = parents.at(-1);
      if (parent && MATERIAL_ELEMENTS.has(parent)) continue;
      if (parent === 'id') output.push(String(++part));
      else if (parent === 'motorloadoutrefusal') output.push('true');
      else if (parent) output.push(TEXT_ELEMENTS.has(parent) ? leaf : numberText(leaf));
      continue;
    }
    if (closing) {
      if (parents.pop() !== tag) throw new Error('Unbalanced .ork writer output');
      if (excluded) excluded--;
      else output.push(raw);
      if (parents.length === configDepth) {
        output = shared;
        configDepth = -1;
      }
      continue;
    }
    if (!selfClosing) parents.push(tag);
    if (excluded || DISPLAY_ELEMENTS.has(tag)) {
      if (!selfClosing) excluded++;
      continue;
    }
    const attributes: string[] = [];
    let config: string | undefined;
    for (const [, name, value] of attrs!.matchAll(/([\w-]+)="([^"]*)"/g)) {
      if (!name || value === undefined) continue;
      if (name === 'configid') { config = value; continue; }
      if ((tag === 'motorconfiguration' && name === 'default') || name === 'creator'
          || (MATERIAL_ELEMENTS.has(tag) && (name === 'group' || name === 'mmrsim-fillet-fallback'))) continue;
      attributes.push(` ${name}="${numberText(value)}"`);
    }
    attributes.sort();
    // Anchor each explicit config block in the shared XML, then sort whole rows.
    if (config !== undefined) {
      let row = rows.get(config);
      if (!row) { row = []; rows.set(config, row); }
      output = row;
      output.push(`@${shared.length}:`);
      configDepth = parents.length - 1;
    }
    output.push(`<${tag}${attributes.join('')}${selfClosing ? '/' : ''}>`);
  }
  if (end !== body.length || parents.length) throw new Error('Incomplete .ork writer output');
  return shared.join('') + JSON.stringify([...rows.values()].map(row => row.join('')).sort());
}

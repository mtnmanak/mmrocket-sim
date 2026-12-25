export function matcherBoosterEnabled(el, owner) {
  return el.tagName === 'SustainerEngine'
    || (owner?.querySelector(`:scope > ${el.tagName.replace('Engine', '').replace('Booster', 'IncludeBooster')}`)
      ?.textContent?.trim().toLowerCase() === 'true');
}

/** Reader/writer fallback names are sentinels, not motor manufacturers. */
export function namedMotorManufacturer(manufacturer: string | undefined): string | null {
  const maker = manufacturer?.trim();
  return maker && !/^(unknown|custom)$/i.test(maker) ? maker : null;
}

/** The EX badge identifies a library or file source when the maker is absent. */
export function displayNamedMotorManufacturer(manufacturer: string | undefined): string | null {
  const maker = namedMotorManufacturer(manufacturer);
  return maker?.toUpperCase() === 'EX' ? null : maker;
}

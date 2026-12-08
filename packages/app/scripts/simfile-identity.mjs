/** Fields the browser needs before it can use a published simulator file. */
export function hasSimFileIdentity(file) {
  return typeof file?.format === 'string' && typeof file.source === 'string'
    && (file.simfileId === undefined || typeof file.simfileId === 'string');
}

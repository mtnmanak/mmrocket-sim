/** Some IMEs report key code 229 on the key that ends composition. */
export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

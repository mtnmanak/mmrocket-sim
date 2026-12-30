import { expect, it } from 'vitest';
import { headlessNoteText } from './importApply.js';

it('BX26-22 gives the API time limit without naming a screen', () => {
  expect(headlessNoteText('Maximum flight time (1200 s, Launch conditions) stops the simulation even if the rocket is still in the air.'))
    .toBe('Maximum flight time (1200 s) stops the simulation even if the rocket is still in the air.');
});

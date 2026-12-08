import { Note } from './Note.js';

/** N004: the same surface advisory beside conditions on Motors and phone Fly. */
export function GroundWindNote({ id, advice }: { id: string; advice: string | null }) {
  return <div role="status" id={id} className={advice ? undefined : 'sr-only'}
    style={advice ? { gridColumn: '1 / -1' } : { position: 'absolute' }}>
    {advice && <Note tier="caution" as="p" className="comp-stats" style={{ margin: 0 }}>{advice}</Note>}
  </div>;
}

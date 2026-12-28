// @vitest-environment happy-dom
/**
 * A RockSim part the importer does not model is skipped AND named, never
 * dropped silently. Pinned before the importer's `case 'RingTail'` — a copy of
 * its `default` branch — was folded into that branch (audit 2026-09-22, Dead
 * code row 580), so the fold is shown to change nothing.
 */
import { describe, expect, it } from 'vitest';
import { importRkt } from './rocksimFile';
import { importOrk } from './orkFile';

const design = (attached: string) => `<RockSimDocument><DesignInformation><RocketDesign>
  <Name>Ignored parts</Name><StageCount>1</StageCount>
  <Stage3Parts>
    <BodyTube><Name>Body</Name><OD>41.6</OD><ID>40.5</ID><Len>300</Len>
      <AttachedParts>${attached}</AttachedParts>
    </BodyTube>
  </Stage3Parts><Stage2Parts/><Stage1Parts/>
</RocketDesign></DesignInformation></RockSimDocument>`;

describe('RockSim parts the importer does not model', () => {
  it('skips a RingTail, lists it as ignored, and says so in the notes', () => {
    const r = importRkt(design('<RingTail><Name>Ring</Name><OD>60</OD><ID>41.6</ID><Len>20</Len></RingTail>'));
    expect(r.ignored).toEqual(['RingTail']);
    expect(r.notes).toContain('Ignored unsupported RockSim components: RingTail. Their drag is not in the flight. Their weight counts only if a weight set for the whole stage includes it.');
    expect(r.tree.components[0]!.children![0]!.children ?? []).toEqual([]);
  });

  it('treats a tag it has never heard of the same way', () => {
    const r = importRkt(design('<RingTail><Name>Ring</Name></RingTail><Widget><Name>W</Name></Widget>'));
    expect(r.ignored).toEqual(['RingTail', 'Widget']);
    expect(r.notes).toContain('Ignored unsupported RockSim components: RingTail, Widget. Their drag is not in the flight. Their weight counts only if a weight set for the whole stage includes it.');
  });
});

describe('RKT-12-1 file version and omitted parts', () => {
  const withVersion = (version: string) => design('').replace('<RockSimDocument>', `<RockSimDocument>${version}`);
  it('draws one caution for a newer file version', () => {
    const opened = importRkt(withVersion('<FileVersion>5</FileVersion>'));
    expect(opened.newerFormat).toBe(true);
    expect(opened.noteTiers?.filter(note => note.kind === 'I01.rkt-version')).toEqual([{
      kind: 'I01.rkt-version', tier: 'caution',
      text: 'This file is from a newer version of RockSim (file version 5) than the app has been checked with (version 4, RockSim 11). Parts or settings that are new there can be missing here. Compare weight, balance and parts with RockSim before flying.',
    }]);
  });

  it.each(['', '<FileVersion/>', '<FileVersion>version?</FileVersion>', '<FileVersion>4</FileVersion>'])(
    'leaves supported or unreadable file versions quiet (%s)', version => {
      const opened = importRkt(withVersion(version));
      expect(opened.newerFormat).toBeUndefined();
      expect(opened.noteTiers?.some(note => note.kind === 'I01.rkt-version')).toBe(false);
    },
  );

  it.each([['<widget/>', 'widget'], ['<widget/><other/>', 'widget, other']])(
    'mentions missing weight and drag in a native file (%s)', (parts, names) => {
      const opened = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
        <bodytube><subcomponents>${parts}</subcomponents></bodytube>
        </subcomponents></stage></subcomponents></rocket></openrocket>`);
      expect(opened.noteTiers).toContainEqual(expect.objectContaining({
        kind: 'I03.ignored-components', tier: 'caution',
        text: `Ignored unsupported components: ${names}. Their drag is not in the flight. Their weight counts only if a weight set for the whole stage includes it.`,
      }));
    },
  );
});

/**
 * Tests for hook-runner.ts digest rendering
 * buildPolicyDigest and stripProformaInventory
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildPolicyDigest,
  DEFAULT_DIGEST_OPTIONS,
  DigestOptions,
  stripProformaInventory,
} from '../src/hook-runner.js';
import { buildSectionIndex, findTaggedSections } from '../src/indexer.js';
import { resolvePolicyInventory } from '../src/operations.js';
import { InventorySection, SectionNotation } from '../src/types.js';

function first<T>(items: T[]): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error('expected at least one item');
  }
  return item;
}

/** Digest lines are the text before the first blank line */
function digestLines(text: string): string[] {
  return (text.split('\n\n')[0] ?? '').split('\n');
}

function entry(id: string, content: string): InventorySection {
  const section: Pick<InventorySection, 'id' | 'content'> = { id, content };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fixture omits fields the function under test never reads
  return section as InventorySection;
}

describe('buildPolicyDigest', () => {
  const DIGEST_POLICY = `## {§D.1} [IMPORTANT] Core
Core rule applies always. Second sentence stays out.

### {§D.1.1} Child
Child body here.

## {§D.2} Plain
See §D.3 for more. Extra words.

### {§D.2.1} [IMPORTANT] Hidden gem
Gem text is vital.

## {§D.3} Third
Third body.
{§END}
`;

  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-policy-digest-'));
    fs.writeFileSync(path.join(tmpDir, 'policy-d.md'), DIGEST_POLICY);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function digestFor(refs: string[], options: Partial<DigestOptions> = {}) {
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-d.md')],
      baseDir: tmpDir,
    });
    const inventory = resolvePolicyInventory(refs, index, tmpDir);
    const tagged = findTaggedSections(
      inventory.map((section) => section.id),
      index
    );
    const digest = buildPolicyDigest(inventory, tagged.important, {
      ...DEFAULT_DIGEST_OPTIONS,
      ...options,
    });
    return { inventory, digest };
  }

  it('emits a tagged nested section with deeper children once in the full block', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'policy-d.md'),
      [
        '## {§D.1} Plain',
        'Plain intro.',
        '',
        '### {§D.1.1} [IMPORTANT] Tagged',
        'Tagged body.',
        '',
        '#### {§D.1.1.1} Grandchild',
        'Grandchild body.',
        '{§END}',
        '',
      ].join('\n')
    );

    const { digest } = digestFor(['§D.1']);

    const fullBlock = digest.text.split('\n\n').slice(1).join('\n\n');
    expect(fullBlock.split('Grandchild body.')).toHaveLength(2);
    expect(digest.full).toBe(1);
    expect(digestLines(digest.text).map((line) => line.split(/[ :]/)[0])).toEqual([
      '§D.1',
      '§D.1.1',
      '§D.1.1.1',
    ]);
  });

  it('detects important sections in CRLF policy files', () => {
    fs.writeFileSync(path.join(tmpDir, 'policy-d.md'), DIGEST_POLICY.replace(/\n/g, '\r\n'));

    const { digest } = digestFor(['§D.1']);

    expect(digestLines(digest.text)[0]).toContain('(full text below)');
    expect(digest.full).toBe(1);
  });

  it('lists every inventory id including a transitively referenced section', () => {
    const { inventory, digest } = digestFor(['§D.2']);
    const lineIds = digestLines(digest.text).map((line) => line.split(/[ :]/)[0]);

    expect(inventory.map((s) => s.id)).toContain('§D.3');
    for (const section of inventory) {
      expect(lineIds).toContain(section.id);
    }
    expect(digest.summarized).toBe(digestLines(digest.text).length);
  });

  it('puts the full text of a child referenced alone under a tagged parent in the full block', () => {
    const { digest } = digestFor(['§D.1.1']);

    const fullBlock = digest.text.split('\n\n').slice(1).join('\n\n');
    expect(fullBlock).toContain('### {§D.1.1} Child\nChild body here.');
    expect(digestLines(digest.text)[0]).toBe('§D.1.1 Child: Child body here. (full text below)');
  });

  it('puts the full text of a tagged nested child in an untagged entry in the full block', () => {
    const { digest } = digestFor(['§D.2']);

    const digestBlock = first(digest.text.split('\n\n'));
    const fullBlock = digest.text.slice(digestBlock.length + 2);
    expect(fullBlock.startsWith('### {§D.2.1} [IMPORTANT] Hidden gem\nGem text is vital.\n')).toBe(
      true
    );
    expect(fullBlock).not.toContain('Extra words');
    expect(digest.full).toBe(1);
    expect(digestBlock).toContain('§D.2.1 Hidden gem: Gem text is vital. (full text below)');
    expect(digestBlock).toContain('§D.2 Plain: See §D.3 for more.');
    expect(digestBlock).not.toContain('§D.2 Plain: See §D.3 for more. (full text');
  });

  it('places the digest block before the full block and marks important lines', () => {
    const { digest } = digestFor(['§D.1']);

    const lines = digestLines(digest.text);
    expect(lines[0]).toBe('§D.1 Core: Core rule applies always. (full text below)');
    expect(lines[1]).toBe('§D.1.1 Child: Child body here. (full text below)');
    expect(digest.text.indexOf('§D.1 Core')).toBeLessThan(digest.text.indexOf('## {§D.1}'));
    expect(digest.full).toBe(1);
  });

  it('renders titles only in minimal mode, keeping every id', () => {
    const { inventory, digest } = digestFor(['§D.2'], { minimal: true });

    const lines = digestLines(digest.text);
    for (const section of inventory) {
      expect(lines.some((line) => line.startsWith(section.id))).toBe(true);
    }
    expect(lines).toContain('§D.3 Third');
    expect(digest.text).not.toContain('Third body');
    expect(digestLines(digest.text)).toContain('§D.2.1 Hidden gem (full text below)');
  });

  it('keeps sentences when minimal is off, however long the digest', () => {
    const { digest } = digestFor(['§D.2']);

    expect(digest.text).toContain('Third body');
  });

  it('respects lineChars without cutting the id', () => {
    const { digest } = digestFor(['§D.3'], { lineChars: 12 });

    const line = first(digestLines(digest.text));
    expect(line.startsWith('§D.3 ')).toBe(true);
    expect(line.length).toBe(12);
  });

  it('never shows the tag in a digest line', () => {
    const { digest } = digestFor(['§D.1', '§D.2']);

    for (const line of digestLines(digest.text)) {
      expect(line).not.toContain('[IMPORTANT]');
    }
  });

  it('replaces the default statement with fetchInstructions', () => {
    const { digest } = digestFor(['§D.3'], {
      fetchInstructions: 'Ask the host.',
      configValue: 'c',
    });

    expect(digest.text.endsWith('\n\nAsk the host.')).toBe(true);
    expect(digest.text).not.toContain('policy-cli');
  });

  it('writes the default statement with the quoted config value', () => {
    const { digest } = digestFor(['§D.3'], { configValue: "/a b/it's.json" });

    expect(digest.text).toContain(
      "policy-cli fetch-policies --config '/a b/it'\\''s.json' §ID ..."
    );
  });

  it('throws when a file holding a requested id cannot be read', () => {
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-d.md')],
      baseDir: tmpDir,
    });
    fs.rmSync(path.join(tmpDir, 'policy-d.md'));

    expect(() => findTaggedSections(['§D.3'], index)).toThrow('Failed to read');
  });

  it('finds tagged ids through the file of an ancestor and ignores unrelated files', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'policy-e.md'),
      '## {§E.1} [IMPORTANT] Other\nBody.\n{§END}\n'
    );
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-d.md'), path.join(tmpDir, 'policy-e.md')],
      baseDir: tmpDir,
    });

    const tagged = findTaggedSections(['§D.1.1'], index);
    expect([...tagged.important].toSorted()).toEqual(['§D.1', '§D.2.1']);
    expect([...tagged.proforma]).toEqual([]);
    expect(findTaggedSections([], index).important.size).toBe(0);
  });

  it('honours options.depth for untagged nested headings', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'policy-g.md'),
      '## {§G.1} Top\nTop body.\n\n### {§G.1.1} Mid\nMid body.\n\n### {§G.1.2} Other\nOther body.\n{§END}\n'
    );
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-g.md')],
      baseDir: tmpDir,
    });
    const inventory = resolvePolicyInventory(['§G.1'], index, tmpDir);
    const at = (depth: number) =>
      digestLines(
        buildPolicyDigest(inventory, new Set(), {
          ...DEFAULT_DIGEST_OPTIONS,
          depth,
        }).text
      );

    expect(at(1)).toEqual(['§G.1 Top: Top body.']);
    expect(at(2)).toEqual([
      '§G.1 Top: Top body.',
      '§G.1.1 Mid: Mid body.',
      '§G.1.2 Other: Other body.',
    ]);
  });

  it('lists a tagged nested heading deeper than depth so the full block is never unlisted', () => {
    const { digest } = digestFor(['§D.2'], { depth: 1 });

    const digestBlock = first(digest.text.split('\n\n'));
    expect(digestBlock).toContain('§D.2.1 Hidden gem: Gem text is vital. (full text below)');
    expect(digest.text).toContain('### {§D.2.1} [IMPORTANT] Hidden gem\nGem text is vital.');
  });

  it('honours options.depth inside a tagged entry', () => {
    const { digest } = digestFor(['§D.1'], { depth: 1 });

    const digestBlock = first(digest.text.split('\n\n'));
    expect(digestLines(digestBlock)).toEqual([
      '§D.1 Core: Core rule applies always. (full text below)',
    ]);
    expect(digest.text).toContain('### {§D.1.1} Child\nChild body here.');
  });

  it('falls back to slicing a deep nested important heading the extractor cannot find', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'policy-h.md'),
      '## {§H.1} Top\nTop body.\n\n#### {§H.1.1} [IMPORTANT] Deep\nDeep body.\n{§END}\n'
    );
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-h.md')],
      baseDir: tmpDir,
    });
    const inventory = resolvePolicyInventory(['§H.1'], index, tmpDir);
    const digest = buildPolicyDigest(
      inventory,
      new Set(['§H.1.1' as SectionNotation]),
      DEFAULT_DIGEST_OPTIONS
    );

    expect(digest.text).not.toContain('\n\n\n');
    expect(digest.full).toBe(1);
    expect(digest.text).toContain('#### {§H.1.1} [IMPORTANT] Deep\nDeep body.');
    expect(digest.text).toContain('§H.1.1 Deep: Deep body. (full text below)');
  });

  it('keeps the body of a deeper child inside a tagged #### heading exactly once', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'policy-h.md'),
      [
        '## {§H.1} Top',
        'Top body.',
        '',
        '#### {§H.1.1.1} [IMPORTANT] Deep',
        'Deep body.',
        '',
        '##### {§H.1.1.1.1} Deeper',
        'Deeper body.',
        '',
        '{§END}',
        '',
      ].join('\n')
    );
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-h.md')],
      baseDir: tmpDir,
    });
    const inventory = resolvePolicyInventory(['§H.1'], index, tmpDir);
    const digest = buildPolicyDigest(
      inventory,
      new Set(['§H.1.1.1' as SectionNotation]),
      DEFAULT_DIGEST_OPTIONS
    );

    expect(digest.text.split('##### {§H.1.1.1.1} Deeper\nDeeper body.')).toHaveLength(2);
    expect(digest.text.split('#### {§H.1.1.1} [IMPORTANT] Deep\nDeep body.')).toHaveLength(2);
  });

  it('follows the line-format and first-sentence rules', () => {
    const body = [
      '## {§F.1} Multi',
      'First line of para',
      'continues here. Second sentence.',
      '',
      'Other paragraph.',
      '',
      '## {§F.2} Empty',
      '',
      '## {§F.3}',
      'Untitled sentence! More.',
      '',
      '## {§F.4} Skips',
      '### Plain heading',
      '---',
      '| a | b |',
      '```',
      'Fenced text.',
      '```',
      '> - quoted item ends? Yes',
      '',
      '## {§F.5} Stops',
      'Until next heading',
      '## {§F.6} Next',
      '* Bullet.',
      '{§END}',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(tmpDir, 'policy-f.md'), body);
    const index = buildSectionIndex({
      files: [path.join(tmpDir, 'policy-f.md')],
      baseDir: tmpDir,
    });
    const inventory = resolvePolicyInventory(
      ['§F.1', '§F.2', '§F.3', '§F.4', '§F.5', '§F.6'],
      index,
      tmpDir
    );
    const lines = digestLines(buildPolicyDigest(inventory, new Set(), DEFAULT_DIGEST_OPTIONS).text);

    expect(lines).toEqual([
      '§F.1 Multi: First line of para continues here.',
      '§F.2 Empty',
      '§F.3: Untitled sentence!',
      '§F.4 Skips: quoted item ends?',
      '§F.5 Stops: Until next heading',
      '§F.6 Next: Bullet.',
    ]);
  });

  it('returns empty text for an empty inventory', () => {
    const tagged = new Set<SectionNotation>();
    expect(buildPolicyDigest([], tagged, DEFAULT_DIGEST_OPTIONS).text).toBe('');
  });
});

describe('stripProformaInventory', () => {
  it('returns an equal inventory when there are no proforma tags', () => {
    const input = [entry('§S.1', '## {§S.1} A\nbody'), entry('§S.2', '## {§S.2} B\nbody')];

    expect(stripProformaInventory(input, new Set())).toEqual(input);
  });

  it('drops an entry whose id has a proforma ancestor outside its content', () => {
    const input = [entry('§S.1.1', '### {§S.1.1} Child\nbody'), entry('§S.2', '## {§S.2} B\nb')];

    const out = stripProformaInventory(input, new Set(['§S.1']));

    expect(out.map((e) => e.id)).toEqual(['§S.2']);
  });

  it('strips nested proforma spans and keeps the surrounding text', () => {
    const input = [
      entry('§S.1', '## {§S.1} A\nkeep\n### {§S.1.1} [PROFORMA] T\ndrop\n### {§S.1.2} U\nkeep2'),
    ];

    const out = stripProformaInventory(input, new Set(['§S.1.1']));

    expect(out[0]?.content).toBe('## {§S.1} A\nkeep\n### {§S.1.2} U\nkeep2');
  });

  it('keeps a proforma-looking heading inside a code fence', () => {
    const content = '## {§S.1} A\n```\n### {§S.1.1} [PROFORMA] T\nfenced\n```\nafter';

    const out = stripProformaInventory([entry('§S.1', content)], new Set(['§S.1.1']));

    expect(out[0]?.content).toBe(content);
  });

  it('preserves CRLF line endings in kept text', () => {
    const content =
      '## {§S.1} A\r\nkeep\r\n### {§S.1.1} [PROFORMA] T\r\ndrop\r\n### {§S.1.2} U\r\nkeep2';

    const out = stripProformaInventory([entry('§S.1', content)], new Set(['§S.1.1']));

    expect(out[0]?.content).toBe('## {§S.1} A\r\nkeep\r\n### {§S.1.2} U\r\nkeep2');
  });
});

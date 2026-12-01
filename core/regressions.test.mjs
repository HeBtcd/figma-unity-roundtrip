import test from 'node:test';
import { dispatch } from '../shell/cli.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fold } from '../backend/unity/ids.mjs';
import { parseUnityYaml, unityRefs } from '../backend/unity/yaml.mjs';
import { resolve as resolveCells } from '../backend/unity/cells.mjs';
import { valueOf } from '../backend/unity/value.mjs';
import { parseGid } from '../backend/unity/unityfile.mjs';

const HEX_A = '1'.repeat(32);
const HEX_B = '2'.repeat(32);


// What the CLI answers for one request: each node's counterpart (tree) and the writes sync lands
// on it (the editor's object round is not needed: every target here is a prefab file object).
const answersFor = req => {
  const sync = dispatch({ command: 'sync', ...req });
  assert.equal(sync.ok, true, sync.error);
  const tree = dispatch({ command: 'tree', doc: 0, ...req });
  assert.equal(tree.ok, true, tree.error);
  const nodes = new Map(tree.nodes.map(n => [n.id, n]));
  return { sync, unityOf: id => nodes.get(id)?.unity ?? null, leavesAt: id => sync.leaves.filter(l => l.at === nodes.get(id)?.key) };
};

test('REGRESSION yaml.block_seq_item_dropped: block sequence items written as -\\n  key: val parse intact', () => {
  const yaml = [
    '--- !u!1001 &555',
    'PrefabInstance:',
    '  m_SourcePrefab: {fileID: 100100000, guid: 22222222222222222222222222222222, type: 3}',
    '  m_Modification:',
    '    m_Modifications:',
    '      -',
    '        target: {fileID: 890, guid: 22222222222222222222222222222222, type: 3}',
    '        propertyPath: m_text',
    '        value: "true"',
    '      -',
    '        target: {fileID: 891, guid: 22222222222222222222222222222222, type: 3}',
    '        propertyPath: m_Name',
    '        value: Ok',
    '  m_EmptySeq:',
    '    -',
    '    - tail',
  ].join('\n');
  const [doc] = parseUnityYaml(yaml);
  const mods = doc.members.m_Modification.m_Modifications;
  assert.equal(mods.length, 2);
  assert.deepEqual(unityRefs(mods[0]), {
    target: { $ref: '890', guid: HEX_B, type: 3 },
    propertyPath: 'm_text',
    value: 'true',
  });
  assert.equal(mods[1].propertyPath, 'm_Name');
  assert.equal(mods[1].value, 'Ok');
  assert.deepEqual(doc.members.m_EmptySeq, ['', 'tail']);
});

test('REGRESSION yaml.flow_escaped_quote_split: flow splitter preserves escaped quotes and doubled single quotes', () => {
  const yaml = [
    '--- !u!1 &100',
    'GameObject:',
    '  m_FlowRef: {fileID: 10, name: "a\\"b,c", path: "dir\\\\file,1", note: \'it\'\'s, ok\', type: 3}',
  ].join('\n');
  const [doc] = parseUnityYaml(yaml);
  assert.deepEqual(doc.members.m_FlowRef, {
    fileID: '10',
    name: 'a"b,c',
    path: 'dir\\file,1',
    note: "it's, ok",
    type: 3,
  });
});

test('REGRESSION yaml.boolean_scalar_as_string: YAML boolean literals parse as booleans while quoted strings stay strings', () => {
  const yaml = [
    '--- !u!1 &100',
    'GameObject:',
    '  b1: true',
    '  b2: True',
    '  b3: TRUE',
    '  b4: false',
    '  b5: False',
    '  b6: FALSE',
    '  s1: "true"',
    '  s2: \'false\'',
  ].join('\n');
  const [doc] = parseUnityYaml(yaml);
  assert.equal(doc.members.b1, true);
  assert.equal(doc.members.b2, true);
  assert.equal(doc.members.b3, true);
  assert.equal(doc.members.b4, false);
  assert.equal(doc.members.b5, false);
  assert.equal(doc.members.b6, false);
  assert.equal(doc.members.s1, 'true');
  assert.equal(doc.members.s2, 'false');
});

test('REGRESSION yaml.multiline_quoted_string_truncated: parseMap folds multi-line quoted scalars until closing quote', () => {
  const yaml = [
    '--- !u!114 &890',
    'MonoBehaviour:',
    '  m_text: "hello',
    '    world"',
    '  m_single: \'line1',
    '    line2\'',
    '  m_next: 42',
  ].join('\n');
  const [doc] = parseUnityYaml(yaml);
  assert.equal(doc.members.m_text, 'hello world');
  assert.equal(doc.members.m_single, 'line1 line2');
  assert.equal(doc.members.m_next, 42);
});

test('REGRESSION value.closed_enum_unhandled_crash: closed enums return miss() instead of throwing', () => {
  assert.deepEqual(valueOf('align.h', 'BOGUS_ALIGN', {}), { missing: 'textAlignHorizontal BOGUS_ALIGN' });
  assert.deepEqual(valueOf('align.v', 'BOGUS_V', {}), { missing: 'textAlignVertical BOGUS_V' });
  assert.deepEqual(valueOf('autoresize', 'BOGUS_RESIZE', {}), { missing: 'textAutoResize BOGUS_RESIZE' });
  assert.deepEqual(valueOf('align.h', 'CENTER', {}), { v: 'CENTER' });
});

test('REGRESSION cells.array_conflict_splice_shift: clearing conflicted array slot preserves higher indices', () => {
  const res = resolveCells([
    { layer: 0, path: 'm_Children.Array.data[0]', v: { $ref: '10' } },
    { layer: 0, path: 'm_Children.Array.data[1]', v: { $ref: '20' } },
    { layer: 0, path: 'm_Children.Array.data[0]', v: { $ref: '99' } },
  ]);
  assert.deepEqual(res.conflicts, ['m_Children.Array.data[0]']);
  assert.equal(res.tree.m_Children[0], undefined);
  assert.deepEqual(res.tree.m_Children[1], { $ref: '20' });
});

test('REGRESSION unityfile.negative_fileid_rejected: parseGid accepts signed negative fileID and prefab IDs', () => {
  assert.deepEqual(parseGid(`GlobalObjectId_V1-1-${HEX_A}--123456-0`), {
    type: '1', guid: HEX_A, object: '-123456', prefab: '0',
  });
  assert.deepEqual(parseGid(`GlobalObjectId_V1-1-${HEX_A}--100--200`), {
    type: '1', guid: HEX_A, object: '-100', prefab: '-200',
  });
});

test('REGRESSION kernel.member_property_correspond: explicit component member property rules fold source component GID without leaking layout type fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-member-prop-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const srcGuid = HEX_A;
    const hostGuid = HEX_B;
    const tmpScriptGuid = 'f4688fdb7df04437aeb418b961361dc5';

    const srcPrefab = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &1021', 'GameObject:', '  m_Name: BtnSrc', '  m_Component:', '  - component: {fileID: 1022}',
      '--- !u!224 &1022', 'RectTransform:', '  m_GameObject: {fileID: 1021}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 2711}',
      '--- !u!1 &2710', 'GameObject:', '  m_Name: UnityRenamedLabel', '  m_Component:', '  - component: {fileID: 2711}', '  - component: {fileID: 1818}',
      '--- !u!224 &2711', 'RectTransform:', '  m_GameObject: {fileID: 2710}', '  m_Father: {fileID: 1022}', '  m_Children: []',
      '--- !u!114 &1818', 'MonoBehaviour:', '  m_GameObject: {fileID: 2710}',
      `  m_Script: {fileID: 11500000, guid: ${tmpScriptGuid}, type: 3}`,
      '  m_text: DefaultLabel',
    ].join('\n');

    const hostPrefab = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &500', 'GameObject:', '  m_Name: ScreenRoot', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}',
      '--- !u!1001 &555', 'PrefabInstance:',
      `  m_SourcePrefab: {fileID: 100100000, guid: ${srcGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &556 stripped', 'RectTransform:',
      `  m_CorrespondingSourceObject: {fileID: 1022, guid: ${srcGuid}, type: 3}`,
      '  m_PrefabInstance: {fileID: 555}',
    ].join('\n');

    fs.writeFileSync(path.join(proj, 'Assets', 'BtnSrc.prefab'), `${srcPrefab}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnSrc.prefab.meta'), `fileFormatVersion: 2\nguid: ${srcGuid}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab'), `${hostPrefab}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${hostGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'DOC1' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page 1',
            children: [{
              id: '10:0', type: 'FRAME', name: 'ScreenRoot',
              children: [{
                id: '10:1', type: 'INSTANCE', name: '按钮', componentId: '20:0',
                children: [{
                  id: 'I10:1;3:1', type: 'TEXT', name: '文字说明',
                  textData: { characters: '确定' },
                  size: { x: 120, y: 40 },
                  children: [],
                }],
              }],
            }],
          },
          {
            id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
            children: [{
              id: '20:0', type: 'COMPONENT', name: '按钮', componentKey: 'btn_key',
              children: [{ id: '3:1', type: 'TEXT', name: '文字说明', textData: { characters: '默认' }, children: [] }],
            }],
          },
        ],
      },
      components: { '20:0': { key: 'btn_key', name: '按钮', remote: true } },
    }));

    const instRootAnchor = `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1021'])}-0`;
    const { sync, unityOf, leavesAt } = answersFor({
      project: proj, work, docs: [docPath], refresh: true,
      made: [instRootAnchor],
      pairs: [
        [
          ['DOC1;10:1', '', instRootAnchor, ''],
          ['btn_key', '', `GlobalObjectId_V1-1-${srcGuid}-1021-0`, ''],
          ['btn_key/3:1', 'textData.characters', `GlobalObjectId_V1-1-${srcGuid}-1818-0`, 'm_text'],
        ],
        [
          ['TEXT', 'size.x', 'type:224', 'm_SizeDelta.x'],
          ['TEXT', 'textData.characters', `type:114:${tmpScriptGuid}`, 'm_text'],
        ],
      ],
    });

    // Nothing pairs the label's master (a field row is not a pair row), so nothing is guessed from
    // names: the label has no counterpart, is reported underived, and its writes wait for add (Ax4).
    assert.equal(unityOf('I10:1;3:1'), null, 'renamed label node has no structural GameObject counterpart');
    assert.deepEqual(sync.faults.filter(x => x.source === 'DOC1;10:1;3:1').map(x => x.kind).sort(), ['awaits-create', 'underived']);
    assert.deepEqual(leavesAt('I10:1;3:1'), [], 'a write landed on a guessed counterpart');
    assert.ok(!sync.leaves.some(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x'), 'TEXT placement rule does not leak into PrefabInstance child');

    // Once a row pairs the member (its Unity object may be named anything), the member's field row
    // folds the source component into the instance.
    const paired = answersFor({
      project: proj, work, docs: [docPath], made: [instRootAnchor],
      pairs: [
        [
          ['DOC1;10:1', '', instRootAnchor, ''],
          ['btn_key', '', `GlobalObjectId_V1-1-${srcGuid}-1021-0`, ''],
          ['btn_key/3:1', '', `GlobalObjectId_V1-1-${srcGuid}-2710-0`, ''],
          ['btn_key/3:1', 'textData.characters', `GlobalObjectId_V1-1-${srcGuid}-1818-0`, 'm_text'],
        ],
        [
          ['TEXT', 'size.x', 'type:224', 'm_SizeDelta.x'],
          ['TEXT', 'textData.characters', `type:114:${tmpScriptGuid}`, 'm_text'],
        ],
      ],
    });
    assert.equal(paired.unityOf('I10:1;3:1'), `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '2710'])}-0`);
    const comp = paired.leavesAt('I10:1;3:1').filter(l => l.declared[0] === 'btn_key/3:1' && l.declared[3] === 'm_text');
    assert.deepEqual(comp.map(l => [l.pair[2], l.value]), [[`GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1818'])}-0`, { characters: '确定', runs: [] }]]);
    assert.ok(!paired.sync.leaves.some(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x'), 'TEXT placement rule leaked into a PrefabInstance child');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The member is paired by an explicit component-member row: pairing by terminal name (structuralIn)
// was removed by owner decision, so names alone never pair (duplicate or not).
// The Figma component wraps its label in a frame the prefab lacks. Owner decision (AGENTS.md,
// hierarchy mismatch): the wrapper is underived and its members are not re-attached to an ancestor
// (no elide rule), so nothing is written into the instance on a guess. Content-only writes into
// generated instance members are pinned by the GUARD SPEC I-K1 property and core/unity-sync.test.mjs.
test('REGRESSION kernel.prefab_member_content_domain: a wrapper the prefab lacks is not elided; no layout/image leak on the instance; duplicate names are not guessed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-prefab-member-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const srcGuid = HEX_A;
    const dupSrcGuid = '3'.repeat(32);
    const hostGuid = HEX_B;
    const tmpScriptGuid = 'f4688fdb7df04437aeb418b961361dc5';
    const imgScriptGuid = 'fe87c0e1cc204ed48ad3b37840f39efc';

    const srcPrefab = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &1021', 'GameObject:', '  m_Name: BtnSrc', '  m_Component:', '  - component: {fileID: 1022}',
      '--- !u!224 &1022', 'RectTransform:', '  m_GameObject: {fileID: 1021}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 2711}', '  - {fileID: 2811}',
      '--- !u!1 &2710', 'GameObject:', '  m_Name: 文字说明', '  m_Component:', '  - component: {fileID: 2711}', '  - component: {fileID: 1818}',
      '--- !u!224 &2711', 'RectTransform:', '  m_GameObject: {fileID: 2710}', '  m_Father: {fileID: 1022}', '  m_Children: []',
      '--- !u!114 &1818', 'MonoBehaviour:', '  m_GameObject: {fileID: 2710}',
      `  m_Script: {fileID: 11500000, guid: ${tmpScriptGuid}, type: 3}`,
      '  m_text: DefaultLabel',
      '--- !u!1 &2810', 'GameObject:', '  m_Name: 按钮说明', '  m_Component:', '  - component: {fileID: 2811}', '  - component: {fileID: 2812}',
      '--- !u!224 &2811', 'RectTransform:', '  m_GameObject: {fileID: 2810}', '  m_Father: {fileID: 1022}', '  m_Children: []',
      '--- !u!114 &2812', 'MonoBehaviour:', '  m_GameObject: {fileID: 2810}',
      `  m_Script: {fileID: 11500000, guid: ${imgScriptGuid}, type: 3}`,
    ].join('\n');

    const dupSrcPrefab = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &1021', 'GameObject:', '  m_Name: DupBtn', '  m_Component:', '  - component: {fileID: 1022}',
      '--- !u!224 &1022', 'RectTransform:', '  m_GameObject: {fileID: 1021}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 2711}', '  - {fileID: 2721}',
      '--- !u!1 &2710', 'GameObject:', '  m_Name: 文字说明', '  m_Component:', '  - component: {fileID: 2711}', '  - component: {fileID: 1818}',
      '--- !u!224 &2711', 'RectTransform:', '  m_GameObject: {fileID: 2710}', '  m_Father: {fileID: 1022}', '  m_Children: []',
      '--- !u!114 &1818', 'MonoBehaviour:', '  m_GameObject: {fileID: 2710}',
      `  m_Script: {fileID: 11500000, guid: ${tmpScriptGuid}, type: 3}`,
      '--- !u!1 &2720', 'GameObject:', '  m_Name: 文字说明', '  m_Component:', '  - component: {fileID: 2721}', '  - component: {fileID: 1828}',
      '--- !u!224 &2721', 'RectTransform:', '  m_GameObject: {fileID: 2720}', '  m_Father: {fileID: 1022}', '  m_Children: []',
      '--- !u!114 &1828', 'MonoBehaviour:', '  m_GameObject: {fileID: 2720}',
      `  m_Script: {fileID: 11500000, guid: ${tmpScriptGuid}, type: 3}`,
    ].join('\n');

    const hostPrefab = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &500', 'GameObject:', '  m_Name: ScreenRoot', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}', '  - {fileID: 667}',
      '--- !u!1001 &555', 'PrefabInstance:',
      `  m_SourcePrefab: {fileID: 100100000, guid: ${srcGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &556 stripped', 'RectTransform:',
      `  m_CorrespondingSourceObject: {fileID: 1022, guid: ${srcGuid}, type: 3}`,
      '  m_PrefabInstance: {fileID: 555}',
      '--- !u!1001 &666', 'PrefabInstance:',
      `  m_SourcePrefab: {fileID: 100100000, guid: ${dupSrcGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &667 stripped', 'RectTransform:',
      `  m_CorrespondingSourceObject: {fileID: 1022, guid: ${dupSrcGuid}, type: 3}`,
      '  m_PrefabInstance: {fileID: 666}',
    ].join('\n');

    fs.writeFileSync(path.join(proj, 'Assets', 'BtnSrc.prefab'), `${srcPrefab}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnSrc.prefab.meta'), `fileFormatVersion: 2\nguid: ${srcGuid}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'DupBtn.prefab'), `${dupSrcPrefab}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'DupBtn.prefab.meta'), `fileFormatVersion: 2\nguid: ${dupSrcGuid}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab'), `${hostPrefab}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${hostGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'DOC1' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page 1',
            children: [{
              id: '10:0', type: 'FRAME', name: 'ScreenRoot',
              children: [
                {
                  id: '10:1', type: 'INSTANCE', name: '按钮', componentId: '20:0',
                  fillPaints: [{ type: 'SOLID', color: { r: 0, g: 1, b: 0, a: 1 } }],
                  size: { x: 200, y: 60 },
                  children: [{
                    id: 'I10:1;3:0', type: 'FRAME', name: '按钮说明',
                    fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
                    size: { x: 100, y: 40 },
                    children: [{
                      id: 'I10:1;3:1', type: 'TEXT', name: '文字说明',
                      textData: { characters: 'VISUAL TO PREFAB' },
                      fontSize: 42,
                      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
                      size: { x: 100, y: 30 },
                      children: [],
                    }],
                  }],
                },
                {
                  id: '10:2', type: 'INSTANCE', name: '重名按钮', componentId: '21:0',
                  children: [{
                    id: 'I10:2;4:0', type: 'FRAME', name: '容器',
                    children: [{
                      id: 'I10:2;4:1', type: 'TEXT', name: '文字说明',
                      textData: { characters: '重名不猜' },
                      children: [],
                    }],
                  }],
                },
              ],
            }],
          },
          {
            id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
            children: [
              {
                id: '20:0', type: 'COMPONENT', name: '按钮', componentKey: 'btn_key_unpaired_text',
                children: [{
                  id: '3:0', type: 'FRAME', name: '按钮说明',
                  children: [{ id: '3:1', type: 'TEXT', name: '文字说明', textData: { characters: '默认' }, children: [] }],
                }],
              },
              {
                id: '21:0', type: 'COMPONENT', name: '重名按钮', componentKey: 'btn_key_dup',
                children: [{
                  id: '4:0', type: 'FRAME', name: '容器',
                  children: [{ id: '4:1', type: 'TEXT', name: '文字说明', textData: { characters: '默认' }, children: [] }],
                }],
              },
            ],
          },
        ],
      },
      components: {
        '20:0': { key: 'btn_key_unpaired_text', name: '按钮', remote: true },
        '21:0': { key: 'btn_key_dup', name: '重名按钮', remote: true },
      },
    }));

    const instRootAnchor = `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1021'])}-0`;
    const dupRootAnchor = `GlobalObjectId_V1-1-${hostGuid}-${fold(['666', '1021'])}-0`;
    const defaultRules = [
      ...JSON.parse(fs.readFileSync(new URL('../unity/Templates/default.json', import.meta.url), 'utf8')).pairs,
      ['INSTANCE', 'fillPaints', `type:114:${imgScriptGuid}`, 'm_Color'],
    ];
    const { sync, unityOf, leavesAt } = answersFor({
      project: proj, work, docs: [docPath], refresh: true,
      made: [instRootAnchor, dupRootAnchor],
      pairs: [
        [
          ['DOC1;10:1', '', instRootAnchor, ''],
          ['DOC1;10:2', '', dupRootAnchor, ''],
          ['btn_key_unpaired_text', '', `GlobalObjectId_V1-1-${srcGuid}-1021-0`, ''],
          ['btn_key_dup', '', `GlobalObjectId_V1-1-${dupSrcGuid}-1021-0`, ''],
          ['btn_key_unpaired_text/3:1', '', `GlobalObjectId_V1-1-${srcGuid}-2710-0`, ''],
        ],
        defaultRules,
      ],
    });

    assert.equal(unityOf('I10:1;3:0'), null, 'the wrapper the prefab lacks was paired');
    assert.equal(unityOf('I10:1;3:1'), null, 'the label was re-attached past its unpaired wrapper (elided)');
    assert.ok(sync.faults.some(x => x.kind === 'underived' && x.source === 'DOC1;10:1;3:0'), 'the hierarchy mismatch was not reported');
    assert.equal(unityOf('I10:2;4:1'), null, 'duplicate child names under wrapper-skipped PrefabInstance return null instead of guessing');

    const rootLeaves = leavesAt('10:1');
    assert.ok(rootLeaves.some(l => l.declared[1] === 'size.x' && l.pair[2] === `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1022'])}-0`));
    assert.equal(rootLeaves.some(l => l.declared[1] === 'fillPaints'), false, 'INSTANCE fillPaints structure rule is gated off on PrefabInstance root');

    assert.deepEqual(leavesAt('I10:1;3:1'), [], 'a write landed in the instance on a guessed counterpart');

    const wrapperLeaves = leavesAt('I10:1;3:0');
    assert.deepEqual(wrapperLeaves, [], 'FRAME layout/fill rules from default.json do not leak into PrefabInstance children');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

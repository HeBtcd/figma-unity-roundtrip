import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { contextOf, corr, landings } from './kernel.mjs';
import { fold } from './compiler/ids.mjs';
import { parseUnityYaml, unityRefs } from './compiler/yaml.mjs';
import { resolve as resolveCells } from './compiler/cells.mjs';
import { valueOf } from './value.mjs';
import { parseGid } from './unityfile.mjs';

const HEX_A = '1'.repeat(32);
const HEX_B = '2'.repeat(32);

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

test('REGRESSION kernel.structural_in: resolves 25+ level nested nodes and respects intermediate parent path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-reg-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const depth = 26;
    let figCur = {
      id: '50:0', type: 'COMPONENT', name: 'DeepComp', componentKey: 'deep_comp_key',
      visible: true, size: { x: 100, y: 100 }, transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      children: [],
    };
    const compDeep = figCur;
    const deepLines = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
    for (let i = 0; i <= depth; i++) {
      if (i > 0) {
        const kid = { id: `50:${i}`, type: i === depth ? 'TEXT' : 'FRAME', name: i === depth ? 'DeepLeaf' : `L${i}`, children: [] };
        figCur.children.push(kid);
        figCur = kid;
      }
      const goId = 1000 + i * 2;
      const rtId = 1001 + i * 2;
      const name = i === 0 ? 'DeepComp' : i === depth ? 'DeepLeaf' : `L${i}`;
      const father = i === 0 ? 0 : 1001 + (i - 1) * 2;
      const childLine = i < depth ? `  m_Children:\n  - {fileID: ${1001 + (i + 1) * 2}}` : '  m_Children: []';
      deepLines.push(
        `--- !u!1 &${goId}`,
        'GameObject:',
        `  m_Name: ${name}`,
        '  m_Component:',
        `  - component: {fileID: ${rtId}}`,
        `--- !u!224 &${rtId}`,
        'RectTransform:',
        `  m_GameObject: {fileID: ${goId}}`,
        `  m_Father: {fileID: ${father}}`,
        childLine,
      );
    }
    fs.writeFileSync(path.join(proj, 'Assets', 'Deep.prefab'), `${deepLines.join('\n')}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Deep.prefab.meta'), `fileFormatVersion: 2\nguid: ${HEX_A}\n`);

    const dupLines = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: DupRoot', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 201}', '  - {fileID: 301}',
      '--- !u!1 &200', 'GameObject:', '  m_Name: BranchA', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 101}', '  m_Children: []',
      '--- !u!1 &300', 'GameObject:', '  m_Name: BranchB', '  m_Component:', '  - component: {fileID: 301}',
      '--- !u!224 &301', 'RectTransform:', '  m_GameObject: {fileID: 300}', '  m_Father: {fileID: 101}', '  m_Children:', '  - {fileID: 401}',
      '--- !u!1 &400', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 401}',
      '--- !u!224 &401', 'RectTransform:', '  m_GameObject: {fileID: 400}', '  m_Father: {fileID: 301}', '  m_Children: []',
    ];
    fs.writeFileSync(path.join(proj, 'Assets', 'Dup.prefab'), `${dupLines.join('\n')}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'Dup.prefab.meta'), `fileFormatVersion: 2\nguid: ${HEX_B}\n`);

    const compDup = {
      id: '60:0', type: 'COMPONENT', name: 'DupComp', componentKey: 'dup_comp_key',
      children: [
        { id: '60:1', type: 'FRAME', name: 'BranchA', children: [{ id: '60:2', type: 'TEXT', name: 'Label', children: [] }] },
        { id: '60:3', type: 'FRAME', name: 'BranchB', children: [{ id: '60:4', type: 'TEXT', name: 'Label', children: [] }] },
      ],
    };
    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'REG1' },
      document: { id: '0:0', type: 'DOCUMENT', name: 'Reg', children: [{ id: '0:1', type: 'CANVAS', name: 'P1', children: [compDeep, compDup] }] },
      components: { '50:0': { key: 'deep_comp_key', name: 'DeepComp' }, '60:0': { key: 'dup_comp_key', name: 'DupComp' } },
    }));

    const ctx = contextOf({
      project: proj, work, docs: [docPath], refresh: true,
      pairs: [
        ['deep_comp_key', '', `GlobalObjectId_V1-1-${HEX_A}-1000-0`, ''],
        ['dup_comp_key', '', `GlobalObjectId_V1-1-${HEX_B}-100-0`, ''],
      ],
    });
    const session = ctx.ws.sessions[0];
    assert.equal(corr(ctx, session.index.byId.get(`50:${depth}`))?.unity, `GlobalObjectId_V1-1-${HEX_A}-${1000 + depth * 2}-0`);
    assert.equal(corr(ctx, session.index.byId.get('60:2')), null);
    assert.equal(corr(ctx, session.index.byId.get('60:4'))?.unity, `GlobalObjectId_V1-1-${HEX_B}-400-0`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
    const ctx = contextOf({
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

    const session = ctx.ws.sessions[0];
    const labelEntry = session.index.byId.get('I10:1;3:1');
    assert.ok(labelEntry, 'expanded instance label node exists');
    assert.equal(corr(ctx, labelEntry), null, 'renamed label node has no structural GameObject counterpart');

    const ls = landings(ctx, labelEntry);
    const compLanding = ls.find(l => l.declared[0] === 'btn_key/3:1' && l.declared[3] === 'm_text');
    assert.equal(compLanding?.pair?.[2], `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1818'])}-0`);
    assert.deepEqual(compLanding?.value, { characters: '确定', runs: [] });

    const sizeLanding = ls.find(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x');
    assert.equal(sizeLanding?.value, undefined, 'TEXT placement rule does not leak into PrefabInstance child');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION kernel.prefab_member_content_domain: native TEXT content penetrates nested PrefabInstance without leaking layout/image or guessing duplicate names', () => {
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
    const ctx = contextOf({
      project: proj, work, docs: [docPath], refresh: true,
      made: [instRootAnchor, dupRootAnchor],
      pairs: [
        [
          ['DOC1;10:1', '', instRootAnchor, ''],
          ['DOC1;10:2', '', dupRootAnchor, ''],
          ['btn_key_unpaired_text', '', `GlobalObjectId_V1-1-${srcGuid}-1021-0`, ''],
          ['btn_key_dup', '', `GlobalObjectId_V1-1-${dupSrcGuid}-1021-0`, ''],
        ],
        defaultRules,
      ],
    });

    const session = ctx.ws.sessions[0];
    const rootEntry = session.index.byId.get('10:1');
    const wrapperEntry = session.index.byId.get('I10:1;3:0');
    const labelEntry = session.index.byId.get('I10:1;3:1');
    const dupLabelEntry = session.index.byId.get('I10:2;4:1');

    assert.equal(corr(ctx, labelEntry)?.unity, `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '2710'])}-0`);
    assert.equal(corr(ctx, dupLabelEntry), null, 'duplicate child names under wrapper-skipped PrefabInstance return null instead of guessing');

    const rootLeaves = landings(ctx, rootEntry).filter(l => l.value !== undefined);
    assert.ok(rootLeaves.some(l => l.declared[1] === 'size.x' && l.pair[2] === `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1022'])}-0`));
    assert.equal(rootLeaves.some(l => l.declared[1] === 'fillPaints'), false, 'INSTANCE fillPaints structure rule is gated off on PrefabInstance root');

    const labelLeaves = landings(ctx, labelEntry).filter(l => l.value !== undefined);
    assert.equal(labelLeaves.length, 1);
    assert.equal(labelLeaves[0].declared[0], 'TEXT');
    assert.equal(labelLeaves[0].pair[2], `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1818'])}-0`);
    assert.equal(labelLeaves[0].pair[3], 'm_text');
    assert.deepEqual(labelLeaves[0].value, { characters: 'VISUAL TO PREFAB', runs: [] });

    const wrapperLeaves = landings(ctx, wrapperEntry).filter(l => l.value !== undefined);
    assert.deepEqual(wrapperLeaves, [], 'FRAME layout/fill rules from default.json do not leak into PrefabInstance children');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

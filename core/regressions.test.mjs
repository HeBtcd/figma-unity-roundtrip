import test from 'node:test';
import { dispatch } from '../shell/cli.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fold } from '../backend/unity/ids.mjs';

const HEX_A = '1'.repeat(32);
const HEX_B = '2'.repeat(32);

const answersFor = req => {
  const sync = dispatch({ command: 'sync', ...req });
  assert.equal(sync.ok, true, sync.error);
  const tree = dispatch({ command: 'tree', doc: 0, ...req });
  assert.equal(tree.ok, true, tree.error);
  const nodes = new Map(tree.nodes.map(n => [n.id, n]));
  return { sync, unityOf: id => nodes.get(id)?.unity ?? null, leavesAt: id => sync.leaves.filter(l => l.at === nodes.get(id)?.key) };
};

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

    assert.equal(unityOf('I10:1;3:1'), null, 'renamed label node has no structural GameObject counterpart');
    assert.deepEqual(sync.faults.filter(x => x.source === 'DOC1;10:1;3:1').map(x => x.kind).sort(), ['awaits-create', 'underived']);
    assert.deepEqual(leavesAt('I10:1;3:1'), [], 'a write landed on a guessed counterpart');
    assert.ok(!sync.leaves.some(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x'), 'TEXT placement rule does not leak into PrefabInstance child');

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

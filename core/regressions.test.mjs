import test from 'node:test';
import { dispatch, isInvoked, loadAdapter } from '../shell/cli.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { fold } from '../backend/unity/ids.mjs';
import { reconcile } from './reconcile.mjs';
import { parseRows } from './rows.mjs';
import { cellsOf } from '../frontend/figma/figma.mjs';
import { unzip } from '../frontend/figma/zip.mjs';
import { parseUnityYaml } from '../backend/unity/yaml.mjs';
import { renderDocument } from '../render/figma-render.mjs';
import { ADAPTER, ensurePinnedTool } from '../e2e/tool-pins.mjs';
import { loadPrefab } from '../e2e/prefab-file.mjs';
import { restoreExportSlots } from '../scripts/restore-export-slots.mjs';

const { resolveDesign } = await loadAdapter(ADAPTER);
const HEX_A = '1'.repeat(32);
const HEX_B = '2'.repeat(32);

test('compact nested SLOT resolves each instance assignment and preserves the slot chain for its children', () => {
  const node = (id, type, props = {}) => ({ id, type, ...props });
  const page = children => node('0:0', 'DOCUMENT', { children: [node('0:1', 'CANVAS', { children })] });
  const guid = id => { const [sessionID, localID] = id.split(':').map(Number); return { sessionID, localID }; };
  const assign = content => ({
    defID: guid('8:1'), value: {}, varValue: { value: { slotContentIdValue: { guid: guid(content) } } },
  });
  const outer = node('1:1', 'INSTANCE', { name: 'screen', componentId: '2:1' });
  const empty = { ...outer, id: '1:2' };
  const inner = node('2:2', 'INSTANCE', { componentId: '3:1' });
  const slot = node('3:2', 'SLOT', {
    componentPropertyReferences: { slotContentId: 'contents#8:1' }, children: [node('3:3', 'TEXT', { name: 'default' })],
  });
  const snapshot = { _origin: { fileKey: 'design', selection: ['1:1'] }, document: page([
    outer, empty, node('2:1', 'SYMBOL', { children: [inner] }), node('3:1', 'SYMBOL', { children: [slot] }),
  ]) };
  const saved = (instance, content) => ({ ...instance, symbolData: { symbolOverrides: [{
    guidPath: { guids: [guid(inner.id)] }, componentPropAssignments: [assign(content)],
  }] } });
  const local = { document: page([saved(outer, '9:1'), saved(empty, '9:2'),
    node('9:1', 'FRAME', { isSlotContent: true, children: [
      node('9:3', 'FRAME', { children: [node('9:4', 'TEXT', { textData: { characters: 'actual' } })] }),
    ] }), node('9:2', 'FRAME', { isSlotContent: true, children: [] }),
  ]) };
  assert.throws(() => restoreExportSlots(structuredClone(snapshot), { ...local, _origin: { fileKey: 'another' } }), /different file keys/);
  snapshot.slotContents = { '9:8': node('9:8', 'FRAME', { isSlotContent: true }) };
  const recovered = restoreExportSlots(snapshot, local);
  assert.ok(recovered.slotContents['9:8'], 'recovery preserves independently supplied slot content');
  assert.deepEqual(restoreExportSlots(structuredClone(recovered), local), recovered, 'recovery is repeatable');
  const restored = resolveDesign(recovered).document.children[0].children;
  const text = restored[0].children[0].children[0].children[0].children[0];
  assert.equal(text.textData.characters, 'actual');
  assert.equal(text.id, 'I1:1;2:2;3:2;9:4');
  assert.deepEqual(restored[1].children[0].children[0].children ?? [], []);
});

test('fully expanded instance keeps actual nested swaps, empty slots and override evidence', () => {
  const selected = 'I1:1;2:2';
  const instance = {
    id: '1:1', type: 'INSTANCE', componentId: '2:1', _childrenExpanded: true,
    children: [{ id: selected, type: 'INSTANCE', componentId: '3:2', _childrenExpanded: true, children: [] }],
    symbolData: { symbolOverrides: [{
      guidPath: { guids: [{ sessionID: 2, localID: 2 }] }, overriddenSymbolID: { sessionID: 3, localID: 2 },
    }] },
    derivedSymbolData: [{ guidPath: { guids: [{ sessionID: 2, localID: 2 }] }, opacity: 0.5 }],
  };
  const doc = { document: { id: '0:0', type: 'DOCUMENT', children: [instance,
    { id: '2:1', type: 'SYMBOL', children: [{ id: '2:2', type: 'INSTANCE', componentId: '3:1' }] },
    { id: '3:1', type: 'SYMBOL', children: [] }, { id: '3:2', type: 'SYMBOL', children: [{ id: '3:3', type: 'TEXT' }] },
  ] } };
  const output = resolveDesign(doc);
  assert.deepEqual(output.document.children[0].children[0].children, []);
  assert.equal(output._resolve.provenance.swappedTo[selected].wasComp, '3:1');
  assert.equal(output._resolve.provenance.swappedTo[selected].toComp, '3:2');
  assert.ok(output._resolve.provenance.derivedOf[selected].fields.includes('opacity'));
});

const answersFor = (req, options) => {
  const sync = dispatch({ command: 'sync', ...req }, options);
  assert.equal(sync.ok, true, sync.error);
  const tree = dispatch({ command: 'tree', doc: 0, ...req }, options);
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
              children: [{ id: '3:1', type: 'TEXT', name: '文字说明', textData: { characters: '默认' }, size: { x: 120, y: 40 }, children: [] }],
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
    assert.deepEqual(sync.faults.filter(x => x.source === 'DOC1;10:1;3:1'), [], 'unmapped internal node inside sealed prefab is absorbed without underived/awaits-create faults');
    assert.deepEqual(leavesAt('I10:1;3:1'), [], 'a write landed on a guessed counterpart');
    assert.ok(!sync.leaves.some(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x'), 'TEXT placement rule does not leak into PrefabInstance child');

    const pairedRequest = {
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
    };
    const paired = answersFor(pairedRequest);
    assert.equal(paired.unityOf('I10:1;3:1'), `GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '2710'])}-0`);
    const comp = paired.leavesAt('I10:1;3:1').filter(l => l.declared[0] === 'btn_key/3:1' && l.declared[3] === 'm_text');
    assert.deepEqual(comp.map(l => [l.pair[2], l.value]), [[`GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1818'])}-0`, { characters: '确定', runs: [] }]]);
    assert.ok(!paired.sync.leaves.some(l => l.declared[0] === 'TEXT' && l.declared[1] === 'size.x'), 'TEXT placement rule leaked into a PrefabInstance child');

    const expandedDoc = JSON.parse(fs.readFileSync(docPath, 'utf8'));
    const button = expandedDoc.document.children[0].children[0].children[0];
    button._childrenExpanded = true;
    button.componentProperties = { 'label#4:2': { type: 'TEXT', value: 'Buy' } };
    button.children[0].componentPropertyReferences = { characters: 'label#4:2' };
    button.children[0].textData.characters = 'Buy';
    fs.writeFileSync(docPath, JSON.stringify(expandedDoc));
    const expanded = answersFor(pairedRequest, { adapter: { resolveDesign } });
    const labelWrites = expanded.leavesAt('I10:1;3:1').filter(l => l.declared[3] === 'm_text');
    assert.deepEqual(labelWrites.map(l => [l.pair[2], l.value.characters]), [[`GlobalObjectId_V1-1-${hostGuid}-${fold(['555', '1818'])}-0`, 'Buy']]);

    // An assigned child has a live ID that does not exist in the slot's defaults.
    const screen = expandedDoc.document.children[0].children[0];
    button.id = 'I10:2;30:1;40:1';
    button.children[0].id = button.id + ';3:1';
    screen.children = [{
      id: '10:2', type: 'INSTANCE', name: 'Holder', componentId: '30:0', _childrenExpanded: true,
      children: [{ id: 'I10:2;30:1', type: 'SLOT', name: 'Actions', children: [button] }],
    }];
    expandedDoc.document.children[1].children.push({
      id: '30:0', type: 'COMPONENT', name: 'Holder', componentKey: 'holder_key',
      children: [{ id: '30:1', type: 'SLOT', name: 'Actions', children: [] }],
    });
    fs.writeFileSync(docPath, JSON.stringify(expandedDoc));
    const add = dispatch({
      command: 'add', project: proj, work, docs: [docPath], refresh: true, node: screen.id,
      into: `GlobalObjectId_V1-2-${'0'.repeat(32)}-100-0`, pairs: [pairedRequest.pairs[0].slice(1)],
    }, { adapter: { resolveDesign } });
    assert.equal(add.ok, true, add.error);
    const nested = add.added.find(entry => entry.id === button.id);
    assert.equal(nested?.template, srcGuid, 'assigned instance uses the library prefab');
    assert.equal(nested.places[0]?.source, `GlobalObjectId_V1-1-${srcGuid}-2710-0`);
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
    assert.ok(sync.faults.some(x => x.kind === 'underived' && x.source === 'DOC1;10:1;3:1'), 'the exposed slot mismatch was not reported');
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

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('REGRESSION P0-28 & Unity package: .asmdef F2U_FIGMA_GRAPH constraints, .meta coverage, and version parity', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const unityPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'unity', 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(unityPkg.version, rootPkg.version);
  assert.ok(!JSON.stringify(lock).includes('git+ssh://'));
  assert.ok(!('figma-headless' in (lock.packages ?? {})));

  const unityDir = path.join(ROOT, 'unity');
  const asmdefs = new Map();
  const guids = new Map();
  const walk = dir => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(unityDir, full).replaceAll('\\', '/');
      if (rel === 'Check~' || rel.startsWith('Check~/')) continue;
      if (ent.name.endsWith('.meta')) {
        const m = /^guid:\s*([0-9a-f]{32})$/m.exec(fs.readFileSync(full, 'utf8'));
        assert.ok(m, `${rel}: missing valid 32-hex guid`);
        assert.equal(guids.has(m[1]), false, `${rel}: duplicate guid ${m[1]} (also in ${guids.get(m[1])})`);
        guids.set(m[1], rel);
        continue;
      }
      assert.ok(fs.existsSync(`${full}.meta`), `missing .meta for unity/${rel}`);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.asmdef')) {
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        asmdefs.set(data.name, { rel, data });
      }
    }
  };
  walk(unityDir);

  const hasGraphConstraint = name => {
    const def = asmdefs.get(name)?.data;
    if (!def) return false;
    return (def.defineConstraints ?? []).includes('F2U_FIGMA_GRAPH')
      && (def.versionDefines ?? []).some(v => v.name === 'com.roundtrip.figma-graph' && v.define === 'F2U_FIGMA_GRAPH');
  };
  assert.ok(hasGraphConstraint('F2U.FigmaGraph'));

  const constrained = new Set([...asmdefs.keys()].filter(hasGraphConstraint));
  for (const [name, { rel, data }] of asmdefs) {
    const refsGraph = (data.references ?? []).some(r => r === 'FigmaGraph' || constrained.has(r));
    if (refsGraph) {
      assert.ok(hasGraphConstraint(name), `${rel}: references FigmaGraph-constrained assembly without declaring F2U_FIGMA_GRAPH`);
    }
  }
});

test('REGRESSION P0-29 & CLI: relative path, POSIX-style URL matching, and # directory path', () => {
  const cliAbs = path.join(ROOT, 'shell', 'cli.mjs');
  assert.equal(isInvoked(cliAbs), true);
  assert.equal(isInvoked(path.join('shell', 'cli.mjs')), true);
  assert.equal(isInvoked(path.join(ROOT, 'shell', 'other.mjs')), false);
  const res = spawnSync(process.execPath, ['shell/cli.mjs'], {
    cwd: ROOT,
    input: JSON.stringify({ command: 'unknown-check' }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout.trim()).ok, false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-hash#dir-'));
  try {
    const copy = path.join(tmp, 'probe.mjs');
    fs.writeFileSync(copy, [
      'import { pathToFileURL } from "node:url";',
      'import path from "node:path";',
      'console.log(import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href);',
    ].join('\n'));
    const out = execFileSync(process.execPath, [copy], { encoding: 'utf8' }).trim();
    assert.equal(out, 'true');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function buildTestZip(entries, { zip64 = false, eocdComment = Buffer.alloc(0) } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, crcOverride } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crcOverride ?? zlib.crc32(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(zip64 ? 45 : 20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(zip64 ? 0xffffffff : comp.length, 18);
    local.writeUInt32LE(zip64 ? 0xffffffff : data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    let extra = Buffer.alloc(0);
    if (zip64) {
      extra = Buffer.alloc(28);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(data.length), 4);
      extra.writeBigUInt64LE(BigInt(comp.length), 12);
      extra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const cd = Buffer.alloc(46 + nameBuf.length + extra.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(zip64 ? 45 : 20, 4);
    cd.writeUInt16LE(zip64 ? 45 : 20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(zip64 ? 0xffffffff : comp.length, 20);
    cd.writeUInt32LE(zip64 ? 0xffffffff : data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    nameBuf.copy(cd, 46);
    extra.copy(cd, 46 + nameBuf.length);

    locals.push(local, comp);
    centrals.push(cd);
    offset += local.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const extraEocd = [];
  if (zip64) {
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE(45, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeBigUInt64LE(BigInt(entries.length), 24);
    z64.writeBigUInt64LE(BigInt(entries.length), 32);
    z64.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    z64.writeBigUInt64LE(BigInt(offset), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(offset + cdBuf.length), 8);
    loc.writeUInt32LE(1, 16);
    extraEocd.push(z64, loc);
  }
  const eocd = Buffer.alloc(22 + eocdComment.length);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  eocd.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : cdBuf.length, 12);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  eocd.writeUInt16LE(eocdComment.length, 20);
  eocdComment.copy(eocd, 22);
  return Buffer.concat([...locals, cdBuf, ...extraEocd, eocd]);
}

test('REGRESSION P1 JS: figma.mjs defaults, zip.mjs totality/ZIP64, yaml.mjs quoting/headers, figma-render IR, prefab-file parity, tool-pins offline', () => {
  const cells = cellsOf({
    id: '1:1',
    type: 'RECTANGLE',
    fills: [{ type: 'GRADIENT_LINEAR', visible: undefined, opacity: null, color: null, stops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }], gradientStops: undefined }],
    effects: [{ type: 'LAYER_BLUR', visible: null, opacity: null, color: null, offset: undefined, radius: undefined, spread: undefined, showShadowBehindNode: null }],
  });
  const fp = cells.find(c => c.path === 'fillPaints').v[0];
  assert.equal(fp.visible, true);
  assert.equal(fp.opacity, 1);
  assert.deepEqual(fp.color, { r: 0, g: 0, b: 0, a: 0 });
  assert.equal(fp.gradientStops.length, 1);
  const ef = cells.find(c => c.path === 'effects').v[0];
  assert.equal(ef.visible, true);
  assert.equal(ef.radius, 0);
  assert.equal(ef.spread, 0);
  assert.equal(ef.showShadowBehindNode, false);
  assert.deepEqual(ef.offset, { x: 0, y: 0 });

  const z64 = buildTestZip([{ name: 'design.json', data: Buffer.from('{"ok":64}') }], { zip64: true });
  assert.equal(unzip(z64).get('design.json').toString('utf8'), '{"ok":64}');
  const fakeSig = Buffer.concat([Buffer.from('{"sig":"'), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.from('"}')]);
  const zFake = buildTestZip([{ name: 'design.json', data: fakeSig }]);
  assert.deepEqual(unzip(zFake).get('design.json'), fakeSig);
  const zBadCrc = buildTestZip([{ name: 'design.json', data: Buffer.from('hi'), crcOverride: 0x12345678 }]);
  assert.throws(() => unzip(zBadCrc), /CRC-32/);
  assert.throws(() => unzip(zFake.subarray(0, 10)), /too small/);

  const parsedYaml = parseUnityYaml([
    '--- !u!114 &10',
    'MonoBehaviour:',
    '  m_Items:',
    '  - "http://example.com:8080/a"',
    '  - "quoted:key": 42',
  ].join('\n'));
  assert.equal(parsedYaml[0].members.m_Items[0], 'http://example.com:8080/a');
  assert.deepEqual(parsedYaml[0].members.m_Items[1], { 'quoted:key': 42 });
  assert.throws(() => parseUnityYaml('--- !u!badheader\n'), /invalid unity yaml object header/);

  const ir = renderDocument({
    document: {
      id: '0:0', type: 'DOCUMENT', name: 'd', children: [{
        id: '0:1', type: 'CANVAS', name: 'p', children: [
          {
            id: '9:0', type: 'COMPONENT', name: 'comp', size: { x: 10, y: 10 },
            children: [
              { id: '9:1', type: 'RECTANGLE', name: 'dup', size: { x: 5, y: 5 }, opacity: 1 },
              { id: '9:2', type: 'RECTANGLE', name: 'dup', size: { x: 5, y: 5 }, opacity: 1 },
            ],
          },
          {
            id: '1:1', type: 'INSTANCE', name: 'inst', componentId: '9:0', size: { x: 10, y: 10 },
            symbolData: { symbolOverrides: [{ guidPath: { guids: ['9:2'] }, name: 'dup', opacity: 0.25 }] },
          },
          {
            id: '1:2', type: 'RECTANGLE', name: 'diamond', isMask: true,
            rectangleCornerRadii: [1, 2, 3, 4],
            absoluteBoundingBox: { x: 10, y: 20, width: 30, height: 40 },
            fillPaints: [{
              type: 'GRADIENT_DIAMOND',
              stops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }],
              handles: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }],
            }],
          },
        ],
      }],
    },
  });
  assert.equal(ir.entries.find(e => e.id === '1:1;9:1').opacity, 1);
  assert.equal(ir.entries.find(e => e.id === '1:1;9:2').opacity, 0.25);
  const dEntry = ir.entries.find(e => e.id === '1:2');
  assert.deepEqual(dEntry.radii, [1, 2, 3, 4]);
  assert.deepEqual(dEntry.rect, { x: 0, y: 0, w: 30, h: 40 });
  assert.equal(dEntry.ops[0].paint.kind, 'gradient-diamond');
  assert.equal(dEntry.ops[0].paint.handles.length, 2);
  assert.ok(dEntry.unsupported.some(u => u.feature === 'mask'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-prefab-parity-'));
  try {
    const pfPath = path.join(tmpDir, 'Box.prefab');
    fs.copyFileSync(path.join(ROOT, 'unity', 'Templates', 'Box.prefab'), pfPath);
    const pf = loadPrefab(pfPath, '5b0c2a11a11a4b0b8f2a01b0c2a11b01');
    assert.throws(() => pf.convertedValue({ pair: ['', '', '', 'm_Sprite'], value: { layers: [{ type: 'IMAGE', imageScaleMode: 'CROP', imageHash: 'abc' }] } }, { fileID: '1001' }), /CROP/);
    assert.equal(pf.convertedValue({ pair: ['', '', '', 'm_Enabled'], value: true }, { fileID: '1001' }), 1);
    assert.equal(pf.convertedValue({ pair: ['', '', '', 'm_Enabled'], value: false }, { fileID: '1001' }), 0);
    assert.equal(
      pf.convertedValue({
        pair: ['', '', '', 'm_text'],
        value: {
          characters: 'a<b c d',
          runs: [
            { start: 4, end: 5, style: { fontSize: 24 } },
            { start: 6, end: 7, style: { fontWeight: 700 } },
          ],
        },
      }, { fileID: '1001' }),
      'a<noparse><</noparse>b <size=24>c</size> <b>d</b>'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const prevSim = process.env.F2U_SIMULATOR_DIR;
  process.env.F2U_SIMULATOR_DIR = path.join(os.tmpdir(), 'f2u-missing-sim-offline-check');
  try {
    assert.throws(() => ensurePinnedTool('unity-editor-simulator'), /not provisioned/);
  } finally {
    if (prevSim === undefined) delete process.env.F2U_SIMULATOR_DIR;
    else process.env.F2U_SIMULATOR_DIR = prevSim;
  }
});

test('REGRESSION: sibling container holding local master does not trigger false cyclic-derivation', async () => {
  const { reconcile } = await import('./reconcile.mjs');
  const res = reconcile(
    {
      nodes: [
        { id: 'P', parent: null, order: 0, from: null, names: [{ key: 'P', reach: 'spec' }], facts: {} },
        { id: 'A', parent: 'P', order: 0, from: null, names: [{ key: 'A', reach: 'spec' }], facts: {} },
        { id: 'M', parent: 'A', order: 0, from: null, names: [{ key: 'M', reach: 'spec' }], facts: {} },
        { id: 'R', parent: null, order: 1, from: null, names: [{ key: 'R', reach: 'spec' }], facts: {} },
        { id: 'C', parent: 'A', order: 1, from: 'R', names: [{ key: 'C', reach: 'spec' }], facts: {} },
        { id: 'B', parent: 'P', order: 1, from: 'M', names: [{ key: 'B', reach: 'spec' }], facts: {} },
      ],
    },
    {
      nodes: [
        { id: 'tP', parent: null, order: 0, from: null, parts: {} },
        { id: 'tA', parent: 'tP', order: 0, from: null, parts: {} },
        { id: 'tM', parent: null, order: 1, from: null, parts: {} },
        { id: 'tR', parent: null, order: 2, from: null, parts: {} },
        { id: 'tC', parent: 'tA', order: 0, from: 'tR', parts: {} },
      ],
      complete: true,
    },
    [[
      ['P', '', '=tP', ''],
      ['A', '', '=tA', ''],
      ['M', '', '=tM', ''],
      ['R', '', '=tR', ''],
    ]],
    { records: [], claims: [], written: [] },
  );
  assert.equal(res.faults.filter(f => f.kind === 'cyclic-derivation').length, 0);
  assert.deepEqual(res.plan.pairs.find(([s]) => s === 'C'), ['C', 'tC', 'derived']);
});

test('REGRESSION comp reach: component-level pass flattens wrappers while type-level pass stays suppressed; comp writes diverge from master defaults', async () => {
  const { reconcile } = await import('./reconcile.mjs');
  const res = reconcile(
    {
      nodes: [
        { id: 'M', parent: null, order: 0, from: null, names: [{ key: 'kM', reach: 'spec' }], facts: {} },
        { id: 'I', parent: null, order: 1, from: 'M', names: [{ key: 'kI', reach: 'spec' }], facts: {} },
        { id: 'I/wrap', parent: 'I', order: 0, from: null, names: [{ key: 'kI/wrap', reach: 'spec' }, { key: 'kComp/w', reach: 'comp' }, { key: 'FRAME', reach: 'gen' }], facts: {} },
        { id: 'I/wrap/leaf', parent: 'I/wrap', order: 0, from: null, names: [{ key: 'kI/leaf', reach: 'spec' }], facts: {} },
        { id: 'I/lbl', parent: 'I', order: 1, from: 'M', names: [{ key: 'kI/lbl', reach: 'spec' }, { key: 'kComp/lbl', reach: 'comp' }, { key: 'TEXT', reach: 'gen' }], facts: { text: { set: 'VarB', inherited: true }, size: { set: 14, inherited: true } } },
        { id: 'Free', parent: null, order: 2, from: null, names: [{ key: 'kFree', reach: 'spec' }, { key: 'FRAME', reach: 'gen' }], facts: {} },
      ],
    },
    {
      nodes: [
        { id: 'tM', parent: null, order: 0, from: null, parts: {} },
        { id: 'tM/lbl', parent: 'tM', order: 0, from: null, parts: { txt: 'tM/lbl#txt' } },
        { id: 'tI', parent: null, order: 1, from: 'tM', parts: {} },
        { id: 'tI/lbl', parent: 'tI', order: 0, from: 'tM/lbl', parts: { txt: 'tI/lbl#txt' } },
      ],
      complete: true,
    },
    [[
      ['kM', '', '=tM', ''],
      ['kI', '', '=tI', ''],
      ['kI/lbl', '', '=tI/lbl', ''],
      ['kComp/w', '', 'pass', ''],
      ['FRAME', '', 'pass', ''],
      ['kComp/lbl', 'text', './txt', 'm_text'],
      ['TEXT', 'size', './txt', 'm_fontSize'],
    ]],
    { records: [['I', 'tI']], claims: [], written: [] },
  );
  assert.ok(res.suppressed.some(s => s.kind === 'gen-spec-only' && s.source === 'Free'), 'type-level FRAME pass stays suppressed');
  assert.ok(!res.suppressed.some(s => s.kind === 'gen-spec-only' && s.source === 'I/wrap' && s.rank[0] === 1), 'component-level pass must be honored');
  assert.ok(res.plan.creates.some(c => c.seed === 'I/wrap/leaf' && c.parent?.node === 'tI'), 'flattened child places directly under owning instance');
  assert.deepEqual(res.plan.puts, [{ target: { node: 'tI/lbl#txt' }, attr: 'm_text', v: 'VarB', by: [['I/lbl', 'text']] }]);
  assert.ok(res.suppressed.some(s => s.kind === 'inherited' && s.source === 'I/lbl' && s.tattr === 'm_fontSize'));
});

test('REGRESSION lowering: artboard SYMBOL instantiates prefab, descendant src:* writes child, and masterCell divergence overrides inherited flag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-sym-src-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const btnGuid = 'a'.repeat(32);
    const screenGuid = 'b'.repeat(32);
    const tmpGuid = 'c'.repeat(32);
    const at0 = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };

    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: Btn', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 201}',
      '--- !u!1 &200', 'GameObject:', '  m_Name: Lbl', '  m_Component:', '  - component: {fileID: 201}', '  - component: {fileID: 202}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 101}', '  m_Children: []',
      '--- !u!114 &202', 'MonoBehaviour:', '  m_GameObject: {fileID: 200}', `  m_Script: {fileID: 11500000, guid: ${tmpGuid}, type: 3}`, '  m_text: Default',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab.meta'), `fileFormatVersion: 2\nguid: ${btnGuid}\n`);

    const fInst = '555';
    const instRt = fold([fInst, '101']);
    fs.writeFileSync(path.join(proj, 'Assets', 'Screen.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &500', 'GameObject:', '  m_Name: Screen', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${instRt}}`,
      `--- !u!1001 &${fInst}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${btnGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      `--- !u!224 &${instRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fInst}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Screen.prefab.meta'), `fileFormatVersion: 2\nguid: ${screenGuid}\n`);

    const symGid = `GlobalObjectId_V1-1-${btnGuid}-100-0`;
    const symLblGoGid = `GlobalObjectId_V1-1-${btnGuid}-200-0`;
    const lblTmpGid = `GlobalObjectId_V1-1-${btnGuid}-202-0`;
    const screenGoGid = `GlobalObjectId_V1-1-${screenGuid}-500-0`;
    const instGoGid = `GlobalObjectId_V1-1-${screenGuid}-${fold([fInst, '100'])}-0`;
    const instLblGoGid = `GlobalObjectId_V1-1-${screenGuid}-${fold([fInst, '200'])}-0`;
    const instTmpGid = `GlobalObjectId_V1-1-${screenGuid}-${fold([fInst, '202'])}-0`;

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'SYM' },
      components: {
        '9:0': { key: 'btnTok', name: 'Btn', remote: false },
        '10:0': { key: 'outerTok', name: 'Outer', remote: false },
      },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page', children: [{
              id: '1:0', type: 'FRAME', name: 'Screen', visible: true, size: { x: 200, y: 100 }, transform: at0,
              children: [
                {
                  id: '9:0', type: 'COMPONENT', name: 'TitleMaster', componentKey: 'btnTok', visible: true, size: { x: 80, y: 30 }, transform: at0,
                  children: [{
                    id: '9:1', type: 'TEXT', name: 'Title', visible: true, size: { x: 80, y: 30 }, transform: at0,
                    textData: { characters: 'PlacedTitle' }, fontSize: 16,
                  }],
                },
                {
                  id: '1:2', type: 'INSTANCE', name: 'UseOuter', componentId: '10:0', visible: true, size: { x: 80, y: 30 }, transform: at0,
                  children: [{
                    id: 'I1:2;10:1', type: 'TEXT', name: 'Lbl', visible: true, size: { x: 80, y: 30 }, transform: at0,
                    textData: { characters: 'InMaster' }, fontSize: 16,
                    provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] },
                  }],
                },
              ],
            }],
          },
          {
            id: '0:2', type: 'CANVAS', name: 'Libs', internalOnly: true, children: [{
              id: '10:0', type: 'COMPONENT', name: 'Outer', componentKey: 'outerTok', visible: true, size: { x: 80, y: 30 }, transform: at0,
              children: [{
                id: '10:1', type: 'TEXT', name: 'Lbl', visible: true, size: { x: 80, y: 30 }, transform: at0,
                textData: { characters: 'MasterTxt' }, fontSize: 16,
              }],
            }],
          },
        ],
      },
    }));

    const pairs = [[
      ['SYM;1:0', '', screenGoGid, ''],
      ['SYM;1:2', '', instGoGid, ''],
      ['btnTok', '', symGid, ''],
      ['btnTok/9:1', 'textData.characters', lblTmpGid, 'm_text'],
      ['outerTok', '', symGid, ''],
      ['outerTok', 'name', symLblGoGid, 'm_Name'],
      ['outerTok/10:1', '', symLblGoGid, ''],
      ['outerTok/10:1', 'textData.characters', lblTmpGid, 'm_text'],
    ]];

    const addAns = dispatch({ command: 'add', project: proj, work, docs: [docPath], pairs, records: [['SYM;1:0', '', screenGoGid, '']], doc: 0, node: '9:0', into: screenGoGid });
    assert.equal(addAns.ok, true, addAns.error);
    const placedEntry = addAns.added.find(a => a.key === 'SYM;9:0');
    assert.equal(placedEntry?.template, btnGuid, 'artboard-placed COMPONENT/SYMBOL instantiates bound Prefab rather than pairing asset directly');

    const syncAns = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records: [['SYM;1:0', '', screenGoGid, ''], ['SYM;1:2', '', instGoGid, '']], doc: 0 });
    assert.equal(syncAns.ok, true, syncAns.error);
    assert.equal(syncAns.faults.filter(f => f.source?.startsWith('SYM;9:')).length, 0, 'placed SYMBOL descendants incur zero unowned/missing faults');
    assert.ok(syncAns.ops.some(op => op.kind === 'set-mod' && op.target === instLblGoGid && op.property === 'm_Name' && op.value === 'UseOuter'),
      'descendant src:* rule on root key writes to child GO inside owned prefab instance');
    assert.ok(syncAns.ops.some(op => op.kind === 'set-mod' && op.target === instTmpGid && op.property === 'm_text' && op.value?.characters === 'InMaster'),
      'masterCells divergence overrides inherited flag and writes child TMP inside owned prefab instance');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION builtin fixes: nested slot from chain, transitive 2-level prefab src:*, and pass transform composition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-builtin3-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const leafGuid = '1'.repeat(32);
    const midGuid = '2'.repeat(32);
    const outerGuid = '3'.repeat(32);
    const pageGuid = '4'.repeat(32);
    const tmpGuid = '5'.repeat(32);
    const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });

    // Leaf.prefab: root GO 100 (Rect 101, TMP 102)
    fs.writeFileSync(path.join(proj, 'Assets', 'Leaf.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: Leaf', '  m_Component:', '  - component: {fileID: 101}', '  - component: {fileID: 102}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children: []',
      '--- !u!114 &102', 'MonoBehaviour:', '  m_GameObject: {fileID: 100}', `  m_Script: {fileID: 11500000, guid: ${tmpGuid}, type: 3}`, '  m_text: Init',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Leaf.prefab.meta'), `fileFormatVersion: 2\nguid: ${leafGuid}\n`);

    // Mid.prefab: root 200 -> nested PrefabInstance 501 (Leaf.prefab)
    const fMid = '501';
    const midLeafGo = fold([fMid, '100']);
    const midLeafRt = fold([fMid, '101']);
    const midLeafTmp = fold([fMid, '102']);
    fs.writeFileSync(path.join(proj, 'Assets', 'Mid.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &200', 'GameObject:', '  m_Name: Mid', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${midLeafRt}}`,
      `--- !u!1001 &${fMid}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${leafGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      `--- !u!224 &${midLeafRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${leafGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fMid}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Mid.prefab.meta'), `fileFormatVersion: 2\nguid: ${midGuid}\n`);

    // Outer.prefab: root 300 -> Lbl GO 310 (TMP 312) + Box GO 320
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &300', 'GameObject:', '  m_Name: Outer', '  m_Component:', '  - component: {fileID: 301}',
      '--- !u!224 &301', 'RectTransform:', '  m_GameObject: {fileID: 300}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 311}', '  - {fileID: 321}',
      '--- !u!1 &310', 'GameObject:', '  m_Name: SlotLbl', '  m_Component:', '  - component: {fileID: 311}', '  - component: {fileID: 312}',
      '--- !u!224 &311', 'RectTransform:', '  m_GameObject: {fileID: 310}', '  m_Father: {fileID: 301}', '  m_Children: []',
      '--- !u!114 &312', 'MonoBehaviour:', '  m_GameObject: {fileID: 310}', `  m_Script: {fileID: 11500000, guid: ${tmpGuid}, type: 3}`, '  m_text: SlotDef',
      '--- !u!1 &320', 'GameObject:', '  m_Name: SlotBox', '  m_Component:', '  - component: {fileID: 321}',
      '--- !u!224 &321', 'RectTransform:', '  m_GameObject: {fileID: 320}', '  m_Father: {fileID: 301}', '  m_Children: []',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab.meta'), `fileFormatVersion: 2\nguid: ${outerGuid}\n`);

    // Page.prefab: root 400 -> PrefabInstance 601 (Mid.prefab) + PrefabInstance 701 (Outer.prefab)
    const fP1 = '601';
    const fP2 = '701';
    const pageMidRt = fold([fP1, '201']);
    const pageLeafGo = fold([fP1, midLeafGo]);
    const pageLeafTmp = fold([fP1, midLeafTmp]);
    const pageOuterGo = fold([fP2, '300']);
    const pageOuterRt = fold([fP2, '301']);
    const pageSlotTmp = fold([fP2, '312']);
    const pageBoxGo = fold([fP2, '320']);
    const pageBoxRt = fold([fP2, '321']);
    const fLeafInPage = '801';
    const pageGenLeafGo = fold([fLeafInPage, '100']);
    const pageGenLeafRt = fold([fLeafInPage, '101']);
    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &400', 'GameObject:', '  m_Name: Page', '  m_Component:', '  - component: {fileID: 401}',
      '--- !u!224 &401', 'RectTransform:', '  m_GameObject: {fileID: 400}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${pageMidRt}}`, `  - {fileID: ${pageOuterRt}}`,
      `--- !u!1001 &${fP1}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${midGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 401}', '    m_Modifications: []',
      `--- !u!224 &${pageMidRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 201, guid: ${midGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fP1}}`,
      `--- !u!1001 &${fP2}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${outerGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 401}', '    m_Modifications: []',
      `--- !u!224 &${pageOuterRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 301, guid: ${outerGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fP2}}`,
      `--- !u!1001 &${fLeafInPage}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${leafGuid}, type: 3}`,
      '  m_Modification:', `    m_TransformParent: {fileID: ${pageBoxRt}}`, '    m_Modifications: []',
      `--- !u!224 &${pageGenLeafRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${leafGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fLeafInPage}}`,
      `--- !u!224 &${pageBoxRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 321, guid: ${outerGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fP2}}`, '  m_Children:', `  - {fileID: ${pageGenLeafRt}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab.meta'), `fileFormatVersion: 2\nguid: ${pageGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'B3' },
      components: {
        '9:0': { key: 'leafTok', name: 'Leaf', remote: false },
        '9:10': { key: 'midTok', name: 'Mid', remote: false },
        '9:20': { key: 'wrapTok', name: 'Wrap', remote: false },
        '9:30': { key: 'outerTok', name: 'Outer', remote: false },
      },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page', children: [{
              id: '1:0', type: 'FRAME', name: 'Page', visible: true, size: { x: 800, y: 600 }, transform: at(0, 0),
              children: [
                {
                  id: '1:1', type: 'INSTANCE', name: 'MidInst', componentId: '9:10', visible: true, size: { x: 100, y: 40 }, transform: at(0, 0),
                  children: [{
                    id: 'I1:1;9:11', type: 'INSTANCE', name: 'RenamedLeaf', componentId: '9:0', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0),
                    provenance: { hasProvenance: true, propFields: [], overriddenFields: ['name'], derivedFields: [] },
                  }],
                },
                {
                  id: '1:2', type: 'INSTANCE', name: 'OuterInst', componentId: '9:30', visible: true, size: { x: 300, y: 120 }, transform: at(0, 0),
                  children: [
                    {
                      id: 'I1:2;9:31', type: 'INSTANCE', name: 'InnerSlot', componentId: '9:0', visible: true, size: { x: 120, y: 30 }, transform: at(0, 0),
                      children: [{
                        id: 'I1:2;9:31;9:1', type: 'TEXT', name: 'Val', visible: true, size: { x: 120, y: 30 }, transform: at(0, 0),
                        textData: { characters: 'NestedVal' }, fontSize: 18,
                        provenance: { hasProvenance: true, propFields: [], overriddenFields: ['textData.characters'], derivedFields: [] },
                      }],
                    },
                    {
                      id: 'I1:2;9:32', type: 'FRAME', name: 'SlotBox', visible: true, size: { x: 200, y: 80 }, transform: at(0, 0),
                      children: [{
                        id: 'I1:2;9:32;9:20', type: 'INSTANCE', name: 'Wrap', componentId: '9:20', visible: true, size: { x: 40, y: 40 }, transform: at(15, 25),
                        children: [{
                          id: 'I1:2;9:32;9:20;9:21', type: 'INSTANCE', name: 'LeafInWrap', componentId: '9:0', visible: true, size: { x: 40, y: 40 }, transform: at(5, 7),
                          provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] },
                        }],
                      }],
                    },
                  ],
                },
              ],
            }],
          },
          {
            id: '0:2', type: 'CANVAS', name: 'Libs', internalOnly: true, children: [
              { id: '9:0', type: 'COMPONENT', name: 'Leaf', componentKey: 'leafTok', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0), children: [{ id: '9:1', type: 'TEXT', name: 'Val', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0), textData: { characters: 'Init' }, fontSize: 16 }] },
              { id: '9:10', type: 'COMPONENT', name: 'Mid', componentKey: 'midTok', visible: true, size: { x: 100, y: 40 }, transform: at(0, 0), children: [{ id: '9:11', type: 'INSTANCE', name: 'LeafChild', componentId: '9:0', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0) }] },
              { id: '9:20', type: 'COMPONENT', name: 'Wrap', componentKey: 'wrapTok', visible: true, size: { x: 40, y: 40 }, transform: at(0, 0), children: [{ id: '9:21', type: 'INSTANCE', name: 'LeafInWrap', componentId: '9:0', visible: true, size: { x: 40, y: 40 }, transform: at(0, 0) }] },
              { id: '9:30', type: 'COMPONENT', name: 'Outer', componentKey: 'outerTok', visible: true, size: { x: 300, y: 120 }, transform: at(0, 0), children: [{ id: '9:31', type: 'INSTANCE', name: 'InnerSlot', componentId: '9:0', visible: true, size: { x: 120, y: 30 }, transform: at(0, 0) }, { id: '9:32', type: 'FRAME', name: 'SlotBox', visible: true, size: { x: 200, y: 80 }, transform: at(0, 0) }] },
            ],
          },
        ],
      },
    }));

    const pageGoGid = `GlobalObjectId_V1-1-${pageGuid}-400-0`;
    const midRootGid = `GlobalObjectId_V1-1-${midGuid}-200-0`;
    const midSubLeafGid = `GlobalObjectId_V1-1-${midGuid}-${midLeafGo}-0`;
    const pageMidGid = `GlobalObjectId_V1-1-${pageGuid}-${fold([fP1, '200'])}-0`;
    const pageGenLeafRtGid = `GlobalObjectId_V1-1-${pageGuid}-${pageGenLeafRt}-0`;
    const outerGoGid = `GlobalObjectId_V1-1-${outerGuid}-300-0`;
    const outerSlotGoGid = `GlobalObjectId_V1-1-${outerGuid}-310-0`;
    const outerSlotTmpGid = `GlobalObjectId_V1-1-${outerGuid}-312-0`;
    const outerBoxGoGid = `GlobalObjectId_V1-1-${outerGuid}-320-0`;
    const leafGoGid = `GlobalObjectId_V1-1-${leafGuid}-100-0`;
    const leafRtGid = `GlobalObjectId_V1-1-${leafGuid}-101-0`;
    const leafTmpGid = `GlobalObjectId_V1-1-${leafGuid}-102-0`;

    const pairs = [[
      ['B3;1:0', '', pageGoGid, ''],
      ['midTok', '', midRootGid, ''],
      ['midTok/9:11', '', midSubLeafGid, ''],
      ['leafTok', '', leafGoGid, ''],
      ['leafTok', 'name', leafGoGid, 'm_Name'],
      ['leafTok', 'transform.m02', leafRtGid, 'm_AnchoredPosition.x'],
      ['leafTok', 'transform.m12', leafRtGid, 'm_AnchoredPosition.y'],
      ['outerTok', '', outerGoGid, ''],
      ['outerTok/9:31', '', 'pass', ''],
      ['outerTok/9:31;9:1', '', outerSlotGoGid, ''],
      ['outerTok/9:31;9:1', 'textData.characters', outerSlotTmpGid, 'm_text'],
      ['outerTok/9:32', '', outerBoxGoGid, ''],
      ['wrapTok', '', 'pass', ''],
      ['outerTok/9:32;9:20', '', 'pass', ''],
    ]];

    const records = [
      ['B3;1:0', '', pageGoGid, ''],
      ['B3;1:1', '', pageMidGid, ''],
      ['B3;1:1;9:11', '', `GlobalObjectId_V1-1-${pageGuid}-${pageLeafGo}-0`, ''],
      ['B3;1:2', '', `GlobalObjectId_V1-1-${pageGuid}-${pageOuterGo}-0`, ''],
      ['B3;1:2;9:32', '', `GlobalObjectId_V1-1-${pageGuid}-${pageBoxGo}-0`, ''],
      ['B3;1:2;9:32;9:20;9:21', '', `GlobalObjectId_V1-1-${pageGuid}-${pageGenLeafGo}-0`, ''],
    ];

    const syncAns = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, doc: 0 });
    assert.equal(syncAns.ok, true, syncAns.error);
    assert.equal(syncAns.faults.filter(f => f.kind === 'missing-part').length, 0, '2-level nested Prefab resolves transitive src:* without missing-part');
    assert.ok(syncAns.ops.some(op => op.target === `GlobalObjectId_V1-1-${pageGuid}-${pageLeafGo}-0` && op.property === 'm_Name' && op.value === 'RenamedLeaf'),
      'transitive src:* resolves leaf GO component across 2 nested PrefabInstances');
    assert.ok(syncAns.ops.some(op => op.target === `GlobalObjectId_V1-1-${pageGuid}-${pageSlotTmp}-0` && op.property === 'm_text' && op.value?.characters === 'NestedVal'),
      'nested component slot from chain pairs inner text and emits outer slot m_text');
    const xOp = syncAns.ops.find(op => op.target === pageGenLeafRtGid && op.property === 'm_AnchoredPosition.x');
    const yOp = syncAns.ops.find(op => op.target === pageGenLeafRtGid && op.property === 'm_AnchoredPosition.y');
    assert.equal(xOp?.value, 20, 'pass ancestor transform.m02 composes (15 + 5 = 20) on Sync');
    assert.equal(yOp?.value, 32, 'pass ancestor transform.m12 composes (25 + 7 = 32) on Sync');
    assert.deepEqual(xOp?.box, [200, 80], 'frameOf resolves effective parent SlotBox box size [200, 80] on folded PrefabInstance RectTransform');
    assert.deepEqual(xOp?.frame, { parent: [200, 80], self: [40, 40] }, 'm_AnchoredPosition emits unified frame { parent, self }');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION builtin v3: artboard SYMBOL transform is own and derivedSlotMasterOf honors inherited guard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-builtin-v3-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const tmpGuid = '5'.repeat(32);
    const outerGuid = '6'.repeat(32);
    const artSymGuid = '7'.repeat(32);
    const pageGuid = '8'.repeat(32);
    const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });

    fs.writeFileSync(path.join(proj, 'Assets', 'ArtSym.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: ArtSym', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children: []',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'ArtSym.prefab.meta'), `fileFormatVersion: 2\nguid: ${artSymGuid}\n`);

    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &300', 'GameObject:', '  m_Name: Outer', '  m_Component:', '  - component: {fileID: 301}',
      '--- !u!224 &301', 'RectTransform:', '  m_GameObject: {fileID: 300}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 311}',
      '--- !u!1 &310', 'GameObject:', '  m_Name: SlotLbl', '  m_Component:', '  - component: {fileID: 311}', '  - component: {fileID: 312}',
      '--- !u!224 &311', 'RectTransform:', '  m_GameObject: {fileID: 310}', '  m_Father: {fileID: 301}', '  m_Children: []',
      '--- !u!114 &312', 'MonoBehaviour:', '  m_GameObject: {fileID: 310}', `  m_Script: {fileID: 11500000, guid: ${tmpGuid}, type: 3}`, '  m_text: SlotDef',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab.meta'), `fileFormatVersion: 2\nguid: ${outerGuid}\n`);

    const fSym = '601';
    const fOuter = '701';
    const pSymGo = fold([fSym, '100']);
    const pSymRt = fold([fSym, '101']);
    const pOuterGo = fold([fOuter, '300']);
    const pOuterRt = fold([fOuter, '301']);
    const pSlotGo = fold([fOuter, '310']);
    const pSlotRt = fold([fOuter, '311']);
    const pSlotTmp = fold([fOuter, '312']);

    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &400', 'GameObject:', '  m_Name: Page', '  m_Component:', '  - component: {fileID: 401}',
      '--- !u!224 &401', 'RectTransform:', '  m_GameObject: {fileID: 400}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${pSymRt}}`, `  - {fileID: ${pOuterRt}}`,
      `--- !u!1001 &${fSym}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${artSymGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 401}', '    m_Modifications: []',
      `--- !u!224 &${pSymRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${artSymGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fSym}}`,
      `--- !u!1001 &${fOuter}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${outerGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 401}', '    m_Modifications: []',
      `--- !u!224 &${pOuterRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 301, guid: ${outerGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fOuter}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab.meta'), `fileFormatVersion: 2\nguid: ${pageGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'B4' },
      components: {
        '9:0': { key: 'leafTok', name: 'Leaf', remote: false },
        '9:30': { key: 'outerTok', name: 'Outer', remote: false },
        '9:40': { key: 'artSymTok', name: 'ArtSym', remote: false },
      },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page', children: [{
              id: '1:0', type: 'FRAME', name: 'Page', visible: true, size: { x: 800, y: 600 }, transform: at(0, 0),
              children: [
                { id: '9:40', type: 'SYMBOL', name: 'ArtSym', componentKey: 'artSymTok', visible: true, size: { x: 120, y: 40 }, transform: at(64, 94) },
                {
                  id: '1:2', type: 'INSTANCE', name: 'OuterInst', componentId: '9:30', visible: true, size: { x: 300, y: 120 }, transform: at(0, 0),
                  children: [{
                    id: 'I1:2;9:31', type: 'INSTANCE', name: 'InnerSlot', componentId: '9:0', visible: true, size: { x: 120, y: 30 }, transform: at(0, 0),
                    children: [{
                      id: 'I1:2;9:31;9:1', type: 'TEXT', name: 'Val', visible: true, size: { x: 120, y: 30 }, transform: at(10, 20),
                      textData: { characters: 'NestedVal' }, fontSize: 18,
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: ['textData.characters'], derivedFields: [] },
                    }],
                  }],
                },
              ],
            }],
          },
          {
            id: '0:2', type: 'CANVAS', name: 'Libs', internalOnly: true, children: [
              { id: '9:0', type: 'COMPONENT', name: 'Leaf', componentKey: 'leafTok', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0), children: [{ id: '9:1', type: 'TEXT', name: 'Val', visible: true, size: { x: 80, y: 30 }, transform: at(10, 20), textData: { characters: 'Init' }, fontSize: 16 }] },
              { id: '9:30', type: 'COMPONENT', name: 'Outer', componentKey: 'outerTok', visible: true, size: { x: 300, y: 120 }, transform: at(0, 0), children: [{ id: '9:31', type: 'INSTANCE', name: 'InnerSlot', componentId: '9:0', visible: true, size: { x: 120, y: 30 }, transform: at(0, 0) }] },
            ],
          },
        ],
      },
    }));

    const pairs = [
      [
        ['B4;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-400-0`, ''],
        ['artSymTok', '', `GlobalObjectId_V1-1-${artSymGuid}-100-0`, ''],
        ['outerTok', '', `GlobalObjectId_V1-1-${outerGuid}-300-0`, ''],
        ['outerTok/9:31', '', 'pass', ''],
        ['outerTok/9:31;9:1', '', `GlobalObjectId_V1-1-${outerGuid}-310-0`, ''],
        ['outerTok/9:31;9:1', 'textData.characters', `GlobalObjectId_V1-1-${outerGuid}-312-0`, 'm_text'],
      ],
      [
        ['SYMBOL', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
        ['SYMBOL', 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
        ['TEXT', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
        ['TEXT', 'name', 'type:1', 'm_Name'],
      ],
    ];
    const records = [
      ['B4;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-400-0`, ''],
      ['B4;9:40', '', `GlobalObjectId_V1-1-${pageGuid}-${pSymGo}-0`, ''],
      ['B4;1:2', '', `GlobalObjectId_V1-1-${pageGuid}-${pOuterGo}-0`, ''],
    ];

    const syncAns = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, doc: 0 });
    assert.equal(syncAns.ok, true, syncAns.error);

    const symX = syncAns.ops.find(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSymRt}-0` && o.property === 'm_AnchoredPosition.x');
    const symY = syncAns.ops.find(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSymRt}-0` && o.property === 'm_AnchoredPosition.y');
    assert.equal(symX?.value, 64, 'artboard-placed SYMBOL emits own m_AnchoredPosition.x');
    assert.equal(symY?.value, 94, 'artboard-placed SYMBOL emits own m_AnchoredPosition.y');
    assert.deepEqual(symX?.frame?.self, [120, 40], 'artboard-placed SYMBOL emits Figma frame.self');

    const slotText = syncAns.ops.find(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSlotTmp}-0` && o.property === 'm_text');
    assert.equal(slotText?.value?.characters, 'NestedVal', 'overridden text on derivedSlotMasterOf still emits');
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSlotRt}-0` && o.property === 'm_AnchoredPosition.x'),
      false,
      'inherited type:224 transform does not overwrite derivedSlotMasterOf prefab internal',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSlotGo}-0` && o.property === 'm_Name'),
      false,
      'inherited type:1 m_Name does not overwrite derivedSlotMasterOf prefab internal',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION totality: 0-ary constant fields (=true/=false), derived preservation, and pre-part I-K1/unowned', () => {
  // 1. parseRows validates =primitive and rejects invalid constant =nope
  const good = parseRows([[['k', '=true', 'type:1', 'm_IsActive'], ['k', '=false', 'type:1', 'm_IsActive']]], { type: () => true });
  assert.equal(good.faults.length, 0);
  const bad = parseRows([[['k', '=nope', 'type:1', 'm_IsActive']]], { type: () => true });
  assert.equal(bad.faults.length, 1);
  assert.equal(bad.faults[0].kind, 'bad-row');

  // 2. Derived preserved when unclaimed + pre-part inherited/unowned without missing-part + const rule
  const sourceIR = {
    nodes: [
      { id: 'M', parent: null, order: 0, names: [{ key: 'm', reach: 'spec' }], facts: {} },
      { id: 'MC', parent: 'M', order: 0, anchor: true, names: [{ key: 'mc', reach: 'spec' }, { key: 't', reach: 'gen' }], facts: {} },
      { id: 'I', parent: null, from: 'M', order: 0, names: [{ key: 'i', reach: 'spec' }, { key: 't', reach: 'gen' }], facts: { sz: { set: 44, derived: true } } },
      { id: 'IC', parent: 'I', from: 'MC', order: 0, names: [{ key: 'mc', reach: 'comp' }, { key: 't', reach: 'gen' }], facts: { sz: { set: 20, derived: true }, vis: { set: true, inherited: true } } },
      { id: 'B', parent: null, order: 1, names: [{ key: 'b', reach: 'spec' }, { key: 't', reach: 'gen' }], facts: { vis: { set: true, inherited: true } } },
    ],
  };
  const targetIR = {
    nodes: [
      { id: 'uM', parent: null, order: 0, parts: {} },
      { id: 'uMC', parent: 'uM', from: null, order: 0, parts: { rt: 'uMC_rt' } },
      { id: 'uI', parent: null, from: 'uM', order: 0, parts: { rt: 'uI_rt' } },
      { id: 'uIC', parent: 'uI', from: 'uMC', order: 0, parts: { rt: 'uIC_rt' } },
      { id: 'uB', parent: null, order: 0, parts: {} },
    ],
  };
  const rules = [[
    ['m', '', '=uM', ''],
    ['mc', '', '=uMC', ''],
    ['i', '', '=uI', ''],
    ['b', '', '=uB', ''],
    ['mc', '=true', '.', 'm_IsActive'],
    ['mc', '=false', './rt', 'm_RaycastTarget'],
    ['t', 'sz', './rt', 'm_Size'],
    ['t', 'vis', './missingPart', 'm_Enabled'],
  ]];
  const res = reconcile(sourceIR, targetIR, rules, { records: [['I', 'uI']], written: [] });
  assert.equal(res.faults.filter(f => f.kind === 'missing-part').length, 0, 'inherited/unowned ./missingPart filtered pre-part');
  assert.ok(res.suppressed.some(s => s.kind === 'inherited' && s.source === 'IC' && s.tattr === 'm_Enabled'), 'inherited missing part suppressed as inherited');
  assert.ok(res.suppressed.some(s => s.kind === 'unowned' && s.source === 'B' && s.tattr === 'm_Enabled'), 'unowned missing part suppressed as unowned');
  assert.ok(res.plan.puts.some(p => p.target.node === 'uI_rt' && p.attr === 'm_Size' && p.v === 44), 'derived on Prefab root kept');
  assert.ok(res.plan.puts.some(p => p.target.node === 'uIC_rt' && p.attr === 'm_Size' && p.v === 20), 'unclaimed derived on internal member preserved');
  assert.ok(res.plan.puts.some(p => p.target.node === 'uIC' && p.attr === 'm_IsActive' && p.v === true), 'const =true rule emitted');
  assert.ok(res.plan.puts.some(p => p.target.node === 'uIC_rt' && p.attr === 'm_RaycastTarget' && p.v === false), 'const =false rule emitted');
  assert.equal(res.plan.puts.some(p => p.target.node === 'uMC' || p.target.node === 'uMC_rt'), false, 'anchor master emits no const puts');
});

test('REGRESSION axioms 1 & 2: nested INSTANCE transform compares against slotMaster and zero-delta derivedFields stay inherited', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-axioms12-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const leafGuid = '1'.repeat(32);
    const outerGuid = '2'.repeat(32);
    const pageGuid = '3'.repeat(32);
    const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
    const mirrorFlip = x => ({ m00: -1, m01: 0, m02: x, m10: 0, m11: 1, m12: 48 });

    fs.writeFileSync(path.join(proj, 'Assets', 'Leaf.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: Leaf', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children: []',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Leaf.prefab.meta'), `fileFormatVersion: 2\nguid: ${leafGuid}\n`);

    const slotGo = fold(['150', '100']);
    const slotRt = fold(['150', '101']);
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &200', 'GameObject:', '  m_Name: Outer', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${slotRt}}`, '  - {fileID: 211}', '  - {fileID: 216}',
      `--- !u!1001 &150`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${leafGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      `--- !u!224 &${slotRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${leafGuid}, type: 3}`, '  m_PrefabInstance: {fileID: 150}',
      '--- !u!1 &210', 'GameObject:', '  m_Name: Arrow', '  m_Component:', '  - component: {fileID: 211}',
      '--- !u!224 &211', 'RectTransform:', '  m_GameObject: {fileID: 210}', '  m_Father: {fileID: 201}', '  m_Children: []',
      '--- !u!1 &215', 'GameObject:', '  m_Name: LayoutWrapper', '  m_Component:', '  - component: {fileID: 216}',
      '--- !u!224 &216', 'RectTransform:', '  m_GameObject: {fileID: 215}', '  m_Father: {fileID: 201}', '  m_Children:', '  - {fileID: 221}',
      '--- !u!1 &220', 'GameObject:', '  m_Name: WrappedChild', '  m_Component:', '  - component: {fileID: 221}',
      '--- !u!224 &221', 'RectTransform:', '  m_GameObject: {fileID: 220}', '  m_Father: {fileID: 216}', '  m_Children: []',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab.meta'), `fileFormatVersion: 2\nguid: ${outerGuid}\n`);

    const fOuter = '501';
    const pOuterGo = fold([fOuter, '200']);
    const pOuterRt = fold([fOuter, '201']);
    const pSlotGo = fold([fOuter, slotGo]);
    const pSlotRt = fold([fOuter, slotRt]);
    const pArrowGo = fold([fOuter, '210']);
    const pArrowRt = fold([fOuter, '211']);
    const pWrappedGo = fold([fOuter, '220']);
    const pWrappedRt = fold([fOuter, '221']);
    const fIndep = '502';
    const pIndepGo = fold([fIndep, '100']);
    const pIndepRt = fold([fIndep, '101']);

    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &300', 'GameObject:', '  m_Name: Page', '  m_Component:', '  - component: {fileID: 301}',
      '--- !u!224 &301', 'RectTransform:', '  m_GameObject: {fileID: 300}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${pOuterRt}}`, '  - {fileID: 311}',
      `--- !u!1001 &${fOuter}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${outerGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 301}', '    m_Modifications: []',
      `--- !u!224 &${pOuterRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 201, guid: ${outerGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fOuter}}`,
      '--- !u!1 &310', 'GameObject:', '  m_Name: PlainHolder', '  m_Component:', '  - component: {fileID: 311}',
      '--- !u!224 &311', 'RectTransform:', '  m_GameObject: {fileID: 310}', '  m_Father: {fileID: 301}', '  m_Children:', `  - {fileID: ${pIndepRt}}`,
      `--- !u!1001 &${fIndep}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${leafGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 311}', '    m_Modifications: []',
      `--- !u!224 &${pIndepRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${leafGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fIndep}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab.meta'), `fileFormatVersion: 2\nguid: ${pageGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'AX12' },
      components: {
        '9:0': { key: 'leafTok', name: 'Leaf', remote: false },
        '9:10': { key: 'outerTok', name: 'Outer', remote: false },
        '9:20': { key: 'holderTok', name: 'Holder', remote: false },
      },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page', children: [{
              id: '1:0', type: 'FRAME', name: 'Page', visible: true, size: { x: 800, y: 600 }, transform: at(0, 0),
              children: [
                {
                  id: '1:1', type: 'INSTANCE', name: 'OuterInst', componentId: '9:10', visible: true, size: { x: 500, y: 120 }, transform: at(10, 20),
                  children: [
                    {
                      id: 'I1:1;9:11', type: 'INSTANCE', name: 'NestedSlot', componentId: '9:0', visible: true, size: { x: 80, y: 30 }, transform: at(12, 34),
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] },
                    },
                    {
                      id: 'I1:1;9:12', type: 'FRAME', name: 'Arrow', visible: true, size: { x: 24, y: 24 }, transform: mirrorFlip(425),
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: ['transform'] },
                    },
                    {
                      id: 'I1:1;9:13', type: 'FRAME', name: 'WrappedChild', visible: true, size: { x: 24, y: 20 }, transform: at(707, 10),
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: ['transform'] },
                    },
                  ],
                },
                {
                  id: '1:2', type: 'INSTANCE', name: 'PlainHolder', componentId: '9:20', visible: true, size: { x: 400, y: 200 }, transform: at(50, 60),
                  children: [
                    {
                      id: 'I1:2;9:21', type: 'INSTANCE', name: 'IndepChild', componentId: '9:0', visible: false, size: { x: 80, y: 30 }, transform: at(77, 88),
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] },
                    },
                  ],
                },
              ],
            }],
          },
          {
            id: '0:2', type: 'CANVAS', name: 'Libs', internalOnly: true, children: [
              { id: '9:0', type: 'COMPONENT', name: 'Leaf', componentKey: 'leafTok', visible: true, size: { x: 80, y: 30 }, transform: at(0, 0) },
              {
                id: '9:10', type: 'COMPONENT', name: 'Outer', componentKey: 'outerTok', visible: true, size: { x: 400, y: 120 }, transform: at(0, 0),
                children: [
                  { id: '9:11', type: 'INSTANCE', name: 'NestedSlot', componentId: '9:0', visible: true, size: { x: 80, y: 30 }, transform: at(12, 34) },
                  { id: '9:12', type: 'FRAME', name: 'Arrow', visible: true, size: { x: 24, y: 24 }, transform: mirrorFlip(325) },
                  { id: '9:13', type: 'FRAME', name: 'WrappedChild', visible: true, size: { x: 24, y: 20 }, transform: at(10, 10) },
                ],
              },
              {
                id: '9:20', type: 'COMPONENT', name: 'Holder', componentKey: 'holderTok', visible: true, size: { x: 400, y: 200 }, transform: at(0, 0),
                children: [
                  { id: '9:21', type: 'INSTANCE', name: 'IndepChild', componentId: '9:0', visible: false, size: { x: 80, y: 30 }, transform: at(77, 88) },
                ],
              },
            ],
          },
        ],
      },
    }));

    const pairs = [
      [
        ['AX12;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-300-0`, ''],
        ['leafTok', '', `GlobalObjectId_V1-1-${leafGuid}-100-0`, ''],
        ['outerTok', '', `GlobalObjectId_V1-1-${outerGuid}-200-0`, ''],
        ['outerTok/9:11', '', `GlobalObjectId_V1-1-${outerGuid}-${slotGo}-0`, ''],
        ['outerTok/9:12', '', `GlobalObjectId_V1-1-${outerGuid}-210-0`, ''],
        ['outerTok/9:13', '', `GlobalObjectId_V1-1-${outerGuid}-220-0`, ''],
      ],
      [
        ['INSTANCE', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
        ['INSTANCE', 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
        ['INSTANCE', 'visible', 'type:1', 'm_IsActive'],
        ['FRAME', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
        ['FRAME', 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
        ['FRAME', 'transform', 'type:224', 'm_LocalRotation'],
        ['FRAME', 'transform', 'type:224', 'm_LocalScale.x'],
      ],
    ];
    const records = [
      ['AX12;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-300-0`, ''],
      ['AX12;1:1', '', `GlobalObjectId_V1-1-${pageGuid}-${pOuterGo}-0`, ''],
      ['AX12;1:1;9:11', '', `GlobalObjectId_V1-1-${pageGuid}-${pSlotGo}-0`, ''],
      ['AX12;1:1;9:12', '', `GlobalObjectId_V1-1-${pageGuid}-${pArrowGo}-0`, ''],
      ['AX12;1:1;9:13', '', `GlobalObjectId_V1-1-${pageGuid}-${pWrappedGo}-0`, ''],
      ['AX12;1:2', '', `GlobalObjectId_V1-1-${pageGuid}-310-0`, ''],
      ['AX12;1:2;9:21', '', `GlobalObjectId_V1-1-${pageGuid}-${pIndepGo}-0`, ''],
    ];

    const writtenOverrides = [
      ['AX12;1:1;9:13', `GlobalObjectId_V1-1-${pageGuid}-${pWrappedRt}-0`, 'm_AnchoredPosition.x'],
    ];
    const syncAns = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, writtenOverrides, doc: 0 });
    assert.equal(syncAns.ok, true, syncAns.error);

    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pOuterRt}-0` && o.property === 'm_AnchoredPosition.x' && o.value === 10),
      true,
      'frame-placed OuterInst keeps own m_AnchoredPosition.x',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pSlotRt}-0` && o.property?.startsWith('m_AnchoredPosition')),
      false,
      'nested INSTANCE NestedSlot matching slotMaster inside PrefabInstance emits 0 m_AnchoredPosition writes',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pIndepRt}-0` && o.property === 'm_AnchoredPosition.x' && o.value === 77),
      true,
      'nested INSTANCE under plain GameObject container (isMember=false) still emits m_AnchoredPosition.x',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pIndepGo}-0` && o.property === 'm_IsActive' && o.value === false),
      true,
      'slot-overridden visible=false under plain GameObject container emits m_IsActive=false',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pWrappedRt}-0` && o.kind === 'set-mod' && o.property === 'm_AnchoredPosition.x'),
      false,
      'wrapped Prefab member suppresses cross-frame gen transform.m02 write',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pWrappedRt}-0` && o.kind === 'revert-mod' && o.property === 'm_AnchoredPosition.x'),
      true,
      'wrapped Prefab member reverts stale writtenOverride on m_AnchoredPosition.x',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pArrowRt}-0` && o.property === 'm_AnchoredPosition.x' && o.value === 425),
      true,
      'changed derived transform.m02 still emits m_AnchoredPosition.x',
    );
    assert.equal(
      syncAns.ops.some(o => o.target === `GlobalObjectId_V1-1-${pageGuid}-${pArrowRt}-0` && (o.property === 'm_AnchoredPosition.y' || o.property === 'm_LocalRotation' || o.property === 'm_LocalScale.x')),
      false,
      'unchanged coarse derivedFields transform cells (m00..m12) stay inherited and emit 0 writes',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION placement-box edge unification: N-to-1 prefab root size syncs alongside pos, slot member suppresses size, and single-axis claim locks only claimed axis', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-edge-size-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const btnGuid = '4'.repeat(32);
    const outerGuid = '5'.repeat(32);
    const pageGuid = '6'.repeat(32);
    const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });

    const imgScript = 'fe87c0e1cc204ed48ad3b37840f39efc';
    const redFill = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }];

    // Shared 64x64 Unity Prefab (many-to-one target for both 32x32 Tips_icon and 84x84 IconBtn)
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnIcon.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100', 'GameObject:', '  m_Name: Btn_Icon', '  m_Component:', '  - component: {fileID: 101}', '  - component: {fileID: 102}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children: []',
      '  m_SizeDelta: {x: 64, y: 64}',
      '--- !u!114 &102', 'MonoBehaviour:', '  m_GameObject: {fileID: 100}', `  m_Script: {fileID: 11500000, guid: ${imgScript}, type: 3}`,
      '  m_Color: {r: 0, g: 0, b: 1, a: 1}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnIcon.prefab.meta'), `fileFormatVersion: 2\nguid: ${btnGuid}\n`);

    const slotGo = fold(['150', '100']);
    const slotRt = fold(['150', '101']);
    const slotImg = fold(['150', '102']);
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &200', 'GameObject:', '  m_Name: Outer', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 0}', '  m_Children:', `  - {fileID: ${slotRt}}`,
      `--- !u!1001 &150`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${btnGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      `--- !u!224 &${slotRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: 150}`,
      `--- !u!114 &${slotImg} stripped`, 'MonoBehaviour:', `  m_CorrespondingSourceObject: {fileID: 102, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: 150}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Outer.prefab.meta'), `fileFormatVersion: 2\nguid: ${outerGuid}\n`);

    const fOuter = '501';
    const pOuterGo = fold([fOuter, '200']);
    const pOuterRt = fold([fOuter, '201']);
    const pSlotGo = fold([fOuter, slotGo]);
    const pSlotRt = fold([fOuter, slotRt]);
    const pSlotImg = fold([fOuter, slotImg]);
    const fTop = '601';
    const pTopGo = fold([fTop, '100']);
    const pTopRt = fold([fTop, '101']);
    const pTopImg = fold([fTop, '102']);
    const fTips = '701';
    const pTipsGo = fold([fTips, '100']);
    const pTipsRt = fold([fTips, '101']);
    const pTipsImg = fold([fTips, '102']);
    const fLock = '801';
    const pLockGo = fold([fLock, '100']);
    const pLockRt = fold([fLock, '101']);

    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab'), [
      '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &300', 'GameObject:', '  m_Name: Page', '  m_Component:', '  - component: {fileID: 301}',
      '--- !u!224 &301', 'RectTransform:', '  m_GameObject: {fileID: 300}', '  m_Father: {fileID: 0}', '  m_Children:',
      `  - {fileID: ${pOuterRt}}`, `  - {fileID: ${pTopRt}}`, '  - {fileID: 311}', `  - {fileID: ${pLockRt}}`,
      `--- !u!1001 &${fOuter}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${outerGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 301}', '    m_Modifications: []',
      `--- !u!224 &${pOuterRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 201, guid: ${outerGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fOuter}}`,
      `--- !u!1001 &${fTop}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${btnGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 301}', '    m_Modifications: []',
      `--- !u!224 &${pTopRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fTop}}`,
      `--- !u!114 &${pTopImg} stripped`, 'MonoBehaviour:', `  m_CorrespondingSourceObject: {fileID: 102, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fTop}}`,
      '--- !u!1 &310', 'GameObject:', '  m_Name: PlainHolder', '  m_Component:', '  - component: {fileID: 311}',
      '--- !u!224 &311', 'RectTransform:', '  m_GameObject: {fileID: 310}', '  m_Father: {fileID: 301}', '  m_Children:', `  - {fileID: ${pTipsRt}}`,
      `--- !u!1001 &${fTips}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${btnGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 311}', '    m_Modifications: []',
      `--- !u!224 &${pTipsRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fTips}}`,
      `--- !u!114 &${pTipsImg} stripped`, 'MonoBehaviour:', `  m_CorrespondingSourceObject: {fileID: 102, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fTips}}`,
      `--- !u!1001 &${fLock}`, 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${btnGuid}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 301}', '    m_Modifications: []',
      `--- !u!224 &${pLockRt} stripped`, 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${btnGuid}, type: 3}`, `  m_PrefabInstance: {fileID: ${fLock}}`,
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Page.prefab.meta'), `fileFormatVersion: 2\nguid: ${pageGuid}\n`);

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'ESZ' },
      components: {
        '9:1': { key: 'tipsTok', name: 'TipsIcon', remote: false },
        '9:2': { key: 'iconBtnTok', name: 'IconBtn', remote: false },
        '9:10': { key: 'outerTok', name: 'Outer', remote: false },
        '9:20': { key: 'holderTok', name: 'Holder', remote: false },
      },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
          {
            id: '0:1', type: 'CANVAS', name: 'Page', children: [{
              id: '1:0', type: 'FRAME', name: 'Page', visible: true, size: { x: 800, y: 600 }, transform: at(0, 0),
              children: [
                {
                  id: '1:1', type: 'INSTANCE', name: 'OuterInst', componentId: '9:10', visible: true, size: { x: 300, y: 120 }, transform: at(10, 20),
                  children: [
                    { id: 'I1:1;9:11', type: 'INSTANCE', name: 'NestedSlot', componentId: '9:1', visible: true, size: { x: 32, y: 32 }, transform: at(12, 34), fillPaints: redFill,
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] } },
                  ],
                },
                // Top-level instance matching 84x84 Figma master, mapped N-to-1 to 64x64 BtnIcon.prefab
                { id: '1:2', type: 'INSTANCE', name: 'IconBtn84', componentId: '9:2', visible: true, size: { x: 84, y: 84 }, transform: at(100, 20),
                  provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] } },
                // Nested Figma instance under plain GO holder (Tips_icon topology: matches 32x32 + red fill of Figma master, mapped to 64x64 blue BtnIcon.prefab)
                {
                  id: '1:3', type: 'INSTANCE', name: 'PlainHolder', componentId: '9:20', visible: true, size: { x: 181, y: 50 }, transform: at(50, 60),
                  children: [
                    { id: 'I1:3;9:21', type: 'INSTANCE', name: 'Tips_icon', componentId: '9:1', visible: true, size: { x: 32, y: 32 }, transform: at(149, 9), fillPaints: redFill,
                      provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] } },
                  ],
                },
                // Top-level instance with single-axis claim on m_SizeDelta.x (HorizontalLayoutGroup)
                { id: '1:4', type: 'INSTANCE', name: 'LockedXBtn', componentId: '9:2', visible: true, size: { x: 84, y: 50 }, transform: at(220, 20),
                  provenance: { hasProvenance: true, propFields: [], overriddenFields: [], derivedFields: [] } },
              ],
            }],
          },
          {
            id: '0:2', type: 'CANVAS', name: 'Libs', internalOnly: true, children: [
              { id: '9:1', type: 'COMPONENT', name: 'TipsIcon', componentKey: 'tipsTok', visible: true, size: { x: 32, y: 32 }, transform: at(0, 0), fillPaints: redFill },
              { id: '9:2', type: 'COMPONENT', name: 'IconBtn', componentKey: 'iconBtnTok', visible: true, size: { x: 84, y: 84 }, transform: at(0, 0) },
              {
                id: '9:10', type: 'COMPONENT', name: 'Outer', componentKey: 'outerTok', visible: true, size: { x: 300, y: 120 }, transform: at(0, 0),
                children: [{ id: '9:11', type: 'INSTANCE', name: 'NestedSlot', componentId: '9:1', visible: true, size: { x: 32, y: 32 }, transform: at(12, 34), fillPaints: redFill }],
              },
              {
                id: '9:20', type: 'COMPONENT', name: 'Holder', componentKey: 'holderTok', visible: true, size: { x: 181, y: 50 }, transform: at(0, 0),
                children: [{ id: '9:21', type: 'INSTANCE', name: 'Tips_icon', componentId: '9:1', visible: true, size: { x: 32, y: 32 }, transform: at(149, 9), fillPaints: redFill }],
              },
            ],
          },
        ],
      },
    }));

    const pairs = [[
      ['ESZ;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-300-0`, ''],
      ['tipsTok', '', `GlobalObjectId_V1-1-${btnGuid}-100-0`, ''],
      ['iconBtnTok', '', `GlobalObjectId_V1-1-${btnGuid}-100-0`, ''],
      ['outerTok', '', `GlobalObjectId_V1-1-${outerGuid}-200-0`, ''],
      ['outerTok/9:11', '', `GlobalObjectId_V1-1-${outerGuid}-${slotGo}-0`, ''],
      ['INSTANCE', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
      ['INSTANCE', 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
      ['INSTANCE', 'size.x', 'type:224', 'm_SizeDelta.x'],
      ['INSTANCE', 'size.y', 'type:224', 'm_SizeDelta.y'],
      ['INSTANCE', 'fillPaints', `type:114:${imgScript}`, 'm_Color'],
    ]];
    const records = [
      ['ESZ;1:0', '', `GlobalObjectId_V1-1-${pageGuid}-300-0`, ''],
      ['ESZ;1:1', '', `GlobalObjectId_V1-1-${pageGuid}-${pOuterGo}-0`, ''],
      ['ESZ;1:1;9:11', '', `GlobalObjectId_V1-1-${pageGuid}-${pSlotGo}-0`, ''],
      ['ESZ;1:2', '', `GlobalObjectId_V1-1-${pageGuid}-${pTopGo}-0`, ''],
      ['ESZ;1:3', '', `GlobalObjectId_V1-1-${pageGuid}-310-0`, ''],
      ['ESZ;1:3;9:21', '', `GlobalObjectId_V1-1-${pageGuid}-${pTipsGo}-0`, ''],
      ['ESZ;1:4', '', `GlobalObjectId_V1-1-${pageGuid}-${pLockGo}-0`, ''],
    ];
    const lockRtGid = `GlobalObjectId_V1-1-${pageGuid}-${pLockRt}-0`;
    const claims = [{ target: lockRtGid, prop: 'm_SizeDelta.x', reason: 'HorizontalLayoutGroup' }];

    const syncAns = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, claims, doc: 0 });
    assert.equal(syncAns.ok, true, syncAns.error);

    const topRtGid = `GlobalObjectId_V1-1-${pageGuid}-${pTopRt}-0`;
    assert.equal(syncAns.ops.find(o => o.target === topRtGid && o.property === 'm_SizeDelta.x')?.value, 84, 'top-level N-to-1 instance emits m_SizeDelta.x=84');
    assert.equal(syncAns.ops.find(o => o.target === topRtGid && o.property === 'm_SizeDelta.y')?.value, 84, 'top-level N-to-1 instance emits m_SizeDelta.y=84');

    const tipsRtGid = `GlobalObjectId_V1-1-${pageGuid}-${pTipsRt}-0`;
    const tipsImgGid = `GlobalObjectId_V1-1-${pageGuid}-${pTipsImg}-0`;
    assert.equal(syncAns.ops.find(o => o.target === tipsRtGid && o.property === 'm_AnchoredPosition.x')?.value, 149, 'standalone Tips_icon under plain GO emits m_AnchoredPosition.x=149');
    assert.equal(syncAns.ops.find(o => o.target === tipsRtGid && o.property === 'm_SizeDelta.x')?.value, 32, 'standalone Tips_icon under plain GO emits m_SizeDelta.x=32');
    assert.equal(syncAns.ops.find(o => o.target === tipsRtGid && o.property === 'm_SizeDelta.y')?.value, 32, 'standalone Tips_icon under plain GO emits m_SizeDelta.y=32');
    assert.deepEqual(syncAns.ops.find(o => o.target === tipsImgGid && o.property === 'm_Color')?.value?.layers?.[0]?.color, { r: 1, g: 0, b: 0, a: 1 },
      'non-geometry inherited field (m_Color) ALSO emits on N-to-1 Prefab root');

    const slotRtGid = `GlobalObjectId_V1-1-${pageGuid}-${pSlotRt}-0`;
    const slotImgGid = `GlobalObjectId_V1-1-${pageGuid}-${pSlotImg}-0`;
    assert.equal(syncAns.ops.some(o => o.target === slotRtGid && (o.property === 'm_SizeDelta.x' || o.property === 'm_SizeDelta.y')), false,
      'internal Prefab slot member still suppresses generic m_SizeDelta');
    assert.equal(syncAns.ops.some(o => o.target === slotImgGid && o.property === 'm_Color'), false,
      'internal Prefab slot member still suppresses generic m_Color');

    assert.equal(syncAns.ops.some(o => o.target === lockRtGid && o.property === 'm_SizeDelta.x'), false, 'single-axis claimed m_SizeDelta.x stays suppressed');
    assert.equal(syncAns.ops.find(o => o.target === lockRtGid && o.property === 'm_SizeDelta.y')?.value, 50, 'unclaimed m_SizeDelta.y still syncs under single-axis lock');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('template variants may describe one shared nested slot, actual instances cannot', () => {
  const node = (id, parent = null, from = null) => ({ id, parent, from, order: 0,
    names: [{ key: id, reach: 'spec' }], facts: {} });
  const target = { nodes: [node('tab'), node('badge'), node('slot', 'tab', 'badge')] };
  const rules = [[['on', '', '=tab', ''], ['off', '', '=tab', ''], ['dot', '', '=badge', '']]];
  for (const anchor of [true, false]) {
    const nodes = [node('on'), node('off'), node('dot'), node('a', 'on', 'dot'), node('b', 'off', 'dot')];
    const out = reconcile({ nodes: nodes.map(n => ({ ...n, anchor })) }, target, rules, {});
    assert.equal(out.faults.filter(x => x.kind === 'ambiguous').length, anchor ? 0 : 2);
    assert.equal(out.plan.pairs.filter(([, t]) => t === 'slot').length, anchor ? 2 : 0);
  }
});

test('component member derivation is invariant under key relabelling and row permutations', () => {
  const target = { nodes: [{ id: 'P' }, { id: 'M1' }, { id: 'M2' },
    { id: 'A', parent: 'P', from: 'M1' }, { id: 'B', parent: 'P', from: 'M2' }] };
  const pair = (key, master) => [key, '', '=' + master, ''];
  const run = (names, tables, ownership = {}) => reconcile({ nodes: [
    { id: 'p', names: [{ key: 'p', reach: 'spec' }] },
    { id: 'c', parent: 'p', names: [{ key: 'c', reach: 'spec' }, ...names] },
  ] }, target, [[pair('p', 'P'), ...tables[0]], ...tables.slice(1)], ownership);

  const comp = (key, role = 'member') => ({ key, reach: 'comp', role });
  const baseline = run([comp('C/c')], [[pair('C/c', 'M1'), pair('C/c', 'M2')]]);
  assert.deepEqual(baseline.faults, [{ kind: 'conflict', source: 'c', targets: ['M1', 'M2'] }]);
  assert.deepEqual(baseline.plan.pairs, [['p', 'P', 'rule']]);
  assert.deepEqual(baseline.plan.creates, []);
  for (const key of ['C/c', 'C_c']) {
    for (const name of [comp(key), { key, reach: 'comp' }]) {
      const a = pair(key, 'M1'), b = pair(key, 'M2');
      assert.deepEqual(run([name], [[a, b]]), baseline);
      assert.deepEqual(run([name], [[b, a]]), baseline);
      const out = run([name], [[b, b], [a, b]]);
      assert.deepEqual(out.faults, []);
      assert.deepEqual(out.plan.pairs, [['c', 'B', 'derived'], ['p', 'P', 'rule']]);
      assert.equal(out.suppressed.length, 4, 'repeated rows still count as suppressed direct bindings');
    }
  }

  const names = [comp('library/root', 'root'), comp('member'), comp('fallback')];
  const a = pair('member', 'M1'), b = pair('member', 'M2');
  const ranked = run(names, [[pair('library/root', 'M2'), pair('fallback', 'M2')], [a]]);
  assert.deepEqual(ranked.faults, []);
  assert.deepEqual(ranked.plan.pairs, [['c', 'A', 'derived'], ['p', 'P', 'rule']]);
  const fallback = run(names, [[pair('member', 'missing')], [b]]);
  assert.deepEqual(fallback.plan.pairs, [['c', 'B', 'derived'], ['p', 'P', 'rule']]);
  const inherited = reconcile({ nodes: [
    { id: 'p', names: [{ key: 'p', reach: 'spec' }] },
    { id: 'm', names: [{ key: 'm', reach: 'spec' }] },
    { id: 'c', parent: 'p', from: 'm', names: [comp('library/root', 'root')] },
  ] }, target, [[pair('p', 'P'), pair('m', 'M1'), pair('library/root', 'M2')]], {});
  assert.deepEqual(inherited.faults, []);
  assert.deepEqual(inherited.plan.pairs, [['c', 'A', 'derived'], ['m', 'M1', 'rule'], ['p', 'P', 'rule']]);
  const direct = run(names, [[a, b, pair('c', 'B')]]);
  assert.deepEqual(direct.faults, []);
  assert.deepEqual(direct.plan.pairs, [['c', 'B', 'rule'], ['p', 'P', 'rule']]);
  const recorded = run(names, [[a, b]], { records: [['c', 'A']] });
  assert.deepEqual(recorded.faults, []);
  assert.deepEqual(recorded.plan.pairs, [['c', 'A', 'record'], ['p', 'P', 'rule']]);
  const placed = run(names, [[a, b, ['c', '', '^P', '']]]);
  assert.deepEqual(placed.faults, []);
  assert.deepEqual(placed.plan.creates.map(x => x.seed), ['c']);
});

test('nested instances carry a member name in the outer scope and a root name in their own scope', async () => {
  const { sourceBaseOf } = await import('../shell/unity-sync.mjs');
  const component = (token, key = token) => ({ at: 'component', token, key });
  const outer = { node: { type: 'INSTANCE', component: 'lib/outer' }, children: [],
    names: [{ at: 'own', key: 'p' }, component('lib/outer')] };
  const inner = { node: { type: 'INSTANCE', component: 'lib/inner' }, parent: outer,
    names: [{ at: 'own', key: 'c' }, component('lib/outer', 'lib/outer/c'), component('lib/inner')] };
  outer.children.push(inner);
  const ws = { sessions: [{ index: { all: [outer, inner] } }], authoritative: new Map() };
  const child = sourceBaseOf({ ws }).nodes.find(n => n.id === 'c');
  assert.deepEqual(child.names.filter(n => n.reach === 'comp').map(n => [n.key, n.role]),
    [['lib/outer/c', 'member'], ['lib/inner', 'root']]);
});

import test from 'node:test';
import { dispatch, isInvoked } from '../shell/cli.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { fold } from '../backend/unity/ids.mjs';
import { cellsOf } from '../frontend/figma/figma.mjs';
import { unzip } from '../frontend/figma/zip.mjs';
import { parseUnityYaml } from '../backend/unity/yaml.mjs';
import { renderDocument } from '../render/figma-render.mjs';
import { ensurePinnedTool } from '../e2e/tool-pins.mjs';
import { loadPrefab } from '../e2e/prefab-file.mjs';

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
  assert.ok(hasGraphConstraint('F2U.Paints'));
  assert.ok(hasGraphConstraint('F2U.Vector'));
  assert.ok(hasGraphConstraint('F2U.Stroke'));
  assert.ok(hasGraphConstraint('F2U.Effect'));
  assert.ok(hasGraphConstraint('F2U.Fill'));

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

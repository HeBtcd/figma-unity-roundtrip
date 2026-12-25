import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRestoreBundle } from 'figma-adapter/restore/restore-bundle';
import { dispatch } from '../shell/cli.mjs';
import { exportDesign, planExportDesign, translateArtifact } from '../shell/translate.mjs';
import { readPrefab } from '../shell/recipes/read-prefab.mjs';
import { RESTORE_BUNDLE_SCHEMA } from 'figma-adapter/restore/design-import-plan';

const PREFAB_YAML = String.raw`%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &10
GameObject:
  m_Component:
  - component: {fileID: 11}
  - component: {fileID: 12}
  m_Name: Card
  m_IsActive: 1
--- !u!224 &11
RectTransform:
  m_GameObject: {fileID: 10}
  m_Children:
  - {fileID: 21}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0, y: 1}
  m_AnchorMax: {x: 0, y: 1}
  m_Pivot: {x: 0, y: 1}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 320, y: 120}
--- !u!114 &12
MonoBehaviour:
  m_GameObject: {fileID: 10}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 0.2, g: 0.3, b: 0.4, a: 1}
  m_Enabled: 1
--- !u!1 &20
GameObject:
  m_Component:
  - component: {fileID: 21}
  - component: {fileID: 22}
  m_Name: Title
  m_IsActive: 1
--- !u!224 &21
RectTransform:
  m_GameObject: {fileID: 20}
  m_Children: []
  m_Father: {fileID: 11}
  m_AnchorMin: {x: 0, y: 1}
  m_AnchorMax: {x: 0, y: 1}
  m_Pivot: {x: 0, y: 1}
  m_AnchoredPosition: {x: 16, y: -16}
  m_SizeDelta: {x: 200, y: 32}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 20}
  m_Script: {fileID: 11500000, guid: f4688fdb7df04437aeb418b961361dc5, type: 3}
  m_text: Hello FUR
  m_fontSize: 24
  m_fontColor: {r: 1, g: 1, b: 1, a: 1}
  m_Enabled: 1
`;

test('capabilities advertises half-duplex directions and agent rule/export commands', () => {
  const res = dispatch({ command: 'capabilities' });
  assert.equal(res.ok, true);
  assert.equal(res.halfDuplex, true);
  assert.deepEqual(res.directions, ['figma-to-unity', 'unity-to-figma']);
  for (const cmd of ['status', 'tree', 'fields', 'sync', 'add', 'preview', 'render-ir', 'translate', 'export-design', 'plan-export', 'patch-rules']) {
    assert.ok(Object.hasOwn(res.commands, cmd), `missing command ${cmd}`);
  }
});

test('patch-rules validates tuples, removes matching rows, deduplicates adds, and fails closed on bad targets', () => {
  const base = [
    ['TEXT', 'name', 'type:1', 'm_Name'],
    ['FRAME', '', 'pass', ''],
  ];
  const good = dispatch({
    command: 'patch-rules',
    rows: base,
    remove: [['FRAME', '', 'pass', '']],
    add: [
      ['TEXT', 'name', 'type:1', 'm_Name'],
      ['TEXT', 'visible', 'type:1', 'm_IsActive'],
    ],
  });
  assert.equal(good.ok, true);
  assert.equal(good.faults.length, 0);
  assert.equal(good.removed.length, 1);
  assert.deepEqual(good.added, [['TEXT', 'visible', 'type:1', 'm_IsActive']]);
  assert.deepEqual(good.rows, [
    ['TEXT', 'name', 'type:1', 'm_Name'],
    ['TEXT', 'visible', 'type:1', 'm_IsActive'],
  ]);

  const bad = dispatch({
    command: 'patch-rules',
    rows: base,
    add: [['TEXT', 'name', 'invalid:bogus', 'm_Name']],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.faults.length, 1);
  assert.equal(bad.rows.length, 2);
});

test('a rule patch validates the resulting table and never returns a partial change', () => {
  const a = ['frame', '', 'type:224', ''];
  const b = ['card', '', 'type:224', ''];
  const invalid = ['caption', 'name', 'invalid:bogus', 'm_Name'];
  const base = [a, b];
  const failed = dispatch({ command: 'patch-rules', rows: base, remove: [a], add: [
    ['TEXT', 'visible', 'type:1', 'm_IsActive'], invalid,
  ] });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.rows, [a, b]);
  assert.deepEqual(failed.added, []);
  assert.deepEqual(failed.removed, []);
  assert.equal(dispatch({ command: 'patch-rules', rows: [invalid] }).ok, false);
  const local = dispatch({ command: 'patch-rules', rows: base, remove: [a] });
  assert.deepEqual(local.rows, [b]);
  assert.deepEqual(base, [a, b]);
});

test('plan-export returns dry-run loss summary without serialized body, and bundle emits restore manifest', () => {
  const req = {
    source: PREFAB_YAML,
    assetName: 'Card',
    config: { viewport: { x: 1920, y: 1080 } },
    bundle: true,
  };
  const plan = dispatch({ command: 'plan-export', ...req }, { planExportDesign });
  assert.equal(plan.ok, true);
  assert.equal(plan.content, undefined);
  assert.equal(plan.report.direction, 'unity-to-figma');
  assert.equal(plan.report.nodes, 2);
  assert.ok(plan.report.omitted.length > 0);
  assert.equal(plan.manifest.schema, RESTORE_BUNDLE_SCHEMA);
  assert.equal(plan.manifest.sources[0].designFile, 'design.json');
  assert.equal(plan.manifest.sources[0].designPath, 'design.json');

  const full = dispatch({ command: 'export-design', ...req }, { exportDesign });
  assert.equal(full.ok, true);
  assert.equal(typeof full.content, 'string');
  const design = JSON.parse(full.content);
  assert.equal(design.document.children[0].children[0].name, 'Card');

  const backToUnity = translateArtifact('figma-to-unity', design.document.children[0].children[0], {
    scale: 1,
    appearance: 'solid',
  });
  const roundRead = readPrefab(backToUnity.content);
  assert.equal(roundRead.nodes.length, 2);
  assert.equal(roundRead.nodes[1].parts.TMP.m_text, 'Hello FUR');
});

test('the downstream restore reader accepts a standalone sprite bundle and rejects missing bytes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fur-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const guid = 'b'.repeat(32);
  const source = PREFAB_YAML.replace('  m_Color:', '  m_Sprite: {fileID: 21300000, guid: ' + guid + ', type: 3}\n  m_Color:');
  const sprites = { [guid]: { fileID: '21300000', extension: 'png' } };
  const req = { source, bundle: true, designFile: 'card.design.json', sprites };
  const { content, report, manifest } = exportDesign(req);
  const design = JSON.parse(content);
  assert.deepEqual(design.images, report.images);
  assert.equal(design.images[guid], 'images/' + guid + '.png');
  assert.equal(design.document.children[0].children[0].fillPaints[0].image.hash, guid);
  fs.writeFileSync(path.join(dir, req.designFile), content);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(loadRestoreBundle(dir).ok, false);
  fs.mkdirSync(path.join(dir, 'images'));
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(dir, report.images[guid]), bytes);
  const restored = loadRestoreBundle(dir);
  assert.equal(restored.ok, true);
  assert.equal(restored.bundle.sources[0].imagesB64[guid], bytes.toString('base64'));
  const unmatched = { ...req, sprites: { [guid]: { fileID: '21300001', extension: 'png' } } };
  assert.deepEqual(JSON.parse(exportDesign(unmatched).content).images, {});
  assert.deepEqual(JSON.parse(exportDesign({ ...req, bundle: false }).content).images, {});
  assert.deepEqual(JSON.parse(exportDesign({ ...req, source: source.replace('  m_Color:', '  m_Type: 1\n  m_Color:') }).content).images, {});
  assert.throws(() => exportDesign({ ...req, sprites: { [guid]: { fileID: '21300000', extension: '../x' } } }), /sprite/);
});

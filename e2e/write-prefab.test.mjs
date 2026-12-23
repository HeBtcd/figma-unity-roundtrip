import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { translateUI } from '../shell/recipes/ugui.mjs';
import { readPrefab } from '../shell/recipes/read-prefab.mjs';
import { writePrefab, writePrefabResult } from '../shell/recipes/write-prefab.mjs';
import { loadPrefab } from './prefab-file.mjs';

const point = (x, y) => ({ x, y });
const bounds = { m_SizeDelta: point(120, 40), m_AnchoredPosition: point(2, -3) };
const one = (parts = {}, attrs = {}) => ({ nodes: [{ id: 'a', attrs, parts: { RectTransform: bounds, ...parts } }] });
const font = { fileID: '11400000', guid: 'a'.repeat(32), type: 2 };
const material = { fileID: '-9223372036854775808', guid: font.guid, type: 2 };
const sprite = { fileID: '9223372036854775807', guid: 'b'.repeat(32), type: 3 };

test('a translated design becomes one new prefab with a closed component graph and literal text', t => {
  const chars = '001: false\r\n--- !u!1 &123\n"开始 🏀" # <b> \\n\t\u0085\u2028\u2029';
  const source = { id: 'root', name: 'false', type: 'FRAME', size: point(128, 50),
    transform: { m02: 12.5, m12: 45 }, children: [
      { id: 'z', name: '001', type: 'TEXT', visible: false, characters: chars,
        fontSize: 13.125, size: point(32.1234567, 17), transform: { m02: -3, m12: 5 } },
      { id: 'a', name: 'empty', type: 'FRAME', size: point(5, 6), transform: { m02: 8, m12: 12 } },
    ] };
  const { tree } = translateUI('figma-to-unity', source, { scale: 2 });
  const options = { layer: 0, fontAsset: font, sharedMaterial: material };
  const original = structuredClone({ tree, options });
  const { yaml, omitted } = writePrefabResult(tree, options);
  assert.deepEqual(omitted, []);
  assert.deepEqual({ tree, options }, original);
  assert.equal(writePrefab(tree, options), yaml);
  assert.equal(writePrefab({ nodes: tree.nodes.toReversed() }, options), yaml);
  assert.match(yaml, /^%YAML 1\.1\n%TAG !u! tag:unity3d.com,2011:\n/);
  assert.ok(!/[\r\u0085\u2028\u2029]/.test(yaml));

  const temp = mkdtempSync(join(tmpdir(), 'fur-write-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const path = join(temp, 'UI.prefab');
  writeFileSync(path, yaml, { flag: 'wx' });
  const file = loadPrefab(path, 'c'.repeat(32));
  assert.equal(file.docs.length, 8);
  assert.equal(file.objects.size, file.docs.length);
  for (const [, id] of yaml.matchAll(/\{fileID: (-?\d+)\}/g))
    assert.ok(id === '0' || file.object(id), 'unresolved local link ' + id);
  assert.deepEqual(file.childrenOfRoot().map(c => c.object.members.m_Name), ['001', 'empty']);
  const { nodes } = readPrefab(readFileSync(path, 'utf8'));
  assert.equal(nodes.length, 3);
  const [root, label, blank] = nodes;
  assert.equal(root.attrs.name, 'false');
  assert.deepEqual(root.parts.RectTransform.m_AnchoredPosition, point(25, -90));
  assert.deepEqual([label.parent, blank.parent], [root.id, root.id]);
  assert.equal(label.attrs.active, false);
  assert.equal(label.attrs.m_Layer, 0);
  assert.deepEqual(label.parts.RectTransform.m_SizeDelta, point(64.2469134, 34));
  assert.deepEqual(label.parts.RectTransform.m_AnchoredPosition, point(-6, -10));
  assert.deepEqual(Object.keys(blank.parts), ['RectTransform']);
  assert.deepEqual(Object.keys(label.parts), ['RectTransform', 'CanvasRenderer', 'TMP']);
  const tmp = label.parts.TMP;
  assert.equal(tmp.m_text, chars);
  assert.equal(tmp.m_isRichText, 0);
  assert.equal(tmp.m_parseCtrlCharacters, 0);
  assert.equal(tmp.m_fontSize, 26.25);
  assert.equal(tmp.m_fontSizeBase, 26.25);
  assert.deepEqual(tmp.m_fontAsset, font);
  assert.deepEqual(tmp.m_sharedMaterial, material);
});

test('writes Image and TMP styles, negative stretch deltas and exact external links', () => {
  const panel = { id: 'panel', attrs: { name: 'Panel' }, parts: {
    RectTransform: { ...bounds, m_AnchorMin: point(0, 0), m_AnchorMax: point(1, 1),
      m_SizeDelta: point(-24, -16), m_Pivot: point(.25, .75) },
    Image: { m_Color: { r: .2, g: .3, b: .5, a: .25 }, m_Sprite: sprite, m_Material: material,
      m_PreserveAspect: true, m_Type: 1, m_RaycastTarget: 0, m_Enabled: false },
    CanvasRenderer: { m_CullTransparentMesh: false },
  } };
  const label = { id: 't', parent: 'panel', parts: { RectTransform: bounds, TMP: {
    m_text: '', m_fontSize: 27, m_fontAsset: { ...font, guid: 'd'.repeat(32) },
    m_fontColor: { r: 1, g: 0, b: .5, a: .25 }, m_fontStyle: 3,
    m_HorizontalAlignment: 4, m_VerticalAlignment: 1024, m_enableWordWrapping: false,
  } } };
  const { yaml, omitted } = writePrefabResult({ nodes: [label, panel] }, { fontAsset: font, sharedMaterial: material });
  assert.deepEqual(omitted, []);
  const [p, t] = readPrefab(yaml).nodes;
  const { Image: img, RectTransform: rt, CanvasRenderer: cr } = p.parts;
  assert.equal(cr.m_CullTransparentMesh, 0);
  for (const [k, v] of Object.entries(panel.parts.RectTransform)) assert.deepEqual(rt[k], v);
  for (const [k, v] of Object.entries(panel.parts.Image)) assert.deepEqual(img[k], typeof v === 'boolean' ? +v : v);
  for (const [k, v] of Object.entries(label.parts.TMP)) assert.deepEqual(t.parts.TMP[k], typeof v === 'boolean' ? +v : v);
  assert.equal(t.parts.TMP.m_sharedMaterial.fileID, '0', 'a node font must not inherit another font’s material');
  assert.equal(t.parts.TMP.m_fontColor32.rgba, 0x408000ff);
  assert.equal(p.attrs.m_Layer, 5);
  const changed = writePrefab({ nodes: [label, panel, { id: 's', order: -1, parent: 'panel', parts: { RectTransform: bounds } }] });
  const [, , same] = readPrefab(changed).nodes;
  assert.equal(same.id, t.id);
  assert.equal(same.parts.TMP.$fileID, t.parts.TMP.$fileID);
});

test('reports dropped behavior and defaults, ignores inherited links and untrusted keys', () => {
  const tree = one({
    RectTransform: { m_Father: { fileID: '999' }, m_Children: [{ fileID: '999' }] },
    TMP: { m_text: '1e3', m_custom: 'x' }, Button: { script: 'unused' },
    ['bad\n--- !u!1 &999']: {},
  }, { m_Component: [{ component: { fileID: '999' } }] });
  assert.throws(() => writePrefab(tree), /m_SizeDelta/);
  const { yaml, omitted } = writePrefabResult(tree, { allowDefaults: true });
  for (const prefix of ['TMP.m_custom', 'component Button', 'TMP.m_fontAsset', 'TMP.m_fontSize',
    'RectTransform.m_SizeDelta', 'RectTransform.m_AnchoredPosition'])
    assert.ok(omitted.some(item => item.startsWith(prefix)), prefix);
  assert.doesNotMatch(yaml, /&999|fileID: 999|m_custom|unused/);
  const [row] = readPrefab(yaml).nodes;
  assert.equal(row.parent, null);
  assert.equal(row.parts.TMP.m_text, '1e3');
  assert.equal(row.parts.TMP.m_fontSize, 14);
  assert.equal(row.parts.TMP.m_fontAsset.fileID, '0');
  assert.deepEqual(row.parts.RectTransform.m_SizeDelta, point(100, 100));
  assert.deepEqual(row.parts.RectTransform.m_AnchoredPosition, point(0, 0));
});

test('matches an explicit font with its project material and records unsupported dynamic text settings', () => {
  const tree = one({ TMP: {
    m_text: 'value', m_fontSize: 18, m_fontSizeBase: 30, m_enableAutoSizing: 1,
    m_fontAsset: { ...font, fileID: 11400000 }, m_fontColor: { r: 1, g: 0, b: 0 },
    m_OnCullStateChanged: { m_PersistentCalls: { m_Calls: [{ m_MethodName: 'Refresh' }] } },
  } });
  const { yaml, omitted } = writePrefabResult(tree, { fontAsset: font, sharedMaterial: material });
  assert.deepEqual(omitted, ['TMP.m_OnCullStateChanged', 'TMP.m_enableAutoSizing', 'TMP.m_fontSizeBase']);
  const tmp = readPrefab(yaml).nodes[0].parts.TMP;
  assert.deepEqual(tmp.m_sharedMaterial, material);
  assert.equal(tmp.m_fontColor.a, 1);
  assert.equal(tmp.m_fontColor32.rgba, 0xff0000ff);
  assert.equal(tmp.m_fontSizeBase, 18);
  assert.equal(tmp.m_enableAutoSizing, 0);
  assert.deepEqual(tmp.m_OnCullStateChanged.m_PersistentCalls.m_Calls, []);
});

test('refuses incomplete or ambiguous topologies and bad component values before returning YAML', () => {
  const [a] = one().nodes;
  const b = { ...a, id: 'b' };
  assert.throws(() => writePrefab(null), /Unity tree/);
  assert.throws(() => writePrefab({ nodes: [] }), /one root/);
  assert.throws(() => writePrefab({ nodes: [a, a] }), /duplicate/);
  assert.throws(() => writePrefab({ nodes: [a, b] }), /one root/);
  assert.throws(() => writePrefab({ nodes: [a, { ...b, parent: 'x' }] }), /parent/);
  assert.throws(() => writePrefab({ nodes: [a, { ...b, parent: 'b' }] }), /cycle/);
  assert.throws(() => writePrefab({ nodes: [{ id: 'a', parts: {} }] }), /RectTransform/);
  assert.throws(() => writePrefab(one({ TMP: {}, Image: {} })), /separate GameObjects/);
  assert.throws(() => writePrefab(one({ TMP: {} })), /m_text/);
  assert.throws(() => writePrefab(one({ TMP: { m_text: 'a' } })), /m_fontSize/);
  assert.throws(() => writePrefab(one({ TMP: { m_text: '', m_fontSize: 0 } })), /m_fontSize/);
  assert.throws(() => writePrefab(one({ TMP: { m_text: '', m_fontSize: 2, m_fontStyle: -1 } })), /m_fontStyle/);
  assert.throws(() => writePrefab(one({ TMP: { m_VerticalAlignment: 2 } })), /m_VerticalAlignment/);
  assert.throws(() => writePrefab(one({ Image: { m_Type: 0.1 } })), /m_Type/);
  assert.throws(() => writePrefab(one({ Image: { m_Color: { r: Infinity } } })), /m_Color/);
  assert.throws(() => writePrefab(one({ RectTransform: { m_SizeDelta: point(0, 0) } })), /m_AnchoredPosition/);
  assert.throws(() => writePrefab(one({ RectTransform: { ...bounds, m_SizeDelta: point(1e100, 0) } })), /m_SizeDelta/);
  assert.throws(() => writePrefab(one({}, { active: 'false' })), /active/);
  assert.throws(() => writePrefab(one({}, { name: '\ud800' })), /name/);
  assert.throws(() => writePrefab(one(), { layer: 32 }), /layer/);
  for (const invalid of [{ fileID: '17' }, { ...sprite, guid: 'bad' }, { ...sprite, type: '3' },
    { ...sprite, fileID: Number.MAX_SAFE_INTEGER + 1 }, { ...sprite, fileID: '9223372036854775808' },
    { ...sprite, fileID: '42}\n--- !u!1 &55' }])
    assert.throws(() => writePrefab(one({ Image: { m_Sprite: invalid } })), /m_Sprite/);
});

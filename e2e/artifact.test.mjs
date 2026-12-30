import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { translateArtifact, translateFile } from 'figma-unity-roundtrip/translate';
import { readDesign, selectDesignNode, designLayer } from 'figma-unity-roundtrip/read-design';
import { readPrefab } from 'figma-unity-roundtrip/read-prefab';

const forward = 'figma-to-unity', reverse = 'unity-to-figma';
const point = (x, y) => ({ x, y });
const base = { size: point(71, 20), transform: { m00: 1, m01: 0, m02: -8, m10: 0, m11: 1, m12: 12 } };
const color = { r: 0.75, g: 0, b: 0.25, a: 0.5 };
const fillPaints = [{ type: 'SOLID', color, opacity: 0.5 }];
const title = { ...base, fillPaints, id: '3:2', type: 'TEXT', name: 'Label', visible: false,
  textData: { characters: '走！"GO"\n⚽' }, fontSize: 14, textAlignHorizontal: 'CENTER', textAlignVertical: 'BOTTOM' };
const panel = { ...base, fillPaints, opacity: 0.5, id: '3:1', type: 'FRAME', name: '菜单', children: [title] };
const document = { id: '0:0', name: 'Demo', type: 'DOCUMENT',
  children: [{ id: '0:1', type: 'CANVAS', name: 'Page', children: [panel] }] };
const write = (name, value) => writeFileSync(name, '\uFEFF' + JSON.stringify(value));

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'fur-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = name => join(root, name);
  const design = file('source file.json'), prefab = file('菜单.prefab'), out = file('new.design.json');
  write(design, { document });
  return { design, prefab, out, file };
}

const cli = (...args) => {
  const path = fileURLToPath(new URL('../shell/translate.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [path, ...args], { encoding: 'utf8' });
  assert.ok([0, 1].includes(r.status), r.error?.message);
  const value = JSON.parse(r.status === 0 ? r.stdout : r.stderr);
  assert.equal(value.ok, r.status === 0);
  return value;
};

test('File command selects resolved layers, emits a new prefab and restores it without the source', t => {
  const { design, prefab, out, file } = setup(t);
  const config = file('settings.json');
  write(config, { scale: 2, unity: { layer: 9 }, figma: { pageName: 'Restored' } });
  const listing = cli('list', design);
  assert.deepEqual(listing.nodes.map(n => n.id), ['3:1']);
  assert.equal(cli('list', design, '--node', '3:1').nodes[0].id, '3:2');
  assert.match(cli('to-unity', design, prefab).error, /select a layer/);
  assert.equal(existsSync(prefab), false);
  const report = cli('to-unity', design, prefab, '--config', config, '--node', '3:1');
  assert.equal(report.nodes, 2, report.error);
  assert.ok(report.omitted.some(x => x.includes('fontAsset')));
  assert.equal(report.importedRootName, undefined);
  rmSync(design);
  const yaml = readFileSync(prefab, 'utf8');
  const { nodes: [root, label] } = readPrefab(yaml);
  assert.equal(root.attrs.m_Layer, 9);
  assert.equal(root.parts.Image.m_Color.a, 0.125);
  assert.ok(!root.parts.Image.m_RaycastTarget);
  assert.equal(label.parts.TMP.m_fontColor.a, 0.25);
  assert.equal(label.parts.TMP.m_HorizontalAlignment, 2);
  assert.equal(label.parts.TMP.m_VerticalAlignment, 1024);
  assert.equal(label.parts.TMP.m_fontSize, 28);
  assert.deepEqual(root.parts.RectTransform.m_AnchoredPosition, point(-16, -24));
  const restored = cli('to-figma', prefab, out, '--config', config, '--viewport', '1920x1080');
  assert.equal(restored.nodes, 2, restored.error);
  const page = readDesign(out).document.children[0], [frame] = page.children, [text] = frame.children;
  assert.equal(page.name, 'Restored');
  assert.equal(frame.fillPaints[0].color.a, 0.125);
  assert.equal(text.fillPaints[0].color.a, 0.25);
  for (const k of ['textData', 'visible', 'fontSize', 'textAlignHorizontal', 'textAlignVertical', 'size', 'transform'])
    assert.deepEqual(text[k], title[k], k);
});

test('Unity sidecar and file command write byte-identical offline designs', t => {
  const { prefab, out } = setup(t);
  const { content } = translateArtifact(forward, panel);
  writeFileSync(prefab, content);
  const report = translateFile(reverse, prefab, out);
  const path = fileURLToPath(new URL('../shell/cli.mjs', import.meta.url));
  const input = JSON.stringify({ command: 'export-design', source: content, assetName: '菜单', dependencies: {} });
  const result = spawnSync(process.execPath, [path], { input, encoding: 'utf8' });
  const answer = JSON.parse(result.stdout);
  assert.ok(answer.ok, answer.error);
  assert.equal(answer.content, readFileSync(out, 'utf8'));
  assert.equal(answer.report.nodes, report.nodes);
  assert.deepEqual(answer.report.omitted, report.omitted);
  assert.equal(answer.plan, undefined);
});

test('A single layer needs no host or hidden defaults. Reordered options and inputs produce the same bytes', t => {
  const { design, prefab, out, file } = setup(t);
  write(design, panel);
  const input = readDesign(design).document;
  const before = structuredClone(input);
  const a = translateArtifact(forward, input);
  const b = translateArtifact(forward, Object.fromEntries(Object.entries(input).reverse()), { appearance: 'solid' });
  assert.deepEqual(a, b);
  assert.deepEqual(input, before);
  translateFile(forward, design, prefab);
  assert.equal(readFileSync(prefab, 'utf8'), a.content);
  assert.throws(() => translateFile(forward, design, prefab), /replace/);
  assert.equal(readFileSync(prefab, 'utf8'), a.content);
  writeFileSync(out + '.meta', 'reserved');
  assert.throws(() => translateFile(reverse, prefab, out), /replace/);
  assert.equal(existsSync(out), false);
  const other = file('Other.prefab');
  assert.equal(translateFile(forward, design, other).importedRootName, 'Other');
  const facts = readPrefab(a.content);
  const restored = translateArtifact(reverse, facts);
  facts.nodes.reverse();
  assert.deepEqual(translateArtifact(reverse, facts), restored);
});

test('Invalid requests and incomplete trees never create an output', t => {
  const { design, prefab, file } = setup(t);
  assert.throws(() => selectDesignNode({ ...panel, children: [title, title] }, title.id), /ambiguous/);
  assert.throws(() => translateFile(forward, design, prefab, { node: 'bad' }), /not found/);
  assert.throws(() => translateFile('both', design, prefab), /direction/);
  assert.throws(() => translateFile(forward, design, prefab, { reportUnused: true }), /to-figma/);
  assert.throws(() => translateFile(forward, design, prefab, { config: { unity: { laeyr: 1 } } }), /laeyr/);
  assert.throws(() => translateArtifact(forward, panel, { viewport: point(-1, 1) }), /viewport/);
  assert.throws(() => translateArtifact(forward, panel, { appearance: 'all' }), /appearance/);
  write(design, { ...title, textData: {} });
  assert.deepEqual(cli('to-unity', design, prefab).needs, ['3:2.characters']);
  assert.match(cli('to-unity', design, prefab, '--magic').error, /magic/);
  assert.equal(existsSync(prefab), false);
  assert.throws(() => readDesign(file('bad.fig')), /zip/);
});

test('An unexpanded instance cannot silently become an empty shell', t => {
  const { design, prefab } = setup(t);
  const instance = { ...base, id: '1:8', name: 'Missing', type: 'INSTANCE', componentId: '2:2' };
  write(design, instance);
  assert.match(cli('to-unity', design, prefab).needs[0], /instanceChildren/);
  assert.equal(existsSync(prefab), false);
  const wrapped = { document: { ...document, children: [{ ...document.children[0], children: [instance, panel] }] },
    _resolve: { unresolved: [{ member: 'componentId', id: instance.id }] } };
  assert.throws(() => designLayer(wrapped, '1:8'), /unresolved component/);
  assert.equal(designLayer(wrapped, '3:1'), panel);
  assert.equal(translateArtifact(forward, { ...instance, children: [title] }).report.nodes, 2);
});

test('The export adapter also uses ROUNDED_RECTANGLE for plain backgrounds', () => {
  const box = { ...panel, type: 'ROUNDED_RECTANGLE', cornerRadius: 0, rectangleTopLeftCornerRadius: 0,
    rectangleTopRightCornerRadius: 0, rectangleBottomLeftCornerRadius: 0, rectangleBottomRightCornerRadius: 0,
    mask: false, fillGeometry: [{ path: 'M0 0 L71 0 L71 20 L0 20 L0 0 Z', windingRule: 'NONZERO' }] };
  const result = translateArtifact(forward, box);
  assert.deepEqual(readPrefab(result.content).nodes[0].parts.Image.m_Color, { ...color, a: 0.125 });
  for (const patch of [{ cornerRadius: 4 }, { rectangleTopRightCornerRadius: 4 }, { mask: true },
    { isMask: true }, { rectangleCornerRadii: [0, 2, 0, 0] }]) {
    const output = translateArtifact(forward, { ...box, ...patch });
    assert.equal(readPrefab(output.content).nodes[0].parts.Image, undefined);
  }
});

test('Non-rectangular shapes and ambiguous paints do not turn into solid rectangular images', () => {
  for (const patch of [{ type: 'ELLIPSE' }, { fillPaints: [...fillPaints, ...fillPaints] },
    { fillPaints: [{ type: 'IMAGE' }] }, { fillPaints: [{ ...fillPaints[0], visible: false }] }]) {
    const { content, report } = translateArtifact(forward, { ...panel, ...patch });
    assert.ok(report.omitted.includes('non-solid and layered fills'));
    assert.equal(readPrefab(content).nodes[0].parts.Image, undefined);
  }
});

test('artifact translation keeps responsive constraints through prefab and design serialization', () => {
  const input = { ...base, id: 'p', type: 'FRAME', name: 'Panel', size: point(400, 300),
    children: [{ ...base, id: 'c', type: 'FRAME', name: 'Scrollbar', size: point(16, 280),
      transform: { ...base.transform, m02: 374, m12: 10 },
      horizontalConstraint: 'MAX', verticalConstraint: 'STRETCH' }] };
  const yaml = translateArtifact(forward, input).content;
  const tree = readPrefab(yaml);
  const rect = tree.nodes.find(n => n.parent != null).parts.RectTransform;
  assert.deepEqual(rect.m_AnchorMin, point(1, 0));
  assert.deepEqual(rect.m_AnchorMax, point(1, 1));
  assert.deepEqual(rect.m_SizeDelta, point(16, -20));
  assert.deepEqual(rect.m_AnchoredPosition, point(-26, -10));
  const back = JSON.parse(translateArtifact(reverse, tree).content).document.children[0].children[0];
  assert.equal(back.children[0].horizontalConstraint, 'MAX');
  assert.equal(back.children[0].verticalConstraint, 'STRETCH');
  assert.deepEqual(back.children[0].size, point(16, 280));
  const again = readPrefab(translateArtifact(forward, back).content);
  again.nodes.find(n => n.parent == null).parts.RectTransform.m_SizeDelta = point(640, 480);
  const resized = JSON.parse(translateArtifact(reverse, again).content).document.children[0].children[0].children[0];
  assert.deepEqual(resized.size, point(16, 460));
  assert.equal(resized.transform.m02, 614);
  assert.equal(resized.transform.m12, 10);
});

test('SCALE survives when proportional, driven children and invalid ranges use static geometry', () => {
  const child = { ...base, id: 'c', type: 'FRAME', name: 'Box', size: point(50, 30),
    transform: { ...base.transform, m02: 30, m12: 25 },
    constraints: { horizontal: 'SCALE', vertical: 'SCALE' } };
  const root = { ...base, id: 'p', type: 'FRAME', name: 'Parent', size: point(200, 100), children: [child] };
  const convert = () => readPrefab(translateArtifact(forward, root).content);
  const back = JSON.parse(translateArtifact(reverse, convert()).content).document.children[0].children[0].children[0];
  assert.equal(back.horizontalConstraint, 'SCALE');
  assert.equal(back.verticalConstraint, 'SCALE');
  const min = () => convert().nodes.find(n => n.parent != null).parts.RectTransform.m_AnchorMin;
  root.layoutMode = 'HORIZONTAL';
  assert.deepEqual(min(), point(0, 1));
  child.layoutPositioning = 'ABSOLUTE';
  const scaled = min();
  assert.ok(Math.abs(scaled.x - 0.15) < 1e-10 && Math.abs(scaled.y - 0.45) < 1e-10);
  child.anchorMin = [1, 1];
  child.anchorMax = [0, 0];
  assert.deepEqual(min(), point(0, 1));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../shell/cli.mjs';
import { translateUI } from '../shell/recipes/ugui.mjs';

const forward = 'figma-to-unity';
const reverse = 'unity-to-figma';
const point = (x, y) => ({ x, y });
const matrix = (m02, m12) => ({ m00: 1, m01: 0, m02, m10: 0, m11: 1, m12 });
function run(direction, source, environment = {}, ok = true) {
  const original = structuredClone({ source, environment });
  const actual = dispatch({ command: 'translate', direction, source, environment });
  assert.equal(actual.ok, ok, actual.error);
  assert.deepEqual(actual, { ok, ...translateUI(direction, source, environment) });
  assert.deepEqual({ source, environment }, original);
  assert.equal(actual.direction, direction);
  assert.equal(actual.profile, 'ugui-static/1');
  return actual;
}

test('Forward translates nested local geometry, visibility and text, with isolated results', () => {
  const document = {
    id: 'canvas', type: 'FRAME', name: 'Menu', size: point(120, 64), transform: matrix(0, 0),
    children: [
      { id: 'z', type: 'TEXT', name: 'Title', textData: { characters: '开始 🏀' },
        visible: false, size: point(44, 12), transform: matrix(-7, 9), fontSize: 10 },
      { id: 'a', type: 'TEXT', characters: '' },
    ],
  };
  const result = run(forward, { document }, { scale: 2 });
  assert.deepEqual(result.faults, []);
  assert.deepEqual(result.needs, []);
  assert.equal(result.tree.nodes.length, 3);
  const text = result.tree.nodes.find(n => n.id === 'z');
  assert.deepEqual(text, {
    id: 'z', parent: 'canvas', order: 0, attrs: { name: 'Title', active: false },
    parts: {
      RectTransform: { m_AnchorMin: point(0, 1), m_AnchorMax: point(0, 1), m_Pivot: point(0, 1),
        m_AnchoredPosition: point(-14, -18), m_SizeDelta: point(88, 24) },
      TMP: { m_text: '开始 🏀', m_fontSize: 20 },
    },
  });
  assert.equal(result.tree.nodes.find(n => n.id === 'a').order, 1);
  const previous = structuredClone(result);
  text.parts.RectTransform.m_AnchorMin.x = 5;
  assert.equal(text.parts.RectTransform.m_Pivot.x, 0);
  assert.deepEqual(run(forward, document, { scale: 2 }), previous);
});

test('Reverse reads an independent child-first Unity tree, including asymmetric stretched anchors', () => {
  const nodes = [
    { id: 'text', parent: 'root', order: 2, attrs: { active: false, name: 'Go' }, parts: {
      RectTransform: { m_AnchorMin: point(.25, .25), m_AnchorMax: point(.75, .75),
        m_Pivot: point(.25, .75), m_AnchoredPosition: point(10, -6), m_SizeDelta: point(-20, -40) },
      TMP: { m_text: 'Start', m_fontSize: 32 },
    } },
    { id: 'root', parts: { RectTransform: {
      m_AnchorMin: point(0, 1), m_AnchorMax: point(0, 1), m_Pivot: point(0, 1),
      m_AnchoredPosition: point(0, 0), m_SizeDelta: point(400, 240),
    } } },
    { id: 'icon', parent: 'root', order: 1 },
  ];
  const result = run(reverse, { nodes }, { scale: 2 });
  assert.deepEqual(result.roots[0].children.map(n => n.id), ['icon', 'text']);
  // The anchor area spans 200 by 120. Removing 20 by 40 leaves 180 by 80.
  // Its pivot is at (160, 96) from top left, so the box starts at (115, 76).
  assert.deepEqual(result.roots[0].children[1], {
    id: 'text', name: 'Go', type: 'TEXT', visible: false, textData: { characters: 'Start' },
    fontSize: 16, size: point(90, 40), transform: matrix(57.5, 38), children: [],
  });
  assert.deepEqual(run(reverse, { nodes: nodes.toReversed() }, { scale: 2 }), result);
});

test('A stretched root uses a supplied viewport and reports unavailable geometry without it', () => {
  const source = { nodes: [{ id: 'panel', parts: { RectTransform: {
    m_AnchorMin: point(0, 0), m_AnchorMax: point(1, 1), m_Pivot: point(.5, .5),
    m_AnchoredPosition: point(0, 0), m_SizeDelta: point(-16, -24),
  } } }] };
  const partial = run(reverse, source);
  assert.ok(partial.omitted.includes('unresolved layout'));
  assert.equal(partial.roots[0].size, undefined);
  const full = run(reverse, source, { scale: 2, viewport: point(800, 600) });
  assert.deepEqual(full.roots[0].size, point(392, 288));
  assert.deepEqual(full.roots[0].transform, matrix(4, 6));
  assert.ok(!full.omitted.includes('unresolved layout'));
});

test('Loss is observable. Distinct source rotations have the same static target', () => {
  const text = { id: 't', type: 'TEXT', textData: { characters: 'Play' }, size: point(32, 12) };
  const rotated = sense => ({ ...text,
    transform: { m00: 0, m01: -sense, m02: 10, m10: sense, m11: 0, m12: 12 } });
  const a = run(forward, rotated(1)), b = run(forward, rotated(-1));
  assert.ok(a.omitted.includes('rotation'));
  assert.deepEqual(a.tree, b.tree);
  const [recovered] = run(reverse, structuredClone(a.tree)).roots;
  assert.deepEqual(recovered.textData, text.textData);
  assert.deepEqual(recovered.transform, matrix(10, 12));
  assert.notDeepEqual(recovered.transform, rotated(1).transform);
});

test('Missing text blocks the whole tree in both directions', () => {
  const f = run(forward, { id: 't', type: 'TEXT' }, {}, false);
  assert.deepEqual(f.needs, ['t.characters']);
  assert.equal(f.tree, null);
  const g = run(reverse, { nodes: [{ id: 'u', parts: { TMP: {} } }] }, {}, false);
  assert.deepEqual(g.needs, ['u.TMP.m_text']);
  assert.equal(g.tree, null);
  assert.equal(g.roots, undefined);
});

test('Reject ambiguous direction, invalid scale, duplicate identities and cyclic parents', () => {
  const send = (direction, source, environment) =>
    dispatch({ command: 'translate', direction, source, environment });
  assert.throws(() => send('both', {}), /direction/);
  assert.throws(() => send(undefined, {}), /direction/);
  assert.throws(() => send(forward, {}, { scale: 0 }), /scale/);
  assert.throws(() => send(reverse, { nodes: [{ id: 'a' }, { id: 'a' }] }), /duplicate/);
  assert.throws(() => send(reverse, { nodes: [{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }] }), /cycle/);
  const broken = run(reverse, { nodes: [{ id: 'a', parent: 'absent' }] }, {}, false);
  assert.equal(broken.tree, null);
  assert.ok(broken.faults.some(f => f.kind === 'dangling'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../shell/cli.mjs';

const holder = `GlobalObjectId_V1-2-${'0'.repeat(32)}-0-0`;
const gid = (guid, id = 1) => `GlobalObjectId_V1-1-${guid}-${id}-0`;
const component = (id, componentKey, children = []) => ({ type: 'COMPONENT', id, componentKey, name: 'Same', children });
const instance = (id, componentId, children) => ({ type: 'INSTANCE', id, componentId, name: 'Copy', children });
const box = (id, width = 90) => ({ type: 'FRAME', id, name: 'Panel', size: { x: width, y: 60 },
  transform: { m00: 1, m01: 0, m02: 5, m10: 0, m11: 1, m12: 7 }, children: [] });
const table = [
  ['COMPONENT', 'visible', 'type:1', 'm_IsActive'], ['COMPONENT', 'name', 'type:1', 'm_Name'],
  ['INSTANCE', 'name', 'type:1', 'm_Name'], ['FRAME', 'size.x', 'type:224', 'm_SizeDelta.x'],
  ['FRAME', 'transform.m02', 'type:224', 'm_AnchoredPosition.x'],
  ['FRAME', 'transform.m12', 'type:224', 'm_AnchoredPosition.y'],
];

function fixture(t, children, dependencies, { adapter, meta = {}, local = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-builtin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'Assets'));
  const doc = path.join(dir, 'export.json');
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'D', kind: 'plugin', expandInstances: true }, ...meta,
    document: { type: 'DOCUMENT', id: '0:0', children: [
      { type: 'CANVAS', id: '0:1', children: [{ ...box('1:0'), children }, ...local] },
      { type: 'CANVAS', internalOnly: true, id: '0:dependencies', children: dependencies },
    ] },
  }));
  const server = createServer({ adapter });
  const change = data => server.handle({ command: 'workspace/didChange', ...data });
  change({ project: dir, work: dir, docs: [doc], pairs: [table] });
  const ask = extra => server.handle({ command: 'add', doc: 0, node: '1:0', into: holder, ...extra });
  const sync = extra => server.handle({ command: 'sync', planStructures: true, ...extra });
  const plan = extra => {
    const out = ask({ planComponents: true, ...extra });
    assert.equal(out.ok, true, out.error);
    return out;
  };
  const save = (key, guid, member = false, script = null) => {
    const rel = 'Assets/' + key + '.prefab';
    const file = path.join(dir, rel);
    const members = Array.isArray(member) ? member : member ? [[11, 1]] : [];
    const go = (id, parent, children = members.filter(([, p]) => p === id)) => [`--- !u!1 &${id}`, 'GameObject:', '  m_Name: Panel', '  m_Component:',
      `  - component: {fileID: ${id + 1}}`, ...(id === 1 && script ? ['  - component: {fileID: 3}'] : []),
      `--- !u!224 &${id + 1}`, 'RectTransform:', `  m_GameObject: {fileID: ${id}}`,
      `  m_Father: {fileID: ${parent ? parent + 1 : 0}}`, ...(children.length
        ? ['  m_Children:', ...children.map(([child]) => `  - {fileID: ${child + 1}}`)] : ['  m_Children: []'])];
    fs.writeFileSync(file, ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
      ...go(1, 0), ...members.flatMap(([id, parent]) => go(id, parent)),
      ...(script ? ['--- !u!114 &3', 'MonoBehaviour:', '  m_GameObject: {fileID: 1}',
        `  m_Script: {fileID: 11500000, guid: ${script}, type: 3}`, '  frameMaskDisabled: 0'] : []), ''].join('\n'));
    fs.writeFileSync(file + '.meta', `fileFormatVersion: 2\nguid: ${guid}\n`);
    change({ invalidatedPaths: [rel] });
    return [key, '', gid(guid), ''];
  };
  return { ask, change, plan, save, sync };
}

test('preflight rejects ambiguous occurrences and unresolved instance sources before creating assets', t => {
  for (const [nodes, diagnostic] of [
    [[box('2:1'), box('2:1')], /Ambiguous source/],
    [[instance('2:1', '8:99')], /Missing component definition/],
  ]) {
    const { ask } = fixture(t, nodes, []);
    const result = ask({ planComponents: true });
    assert.equal(result.ok, false);
    assert.match(result.error, diagnostic);
  }
});

test('builtin preflight orders dependencies once, keeps local masters and respects explicit choices', t => {
  const { plan, ask } = fixture(t, [instance('1:1', '2:0'), instance('1:2', '2:0'), instance('1:3', '4:0'),
    instance('1:4', '5:0'), instance('1:5', '6:0')], [
    component('2:0', 'parent', [instance('2:1', '3:0')]), component('3:0', 'child'),
    component('5:0', null), component('6:0', 'off'),
  ], { local: [component('4:0', 'local')], meta: {
    components: { '2:0': { key: 'parent', componentSetId: '7:0' } }, componentSets: { '7:0': { key: 'variants' } },
  } });
  const result = plan({ components: ['parent', 'parent'], expandedKeys: ['off'] });
  assert.deepEqual(result.components.map(c => c.key), ['child', 'parent', 'local']);
  assert.equal(result.components[1].setKey, 'variants');
  assert.deepEqual(result.components[1].fields, [['', 'visible', 'type:1', 'm_IsActive']]);
  assert.equal(ask({ componentRoot: 'local' }).added[0].bindingKey, 'local');
  const project = ['variants', '', gid('f'.repeat(32)), ''];
  const removed = ['off', '', gid('a'.repeat(32)), ''];
  assert.deepEqual(plan({ pairs: [table, { rows: [project, removed], remove: [removed] }] }).components.map(c => c.key), ['local']);
  assert.deepEqual(plan({ expandedKeys: ['variants', 'off'] }).components.map(c => c.key), ['local']);
  assert.equal(ask({ planComponents: true, components: ['missing'] }).ok, false);
  assert.equal('components' in ask({}), false);
});

test('compact dependency children resolve separately without rewriting live snapshots or explicit empty children', t => {
  const adapter = { resolveDesign(design) {
    const pages = design.document.children;
    assert.deepEqual(pages.map(p => p.id), ['0:dependencies']);
    for (const n of pages[0].children[0].children) n.children = [box('I' + n.id + ';3:1')];
    return design;
  } };
  const { ask } = fixture(t, [instance('1:1', '2:0', [])], [
    component('2:0', 'layout', [instance('2:1', '3:0'), instance('2:2', '3:0', [])]), component('3:0', 'item', [box('3:1')]),
  ], { adapter });
  const layout = ask({ componentRoot: 'layout' });
  assert.deepEqual(layout.added.map(a => a.bindingKey), ['layout', 'layout/2:1', 'layout/2:1;3:1', 'layout/2:2']);
  assert.deepEqual(ask({}).added.map(a => a.id), ['1:0', '1:1']);
});

test('a project binding on a component set remains the template for every variant', t => {
  const { ask, change, plan, save } = fixture(t, [instance('1:1', '2:1'), instance('1:2', '2:2')], [
    { type: 'COMPONENT_SET', id: '2:0', key: 'buttons', name: 'Buttons', children: [
      component('2:1', 'enabled'), component('2:2', 'disabled'),
    ] },
  ]);
  const guid = 'a'.repeat(32);
  change({ pairs: [table, [save('buttons', guid)]] });
  assert.deepEqual(plan().components, []);
  assert.deepEqual(ask({}).added.slice(1).map(a => a.template), [guid, guid]);
});

test('recursive definitions stay inline and report the cycle', t => {
  const { plan } = fixture(t, [instance('1:1', '2:0')], [
    component('2:0', 'a', [instance('2:1', '3:0')]), component('3:0', 'b', [instance('3:1', '2:0')]),
  ]);
  assert.deepEqual(plan().components, []);
  assert.match(plan().warnings[0], /a -> b -> a/);
});

test('second-screen swaps and project slot insertions discover only their new dependencies', t => {
  const slot = { type: 'SLOT', id: 'I1:2;5:1', componentPropertyReferences: { slotContentId: 'items' },
    children: [instance('I1:2;5:1;6:1', '6:0')] };
  const { plan, change, save } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '4:0')]),
    instance('1:2', '5:0', [instance('I1:2;5:2', '3:0'), slot]),
  ], [component('2:0', 'generated', [instance('2:1', '3:0')]), component('3:0', 'inherited'),
    component('4:0', 'replacement'), component('5:0', 'project'), component('6:0', 'inserted')]);
  const guid = 'a'.repeat(32);
  change({ pairs: [table, [save('generated', guid, true), ['generated/2:1', '', gid(guid, 11), ''],
    save('project', 'b'.repeat(32))]], generatedComponents: ['generated'] });
  assert.deepEqual(plan().components.map(c => c.key), ['replacement', 'inserted']);
});

test('complete defaults are dependencies even when every visible placement swaps or removes them', t => {
  const dependencies = [component('2:0', 'parent', [instance('2:1', '3:0')]),
    component('3:0', 'default', [instance('3:1', '5:0')]), component('5:0', 'defaultChild'),
    component('4:0', 'replacement', [instance('4:1', '6:0')]), component('6:0', 'liveChild')];
  const changed = instance('1:1', '2:0', [instance('I1:1;2:1', '4:0')]);
  const roots = [changed, instance('1:2', '2:0', [])];
  const one = fixture(t, roots, dependencies);
  const all = ['defaultChild', 'default', 'parent', 'liveChild', 'replacement'];
  assert.deepEqual(one.plan().components.map(c => c.key), all);
  assert.ok(one.plan().components.every(c => !('slots' in c)));
  const two = fixture(t, [...roots, instance('1:3', '2:0', [instance('I1:3;2:1', '3:0')])], dependencies);
  assert.deepEqual(two.plan().components.map(c => c.key), all);
  assert.deepEqual(one.plan({ components: ['parent'] }).components.map(c => c.key),
    ['defaultChild', 'default', 'parent', 'liveChild', 'replacement']);
});

test('a saved component becomes a template immediately and a width override also repositions its pivot', t => {
  const { ask, change, plan, save } = fixture(t, [
    instance('1:1', '2:0', [box('I1:1;2:1', 110)]), instance('1:2', '2:0', [box('I1:2;2:1')]),
  ], [component('2:0', 'card', [box('2:1')])]);
  assert.equal(plan().components.length, 1);
  const guid = 'a'.repeat(32);
  const button = 'type:114:' + 'c'.repeat(32);
  const rows = [save('card', guid, true), ['card/2:1', '', gid(guid, 11), '']];
  change({ pairs: [[['D;1:1;2:1', '', button, '']], table, rows], generatedComponents: ['card'] });
  assert.deepEqual(plan().components, []);
  const result = ask({});
  assert.equal(result.ok, true, result.error);
  const copies = result.added.filter(a => a.template);
  assert.deepEqual(copies.map(a => a.template), [guid, guid]);
  assert.deepEqual(copies[0].places[0].components, [button]);
  assert.equal(copies[1].places[0].components, undefined);
  const fields = key => result.ops.filter(o => o.source === key).map(o => o.field).sort();
  assert.deepEqual(fields('D;1:1;2:1'), ['size.x', 'transform.m02']);
  assert.deepEqual(fields('D;1:2;2:1'), []);
  assert.deepEqual(ask({}), result);
});

test('a complete saved prefab uses native structural overrides and keeps compact copies intact', t => {
  const { ask, change, plan, save } = fixture(t, [instance('1:1', '2:0', [instance('I1:1;2:1', '4:0')]),
    instance('1:2', '2:0', []), instance('1:3', '2:0')], [
    component('2:0', 'parent', [instance('2:1', '3:0')]), component('3:0', 'default'), component('4:0', 'replacement'),
  ]);
  assert.equal(plan().warnings.length, 0);
  const parent = 'a'.repeat(32), replacement = 'b'.repeat(32);
  change({ pairs: [table, [save('parent', parent, true), ['parent/2:1', '', gid(parent, 11), ''],
    save('replacement', replacement)]], generatedComponents: ['parent', 'replacement'] });
  assert.deepEqual(plan().warnings, []);
  const result = ask({});
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.added.map(a => a.template ?? a.id), ['1:0', parent, replacement, parent, parent]);
  assert.deepEqual(result.added[1].removals, [{ source: gid(parent, 11), replacement: result.added[2].unity }]);
  assert.deepEqual(result.added[3].removals, [{ source: gid(parent, 11) }]);
  assert.equal(result.added[4].removals, undefined);
  assert.deepEqual(result.structures.map(s => s.added.length), [1, 0]);
  assert.deepEqual(result.replaces, []);
});

test('a swapped member attaches to the retained clipping frame and has its own prefab and record', t => {
  const frame = (id, children) => ({ ...box(id), children });
  const { ask, change, plan, save } = fixture(t, [
    instance('1:1', '2:0', [frame('I1:1;2:1', [instance('I1:1;2:2', '3:0')])]),
    instance('1:2', '2:0', [frame('I1:2;2:1', [{ ...instance('I1:2;2:2', '4:0'), wasComponentId: '3:0' }])]),
    instance('1:3', '2:0', [frame('I1:3;2:1', [])]),
  ], [component('2:0', 'parent', [frame('2:1', [instance('2:2', '3:0')])]),
    component('3:0', 'default'), component('4:0', 'replacement')]);
  const { slots } = plan().components.find(c => c.key === 'parent');
  assert.equal(slots, undefined);
  const definition = ask({ componentRoot: 'parent', componentSlots: slots });
  assert.deepEqual(definition.added.map(a => a.bindingKey), ['parent', 'parent/2:1', 'parent/2:2']);
  const parent = 'a'.repeat(32), original = 'b'.repeat(32), replacement = 'c'.repeat(32);
  change({ pairs: [table, [save('parent', parent, [[11, 1], [21, 11]]), ['parent/2:1', '', gid(parent, 11), ''],
    ['parent/2:2', '', gid(parent, 21), ''],
    save('default', original), save('replacement', replacement)]],
    generatedComponents: ['parent', 'default', 'replacement'], prefabSlots: { parent: slots } });
  assert.deepEqual(plan().warnings, []);
  const result = ask({});
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.added.map(a => a.template ?? a.id), ['1:0', parent, parent, replacement, parent]);
  assert.deepEqual(result.added[1].places.map(p => p.source), [gid(parent, 11), gid(parent, 21)]);
  assert.deepEqual(result.added[2].removals, [{ source: gid(parent, 21), replacement: result.added[3].unity }]);
  assert.deepEqual(result.added[4].removals, [{ source: gid(parent, 21) }]);
  assert.equal(result.added[1].removals, undefined);
  const mounts = result.added.filter(a => a.siblingIndex != null);
  assert.deepEqual(mounts.map(a => a.siblingIndex), [0]);
  assert.deepEqual(mounts.map(a => a.parent), [result.added[2].places[0].unity]);
  assert.deepEqual(result.ops.filter(o => o.siblingIndex != null).map(o => o.template), [replacement]);
  assert.ok(mounts.every(a => result.records.some(r => r[0] === a.key && r[2] === a.unity)));
  assert.deepEqual(result.replaces, []);
  assert.deepEqual(ask({}), result);
});

test('a second screen cannot change the shared definition or its default dependencies', t => {
  const { ask, plan } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '3:0'), instance('I1:1;2:2', '4:0')]),
  ], [component('2:0', 'container', [instance('2:1', '3:0'), instance('2:2', '4:0')]),
    component('3:0', 'stable'), component('4:0', 'first'), component('5:0', 'second')], {
    local: [{ ...box('6:0'), children: [
      instance('6:1', '2:0', [instance('I6:1;2:1', '3:0'), instance('I6:1;2:2', '5:0')]),
    ] }],
  });
  const first = plan(), second = plan({ node: '6:0' });
  assert.deepEqual(first.components.map(c => c.key), ['stable', 'first', 'container']);
  assert.deepEqual(second.components.map(c => c.key), ['stable', 'first', 'container', 'second']);
  assert.deepEqual(ask({ componentRoot: 'container', componentSlots: ['2:2'] }).added.map(a => a.bindingKey),
    ['container', 'container/2:1', 'container/2:2']);
});

test('nested collections inherit both complete templates and remove defaults in the correct host', t => {
  const slot = (id, children) => ({ ...box(id), componentPropertyReferences: { slotContentId: 'items' }, children });
  const { ask, plan, save, change } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '3:0', [slot('I1:1;2:1;3:1', [
      instance('I1:1;2:1;3:1;7:1', '5:0'), instance('I1:1;2:1;3:1;7:2', '5:0')])])]),
    instance('1:2', '2:0', [instance('I1:2;2:1', '3:0', [slot('I1:2;2:1;3:1', [])])]),
  ], [
    component('2:0', 'outer', [instance('2:1', '3:0', [slot('I2:1;3:1', [instance('I2:1;3:2', '4:0')])])]),
    component('3:0', 'inner', [slot('3:1', [instance('3:2', '4:0')])]),
    component('4:0', 'old'), component('5:0', 'option'),
  ]);
  const first = plan();
  assert.deepEqual(first.components.map(c => c.key), ['old', 'inner', 'outer', 'option']);
  assert.deepEqual(first.warnings, []);
  assert.deepEqual(ask({ componentRoot: 'inner' }).added.map(a => a.bindingKey),
    ['inner', 'inner/3:1', 'inner/3:2']);
  const inner = 'a'.repeat(32), option = 'b'.repeat(32);
  const rows = [save('inner', inner, [[11, 1], [21, 11]]), ['inner/3:1', '', gid(inner, 11), ''],
    ['inner/3:2', '', gid(inner, 21), ''], save('option', option)];
  change({ generatedComponents: ['inner'], pairs: [table, rows] });
  const outer = ask({ componentRoot: 'outer' });
  assert.deepEqual(outer.added.map(a => a.bindingKey), ['outer', 'outer/2:1']);
  assert.deepEqual(outer.added[1].places.map(a => a.bindingKey), ['outer/2:1;3:1', 'outer/2:1;3:2']);
  const screen = ask({});
  assert.deepEqual(screen.added.map(a => a.template ?? a.id), ['1:0', '1:1', inner, option, option, '1:2', inner]);
  assert.deepEqual(screen.added.filter(a => a.template === option).map(a => [a.parent, a.siblingIndex]),
    [[screen.added[2].places[0].unity, 0], [screen.added[2].places[0].unity, 1]]);
  assert.deepEqual(screen.structures.map(s => s.removals), [[{ source: gid(inner, 21) }], [{ source: gid(inner, 21) }]]);
  const parent = 'c'.repeat(32);
  change({ generatedComponents: ['outer', 'inner'], pairs: [table, [...rows,
    save('outer', parent, [[31, 1], [41, 31], [51, 41]]), ['outer/2:1', '', gid(parent, 31), ''],
    ['outer/2:1;3:1', '', gid(parent, 41), ''], ['outer/2:1;3:2', '', gid(parent, 51), '']]] });
  const nested = ask({});
  assert.equal(nested.ok, true, nested.error);
  assert.deepEqual(nested.added.map(a => a.template ?? a.id), ['1:0', parent, option, option, parent]);
  assert.deepEqual(nested.structures.map(s => s.removals), [[{ source: gid(parent, 51) }], [{ source: gid(parent, 51) }]]);
  assert.deepEqual(nested.structures[0].added.map(a => a.parent), Array(2).fill(nested.added[1].places[1].unity));
});

test('a configured nested variant stays in the host definition and unchanged copies inherit it', t => {
  const item = id => ({ ...instance(id, '5:0'), wasComponentId: '4:0' });
  const { ask, save, change } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '3:0', [item('I1:1;2:1;3:1')])]),
  ], [
    component('2:0', 'outer', [instance('2:1', '3:0', [item('I2:1;3:1')])]),
    component('3:0', 'inner', [instance('3:1', '4:0')]),
    component('4:0', 'old'), component('5:0', 'option'),
  ]);
  const inner = 'a'.repeat(32), option = 'b'.repeat(32), outer = 'c'.repeat(32);
  const rows = [save('inner', inner, true), ['inner/3:1', '', gid(inner, 11), ''], save('option', option)];
  change({ generatedComponents: ['inner', 'option'], pairs: [table, rows] });
  const definition = ask({ componentRoot: 'outer' });
  assert.equal(definition.ok, true, definition.error);
  assert.deepEqual(definition.added.map(a => a.bindingKey), ['outer', 'outer/2:1', 'outer/2:1;3:1']);
  assert.deepEqual(definition.added[1].removals, [{ source: gid(inner, 11), replacement: definition.added[2].unity }]);
  assert.equal(definition.added[2].template, option);
  change({ generatedComponents: ['outer', 'inner', 'option'], pairs: [table, [...rows,
    save('outer', outer, [[31, 1], [41, 31]]), ['outer/2:1', '', gid(outer, 31), ''],
    ['outer/2:1;3:1', '', gid(outer, 41), '']]] });
  const screen = ask({});
  assert.equal(screen.ok, true, screen.error);
  assert.deepEqual(screen.added.map(a => a.template ?? a.id), ['1:0', outer]);
  assert.deepEqual(screen.added[1].places.map(a => a.source), [gid(outer, 31), gid(outer, 41)]);
  assert.deepEqual(screen.replaces, []);
  assert.equal(screen.structures, undefined);
});

test('a nested replacement owns its own removal and its children stay in the outer recipe', t => {
  const { ask, save, change, sync } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '3:0', [instance('I1:1;2:1;3:1', '5:0')])]),
  ], [
    component('2:0', 'outer', [instance('2:1', '4:0')]),
    component('3:0', 'inner', [instance('3:1', '4:0')]),
    component('4:0', 'old'), component('5:0', 'option'),
  ]);
  const inner = 'a'.repeat(32), option = 'b'.repeat(32), outer = 'c'.repeat(32);
  change({ generatedComponents: ['outer', 'inner', 'option'], pairs: [table, [
    save('inner', inner, true), ['inner/3:1', '', gid(inner, 11), ''], save('option', option),
    save('outer', outer, true), ['outer/2:1', '', gid(outer, 11), '']]] });
  const screen = ask({});
  assert.equal(screen.ok, true, screen.error);
  assert.deepEqual(screen.added.map(a => a.template ?? a.id), ['1:0', outer, inner, option]);
  assert.equal(screen.structures.length, 1);
  assert.deepEqual(screen.structures[0].added, screen.added.slice(2));
  assert.deepEqual(screen.added[1].removals, [{ source: gid(outer, 11), replacement: screen.added[2].unity }]);
  assert.deepEqual(screen.added[2].removals, [{ source: gid(inner, 11), replacement: screen.added[3].unity }]);
  const desired = sync({ records: screen.records, structureKeys: [] });
  assert.equal(desired.ok, true, desired.error);
  assert.deepEqual(desired.structures, screen.structures);
});

test('structural sync plans fresh dependencies once, reuses add, and restores only recorded hosts', t => {
  const { ask, sync, save, change } = fixture(t, [
    instance('1:1', '2:0', [instance('I1:1;2:1', '3:0')]),
    instance('1:2', '2:0', [instance('I1:2;2:1', '4:0')]),
    instance('1:3', '2:0', []), instance('1:4', '2:0'),
  ], [component('2:0', 'parent', [instance('2:1', '3:0')]), component('3:0', 'default'),
    component('4:0', 'replace', [instance('4:1', '5:0')]), component('5:0', 'sub')]);
  const parent = 'a'.repeat(32), replacement = 'b'.repeat(32), original = 'c'.repeat(32);
  const rows = [save('parent', parent, true), ['parent/2:1', '', gid(parent, 11), ''], save('default', original)];
  const generatedComponents = ['parent', 'default'];
  const records = ['1:1', '1:2', '1:3', '1:4', '1:2;2:1'].map((id, i) => ['D;' + id, '', gid('e'.repeat(32), 11 + i), '']);
  change({ pairs: [table, rows], generatedComponents });
  assert.deepEqual(sync({}).structures, []);
  assert.deepEqual(sync({ records: [records[0]], structureKeys: [] }).structures, []);
  const missing = sync({ records });
  assert.equal(missing.ok, true, missing.error);
  assert.deepEqual(missing.components.map(c => c.key), ['sub', 'replace']);
  assert.deepEqual(missing.structures, []);
  change({ pairs: [table, [...rows, save('replace', replacement)]], generatedComponents: [...generatedComponents, 'replace'] });
  const generated = ask({});
  assert.equal(generated.ok, true, generated.error);
  const result = sync({ records, structureKeys: [] });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.structures.map(s => s.unity), [records[1][2], records[2][2]]);
  assert.deepEqual(result.structures.map(s => s.key), generated.structures.map(s => s.key));
  const swap = result.structures[0];
  assert.equal(swap.added[0].parent, swap.unity);
  assert.equal(swap.added[0].template, replacement);
  assert.equal(swap.added[0].key, 'D;1:2;2:1');
  assert.deepEqual(swap.removals, [{ source: gid(parent, 11), replacement: swap.added[0].unity }]);
  assert.deepEqual(result.structures[1].removals, [{ source: gid(parent, 11) }]);
  assert.deepEqual(sync({ records, structureKeys: [] }), result);
  const restored = sync({ records, structureKeys: ['D;1:1'] });
  assert.deepEqual(restored.structures[0], { key: 'D;1:1', unity: records[0][2], template: parent,
    places: [], removals: [], added: [] });
  assert.deepEqual(sync({ records }).structures, restored.structures);
  assert.match(sync({ records, structureKeys: ['D;1:4'] }).error, /Incomplete member list/);
  assert.deepEqual(sync({ records: [records[1]], objects: { [records[1][2]]: null } }).structures, []);
  assert.equal('structures' in sync({ records, planStructures: false }), false);
});

test('old open slots never remove an unrelated inherited sibling, missing full bindings fail closed', t => {
  const { ask, save, change } = fixture(t, [
    instance('1:1', '2:0', [box('I1:1;2:1'), instance('I1:1;2:2', '4:0')]),
  ], [component('2:0', 'parent', [box('2:1'), instance('2:2', '3:0')]), component('3:0', 'default'),
    component('4:0', 'replace')]);
  const parent = 'a'.repeat(32), replacement = 'b'.repeat(32);
  change({ pairs: [table, [save('parent', parent, true), ['parent/2:1', '', gid(parent, 11), ''],
    save('replace', replacement)]], generatedComponents: ['parent', 'replace'] });
  assert.match(ask({}).error, /Cannot identify inherited member parent\/2:2/);
  const old = ask({ prefabSlots: { parent: ['2:2'] } });
  assert.equal(old.ok, true, old.error);
  assert.deepEqual(old.structures[0].removals, []);
  assert.deepEqual(old.added[1].places.map(p => p.source), [gid(parent, 11)]);
  assert.equal(old.added[2].siblingIndex, 1);
});

test('additive input on an automatic component set retains visual fields and clipping without replacing explicit graphics', t => {
  const { ask, plan, save } = fixture(t, [{ ...instance('1:1', '2:0'), frameMaskDisabled: true },
    { ...instance('1:2', '2:0'), frameMaskDisabled: false }],
    [{ ...component('2:0', 'variant'), frameMaskDisabled: false, opacity: 0.8 }], { meta: {
      components: { '2:0': { key: 'variant', componentSetId: '3:0' } }, componentSets: { '3:0': { key: 'buttons' } },
    } });
  const handler = 'type:114:' + 'a'.repeat(32), graphic = 'type:114:' + 'b'.repeat(32);
  const custom = 'type:114:' + 'c'.repeat(32);
  const visual = [...table, ['COMPONENT', '', graphic, ''], ['COMPONENT', 'frameMaskDisabled', graphic, 'frameMaskDisabled'],
    ['INSTANCE', 'frameMaskDisabled', graphic, 'frameMaskDisabled'], ['COMPONENT', 'opacity', graphic, 'opacity']];
  const input = ['buttons', '', handler, ''];
  const pairs = [[input], visual];
  const additiveTypes = [handler];
  const def = { pairs, componentRoot: 'variant' };
  const root = ask({ ...def, additiveTypes });
  assert.deepEqual(root.added[0].components, ['type:224', handler, graphic]);
  assert.ok(root.ops.some(op => op.field === 'frameMaskDisabled' && op.value === false));
  assert.deepEqual(plan({ pairs, additiveTypes }).components[0].fields,
    [['', 'visible', 'type:1', 'm_IsActive'], ['', 'opacity', graphic, 'opacity']]);
  assert.deepEqual(ask(def).added[0].components, ['type:224', handler]);
  const customPairs = [[input, ['buttons', '', custom, '']], visual];
  assert.deepEqual(ask({ ...def, additiveTypes, pairs: customPairs }).added[0].components, ['type:224', handler, custom]);
  assert.deepEqual(plan({ pairs: customPairs, additiveTypes }).components[0].fields, [['', 'visible', 'type:1', 'm_IsActive']]);
  const placed = ask({ pairs: [...pairs, [save('variant', 'd'.repeat(32))]], generatedComponents: ['variant'] });
  assert.deepEqual(placed.ops.filter(o => o.field === 'frameMaskDisabled').map(o => [o.source, o.kind, o.value]),
    [['D;1:1', 'set-mod', true], ['D;1:2', 'set-mod', false]]);
});

test('a generated root can keep its surface without demanding it from a nested project control', t => {
  const { ask, save } = fixture(t, [instance('1:1', '2:0')], [
    { ...component('2:0', 'parent', [{ ...instance('2:1', '3:0'), frameMaskDisabled: true }]), frameMaskDisabled: false },
    component('3:0', 'child'),
  ]);
  const handler = 'type:114:' + 'a'.repeat(32), graphic = 'type:114:' + 'b'.repeat(32);
  const nested = save('child', 'c'.repeat(32));
  const pairs = [
    [['parent', '', handler, ''], ['parent/2:1', '', handler, '']],
    [...table, ...['COMPONENT', 'INSTANCE'].flatMap(kind => [
      [kind, '', graphic, ''], [kind, 'frameMaskDisabled', graphic, 'frameMaskDisabled'],
    ])],
    [nested],
  ];
  const result = ask({ pairs, componentRoot: 'parent', additiveTypes: [handler] });
  assert.equal(result.ok, true, result.error);
  assert.ok(result.added[0].components.includes(graphic));
  assert.equal(result.added[1].template, 'c'.repeat(32));
  assert.ok(!result.added[1].components?.includes(graphic));
  assert.equal(result.faults.some(f => f.kind === 'missing-part' && f.part === graphic), false);
  assert.deepEqual(result.ops.filter(o => o.field === 'frameMaskDisabled').map(o => o.value), [false]);
  const withGraphic = save('child', 'd'.repeat(32), false, graphic.split(':')[2]);
  const kept = ask({ pairs: [...pairs.slice(0, 2), [withGraphic]], componentRoot: 'parent', additiveTypes: [handler] });
  assert.deepEqual(kept.ops.filter(o => o.field === 'frameMaskDisabled').map(o => [o.source, o.kind, o.value]),
    [['D;2:0', 'set-prop', false], ['D;2:1', 'set-mod', true]]);
});

test('master refresh reconstructs private placements, keeping screen records outside the write set', t => {
  const { ask, save, sync, change } = fixture(t, [instance('1:1', '2:0')], [component('2:0', 'parent', [box('2:1', 123)])]);
  const guid = 'a'.repeat(32), root = save('parent', guid, true);
  const fingerprint = ask({ componentRoot: 'parent' }).fingerprint;
  change({ pairs: [table, [root, ['parent/2:1', '', gid(guid, 11), '']]], generatedComponents: ['parent'],
    records: [['D;1:1', '', gid('b'.repeat(32)), '']] });
  assert.deepEqual(sync({}).masters, [{ key: 'parent', fingerprint }]);
  const answer = sync({ planStructures: false, componentRoot: 'parent', refreshMaster: root[2] });
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(answer.pairs, [['D;2:0', root[2], 'record'], ['D;2:1', gid(guid, 11), 'record']]);
  assert.ok(answer.ops.every(op => op.target.includes(guid)));
  assert.ok(answer.ops.some(op => op.target === gid(guid, 12) && op.property === 'm_SizeDelta.x' && op.value === 123));
  assert.equal(answer.ok, true, answer.error);
});

for (const compact of [false, true]) test(`swapped descendants follow source keys and unique roles across reordered layers (compact=${compact})`, t => {
  const fields = [
    { role: 'title' }, { role: 'repeated' }, { role: 'repeated' }, {},
    { componentPropertyReferences: { characters: 'Text#9:1' } }, { overrideKey: '9:2' },
  ];
  const old = fields.map((meta, i) => ({ ...box('3:' + (i + 1)), ...meta }));
  const fresh = [5, 3, 1, 4, 0].map((i, n) => ({ ...box('4:' + (n + 1)), ...fields[i], name: 'New' }));
  const { ask, save, change, sync } = fixture(t, [instance('1:1', '2:0', [instance('I1:1;2:1', '4:0')])], [
    component('2:0', 'host', [instance('2:1', '3:0', compact ? undefined : old.map(n => box('I2:1;' + n.id)))]),
    component('3:0', 'before', old), component('4:0', 'after', fresh),
  ]);
  const host = 'a'.repeat(32), after = 'b'.repeat(32);
  const file = i => 21 + i * 10;
  change({ generatedComponents: ['host', 'after'], pairs: [table, [
    save('host', host, [[11, 1], ...old.map((_, i) => [file(i), 11])]), ['host/2:1', '', gid(host, 11), ''],
    ...old.map((n, i) => ['host/2:1;' + (n.overrideKey ?? n.id), '', gid(host, file(i)), '']),
    save('after', after, fresh.map((_, i) => [file(i), 1])),
    ...fresh.map((n, i) => ['after/' + (n.overrideKey ?? n.id), '', gid(after, file(i)), '']),
  ]] });
  const result = ask({});
  assert.equal(result.ok, true, result.error);
  const expected = { [gid(host, 21)]: gid(after, 61), [gid(host, 61)]: gid(after, 51), [gid(host, 71)]: gid(after, 21) };
  assert.deepEqual(result.structures[0].removals[0].members, expected);
  const desired = sync({ records: result.records, structureKeys: [] });
  assert.equal(desired.ok, true, desired.error);
  assert.deepEqual(desired.structures[0].removals[0].members, expected);
});

test('conflicting source keys, roles and property references cannot redirect a swapped member by order', t => {
  const item = (id, key, role, prop) => ({ ...box(id), overrideKey: key, role, componentPropertyReferences: { characters: prop } });
  const old = [item('3:1', '8:1', 'heading', 'a'), item('3:2', '8:2', 'caption', 'b')];
  const fresh = [item('4:1', '8:2', 'heading', 'b'), item('4:2', '8:1', 'caption', 'a')];
  const { ask, save, change } = fixture(t, [instance('1:1', '2:0', [instance('I1:1;2:1', '4:0')])], [
    component('2:0', 'host', [instance('2:1', '3:0')]),
    component('3:0', 'before', old), component('4:0', 'after', fresh),
  ]);
  const host = 'a'.repeat(32), after = 'b'.repeat(32);
  change({ generatedComponents: ['host', 'after'], pairs: [table, [
    save('host', host, [[11, 1], [21, 11], [31, 11]]), ['host/2:1', '', gid(host, 11), ''],
    ['host/2:1;8:1', '', gid(host, 21), ''], ['host/2:1;8:2', '', gid(host, 31), ''],
    save('after', after, [[21, 1], [31, 1]]),
    ['after/8:2', '', gid(after, 21), ''], ['after/8:1', '', gid(after, 31), ''],
  ]] });
  const result = ask({});
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.structures[0].removals, [{ source: gid(host, 11), replacement: result.added[2].unity }]);
});

test('master recipe replaces yesterday’s rows with the ordered design, including a new nested dependency', t => {
  const { ask, change, save, sync } = fixture(t, [instance('1:1', '2:0')], [
    component('2:0', 'parent', [box('2:3'), box('2:1'), instance('2:4', '3:0', [box('I2:4;3:1')])]),
    component('3:0', 'child', [box('3:1')]),
  ]);
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  const root = save('parent', a, [[11, 1], [21, 1]]);
  const rows = [root, ['parent/2:1', '', gid(a, 11), ''], ['parent/2:2', '', gid(a, 21), '']];
  change({ pairs: [table, rows], generatedComponents: ['parent'], records: [['D;1:1', '', gid('c'.repeat(32)), '']] });
  const pending = sync({ mastersOnly: true });
  assert.equal(pending.ok, true, pending.error);
  assert.deepEqual(pending.components.map(c => c.key), ['child']);
  assert.deepEqual(pending.structures, []);
  assert.deepEqual(sync({ mastersOnly: true, masterFingerprints: { parent: pending.masters[0].fingerprint } }).components, []);
  const nested = [save('child', b, true), ['child/3:1', '', gid(b, 11), '']];
  change({ pairs: [table, rows, nested], generatedComponents: ['parent', 'child'] });
  const ready = sync({ mastersOnly: true });
  assert.deepEqual(ready.masters.map(m => m.key), ['child', 'parent']);
  const recipe = ask({ planMaster: true, componentRoot: 'parent', refreshMaster: root[2] });
  assert.equal(recipe.ok, true, recipe.error);
  assert.equal(recipe.fingerprint, pending.masters[0].fingerprint);
  assert.deepEqual(recipe.added.map(e => e.bindingKey), ['parent', 'parent/2:3', 'parent/2:1', 'parent/2:4']);
  assert.deepEqual(recipe.added.slice(1).map(e => e.siblingIndex), [0, 1, 2]);
  assert.equal(recipe.added[3].template, b);
  assert.deepEqual(recipe.added[3].places.map(p => [p.bindingKey, p.source]), [['parent/2:4;3:1', gid(b, 11)]]);
  assert.equal(ask({ planMaster: true, componentRoot: 'parent', refreshMaster: nested[0][2] }).ok, false);
});

test('master recipe rejects ambiguous old identities before deleting any member', t => {
  const { ask, change, save } = fixture(t, [], [component('2:0', 'parent', [box('2:1')])]);
  const a = 'a'.repeat(32), root = save('parent', a, true);
  for (const bad of [['parent/2:2', '', gid(a, 11), ''], ['parent/2:1', '', gid(a, 21), ''],
    ['parent/2:2', '', gid('b'.repeat(32)), '']]) {
    change({ generatedComponents: ['parent'], pairs: [table, [root, ['parent/2:1', '', gid(a, 11), ''], bad]] });
    const recipe = ask({ planMaster: true, componentRoot: 'parent', refreshMaster: root[2] });
    assert.equal(recipe.ok, false);
    assert.match(recipe.error, /Invalid master member/);
  }
});

test('drifted saved component definition fails closed with actionable guidance and respects expandComponents', t => {
  const { ask, change, save } = fixture(t, [instance('1:1', '2:0', [])], [
    component('2:0', 'host', [box('604:1')]),
  ]);
  const host = 'a'.repeat(32);
  change({ generatedComponents: ['host'], pairs: [table, [
    save('host', host, [[11, 1]]),
    ['host/609:1', '', gid(host, 11), ''],
  ]] });
  const fail = ask({});
  assert.equal(fail.ok, false);
  assert.match(fail.error, /Cannot identify inherited member host\/604:1/);
  assert.match(fail.error, /Component definition drift for host/);
  assert.match(fail.error, /604:1/);
  assert.match(fail.error, /609:1/);
  assert.match(fail.error, /expandComponents/);
  change({ generatedComponents: [], pairs: [table] });
  const escaped = ask({ expandedKeys: ['host'] });
  assert.equal(escaped.ok, true, escaped.error);
});

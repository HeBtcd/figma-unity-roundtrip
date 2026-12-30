import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dispatch } from '../shell/cli.mjs';

const HEX = '0123456789abcdef0123456789abcdef';
const AT0 = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const nodeOf = (id, type, extra = {}) => ({ id, type, name: `n${id}`, visible: true, size: { x: 10, y: 20 }, transform: AT0, children: [], ...extra });

const specWorld = ({ page, deps = [], components = {}, files = {}, objects = {}, made = [] }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-spec-'));
  const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  for (const [name, [guid, lines]] of Object.entries(files)) {
    fs.writeFileSync(path.join(project, 'Assets', name), ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:', ...lines, ''].join('\n'));
    fs.writeFileSync(path.join(project, 'Assets', `${name}.meta`), `fileFormatVersion: 2\nguid: ${guid}\n`);
  }
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'doc' }, components, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
    { id: '0:1', type: 'CANVAS', name: 'Page', children: page },
    { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: deps }] } }));
  const ask = (command, pairs, extra = {}) => dispatch({ command, project, work, docs: [doc], pairs, objects, made, doc: 0, refresh: true, ...extra });
  return { ask, done: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) };
};
const OBJ = `GlobalObjectId_V1-2-${HEX}-100-0`;
const sceneObjects = { [OBJ]: { parent: null, comps: [{ cls: 4, object: '101' }] } };
const slotsOf = a => { assert.equal(a.ok, true, a.error); return a.leaves.map(l => [l.declared.join('|'), l.pair[2], l.pair[3]]); };

test('SPEC I-K3: per slot, the best-ranked row wins; a better table does not hide lower tables for other slots', () => {
  const w = specWorld({ page: [nodeOf('1:2', 'FRAME')], objects: sceneObjects, made: [OBJ] });
  try {
    const bind = ['doc;1:2', '', OBJ, ''];
    assert.deepEqual(slotsOf(w.ask('sync', [[bind, ['FRAME', 'name', 'type:1', 'm_Name']], [['FRAME', 'visible', 'type:1', 'm_Name']]])),
      [['FRAME|name|type:1|m_Name', OBJ, 'm_Name']]);
    assert.deepEqual(slotsOf(w.ask('sync', [[bind, ['FRAME', 'name', 'type:1', 'm_Name']], [['FRAME', 'name', 'type:1', 'm_TagString']]])).map(x => x[2]).sort(),
      ['m_Name', 'm_TagString']);
  } finally { w.done(); }
});

test('SPEC I-K1/I-K2: type rows write only owned targets; rows at every name emit independently, one per slot', () => {
  const tables = [[
    ['doc;1:2', '', OBJ, ''],
    ['doc;1:2', 'name', 'type:1', 'm_Name'],
    ['FRAME', 'visible', 'type:1', 'm_IsActive'],
    ['FRAME', 'name', 'type:1', 'm_Name'],
  ]];
  const brown = specWorld({ page: [nodeOf('1:2', 'FRAME')], objects: sceneObjects });
  const owned = specWorld({ page: [nodeOf('1:2', 'FRAME')], objects: sceneObjects, made: [OBJ] });
  try {
    assert.deepEqual(slotsOf(brown.ask('sync', tables)), [['doc;1:2|name|type:1|m_Name', OBJ, 'm_Name']],
      'the type-level rows are gated off because the target is not generated');
    assert.deepEqual(slotsOf(owned.ask('sync', tables)).sort(),
      [['FRAME|visible|type:1|m_IsActive', OBJ, 'm_IsActive'], ['doc;1:2|name|type:1|m_Name', OBJ, 'm_Name']],
      'the type-level channel writes the generated object; at the shared slot the node’s own row ranks first');
  } finally { brown.done(); owned.done(); }
});

test('SPEC I-K4/I-K5: object kind is component-root-only; none excludes the node and its subtree', () => {
  const SRC = 'f'.repeat(32);
  const obj = `GlobalObjectId_V1-1-${SRC}-1-0`;
  const w = specWorld({
    files: { 'Fake.prefab': [SRC, ['--- !u!1 &1', 'GameObject:', '  m_Name: R', '  m_Component: []']] },
    page: [nodeOf('1:2', 'FRAME'), nodeOf('2:1', 'INSTANCE', { componentId: '9:0' }),
      nodeOf('3:0', 'FRAME', { children: [nodeOf('3:1', 'FRAME')] })],
    deps: [nodeOf('9:0', 'COMPONENT', { componentKey: 'component-token' })],
    components: { '9:0': { key: 'component-token', name: 'C', remote: true } },
  });
  try {
    const comps = (pairs, node) => { const a = w.ask('fields', pairs, { node }); assert.equal(a.ok, true, a.error); return a.components; };
    assert.equal(comps([[['doc;1:2', '', obj, '']]], '1:2').kind, 'types', 'an object row at at:own must not decide object kind');
    assert.equal(comps([[['component-token', '', obj, '']]], '2:1').kind, 'object');
    assert.deepEqual(comps([[['FRAME', '', 'type:1', '']]], '1:2').rows, [], 'type:1 is anchor mechanics, not a deciding component type');
    const tree = w.ask('tree', [[['doc;3:0', '', 'none', '']]]);
    assert.equal(tree.ok, true, tree.error);
    assert.equal(tree.nodes.find(n => n.id === '3:1').skip, 'doc;3:0', 'none reaches the subtree');
    assert.equal(tree.nodes.find(n => n.id === '1:2').skip, null);
  } finally { w.done(); }
});

test('SPEC I-K6/I-K7: add refuses a counterpart or an excluded node, and records ownership only as made rows', () => {
  const parentGid = `GlobalObjectId_V1-2-${HEX}-900-0`;
  const w = specWorld({ page: [nodeOf('1:2', 'FRAME')], objects: { ...sceneObjects, [parentGid]: { parent: null, comps: [] } } });
  try {
    const add = pairs => w.ask('add', pairs, { node: '1:2', into: parentGid });
    assert.throws(() => add([[['doc;1:2', '', OBJ, '']]]), /already has a counterpart/);
    assert.throws(() => add([[['doc;1:2', '', 'none', '']]]), /marked not to generate/);
    const a = add([[]]), b = add([[]]);
    assert.equal(a.ok, true, a.error);
    assert.deepEqual(a, b, 'deterministic seed contract makes regeneration stable');
    assert.equal(a.added.length, 1);
    assert.ok(a.added[0].components.includes('type:224'), 'generated UI objects carry baseline RectTransform');
    assert.deepEqual(a.records, [['doc;1:2', '', a.added[0].unity, '']]);
  } finally { w.done(); }
});

test('folded type-1 nested prefab anchor resolves component targets to canonical folded GIDs', () => {
  const srcGuid = 'a'.repeat(32);
  const hostGuid = 'b'.repeat(32);
  const mask = (1n << 63n) - 1n;
  const foldedGo = `${(555n ^ 777n) & mask}`;
  const expectedRt = `${(555n ^ 888n) & mask}`;
  const anchor = `GlobalObjectId_V1-1-${hostGuid}-${foldedGo}-0`;
  const w = specWorld({
    files: {
      'Src.prefab': [srcGuid, ['--- !u!1 &777', 'GameObject:', '  m_Name: Btn', '  m_Component:', '  - component: {fileID: 888}', '  - component: {fileID: 889}',
        '--- !u!224 &888', 'RectTransform:', '  m_GameObject: {fileID: 777}', '  m_Father: {fileID: 0}', '  m_Children: []',
        '--- !u!114 &889', 'MonoBehaviour:', '  m_GameObject: {fileID: 777}', '  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}']],
      'Host.prefab': [hostGuid, ['--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
        '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}',
        '--- !u!1001 &555', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${srcGuid}, type: 3}`,
        '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
        '--- !u!224 &556 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 888, guid: ${srcGuid}, type: 3}`, '  m_PrefabInstance: {fileID: 555}']],
    },
    page: [nodeOf('1:2', 'INSTANCE', { componentId: '9:0', size: { x: 42, y: 20 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] })],
    deps: [nodeOf('9:0', 'COMPONENT', { componentKey: 'comp-tok', fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] })],
    components: { '9:0': { key: 'comp-tok', name: 'C', remote: true } },
    made: [anchor],
  });
  try {
    const a = w.ask('sync', [[
      ['doc;1:2', '', anchor, ''],
      ['comp-tok', '', `GlobalObjectId_V1-1-${srcGuid}-777-0`, ''],
      ['INSTANCE', 'size.x', 'type:224', 'm_SizeDelta.x'],
      ['INSTANCE', 'fillPaints', 'type:114:fe87c0e1cc204ed48ad3b37840f39efc', 'm_Color'],
    ]]);
    assert.equal(a.ok, true, a.error);
    const sx = a.leaves.filter(l => l.declared[1] === 'size.x');
    assert.deepEqual(sx.map(l => l.pair[2]), [`GlobalObjectId_V1-1-${hostGuid}-${expectedRt}-0`]);
    assert.equal(sx[0].value, 42);
    const expectedColor = `${(555n ^ 889n) & mask}`;
    const fp = a.leaves.filter(l => l.declared[1] === 'fillPaints');
    assert.deepEqual(fp.map(l => l.pair[2]), [`GlobalObjectId_V1-1-${hostGuid}-${expectedColor}-0`]);
    assert.deepEqual(fp[0].value?.layers?.[0]?.color, { r: 1, g: 0, b: 0, a: 1 });
    assert.equal(a.suppressed.some(s => s.kind === 'inherited' && s.attr === 'fillPaints'), false, 'PrefabInstance root fillPaints is no longer suppressed by inherited flag');
  } finally { w.done(); }
});

test('SPEC 5.4: fields answer carries key/names/fields/components and no flat nodeFacts map', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-fields-shape-'));
  try {
    const proj = path.join(dir, 'proj');
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });

    const docPath = path.join(dir, 'design.json');
    fs.writeFileSync(docPath, JSON.stringify({
      _origin: { fileKey: 'FIELDS54' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [{
          id: '0:1', type: 'CANVAS', name: 'P1',
          children: [{
            id: '7:1', type: 'FRAME', name: 'Root', visible: true,
            size: { x: 10, y: 20 },
            transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
            children: [],
          }],
        }],
      },
    }));

    const ans = dispatch({ command: 'fields', project: proj, work, docs: [docPath], pairs: [], node: '7:1' });
    assert.equal(ans.ok, true, ans.error);
    assert.equal(typeof ans.key, 'string');
    assert.ok(Array.isArray(ans.names) && ans.names.length > 0, 'names lattice present');
    assert.ok(Array.isArray(ans.fields) && ans.fields.length > 0, 'per-cell fields present');
    assert.ok(ans.fields.every(f => typeof f.path === 'string' && 'value' in f && Array.isArray(f.pairs) && Array.isArray(f.refs)),
      'field entries keep path/value/pairs/refs shape');
    assert.ok(ans.fields.every(f => typeof f.section === 'string' && typeof f.label === 'string' && typeof f.sectionOrder === 'number'),
      'field entries carry display section, label and section order');
    assert.ok(ans.components && typeof ans.components === 'object' && typeof ans.components.kind === 'string',
      'component decision present');
    assert.ok(!('nodeFacts' in ans), 'fields answer must not serialize a flat nodeFacts map');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('SPEC I-E12: records rank below every rule table, so an explicit row outranks a record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-records-'));
  try {
    const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
    fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const at = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'REC' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: [
        { id: '7:2', type: 'TEXT', name: 'Label', visible: true, size: { x: 10, y: 20 }, transform: at, textData: { characters: 'hi' }, children: [] }] }] } }));
    const A = `GlobalObjectId_V1-2-${HEX}-100-0`, B = `GlobalObjectId_V1-2-${HEX}-200-0`;
    const objects = { [A]: { comps: [] }, [B]: { comps: [] } };
    const nameRow = ['TEXT', 'name', 'type:1', 'm_Name'];
    const landed = (pairs, records) => {
      const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, records, made: [A, B], objects, refresh: true });
      assert.equal(ans.ok, true, ans.error);
      return { at: ans.leaves.filter(l => l.pair[3] === 'm_Name').map(l => l.pair[2]), faults: ans.faults.filter(f => f.kind === 'bad-record' || f.kind === 'bad-row') };
    };
    assert.deepEqual(landed([[['REC;7:2', '', A, ''], nameRow]], [['REC;7:2', '', B, '']]).at, [A], 'a record outranked an explicit row');
    assert.deepEqual(landed([[nameRow]], [['REC;7:2', '', B, '']]).at, [B], 'a record alone no longer pairs');
    assert.deepEqual(landed([[nameRow]], [['REC;7:2', 'name', B, 'm_Name']]).faults.map(f => f.kind), ['bad-record']);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('SPEC I-E12: a rule at any of a node’s names outranks a record at a more specific name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-records-'));
  try {
    const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
    fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const at = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'REC' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: [
        { id: '9:0', type: 'COMPONENT', name: 'C', componentKey: 'ck', visible: true, size: { x: 50, y: 50 }, transform: at, children: [
          { id: '9:1', type: 'TEXT', name: 'Label', visible: true, size: { x: 10, y: 20 }, transform: at, textData: { characters: 'hi' }, children: [] }] }] }] },
    components: { '9:0': { key: 'ck', name: 'C', remote: false } } }));
    const A = `GlobalObjectId_V1-2-${HEX}-100-0`, B = `GlobalObjectId_V1-2-${HEX}-200-0`;
    const objects = { [A]: { comps: [] }, [B]: { comps: [] } };
    const pairs = [[['ck/9:1', '', A, ''], ['REC;9:1', 'name', 'type:1', 'm_Name']]];
    const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, records: [['REC;9:1', '', B, '']], made: [A, B], objects, refresh: true });
    assert.equal(ans.ok, true, ans.error);
    assert.deepEqual(ans.leaves.filter(l => l.pair[3] === 'm_Name').map(l => l.pair[2]), [A], 'a record outranked a rule');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

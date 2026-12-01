import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { decide, skipOf, generate, landings, NONE } from '../shell/kernel.mjs';
import { parseGid, parseType, fileModel, objectOf } from '../backend/unity/unityfile.mjs';
import { parseUnityYaml } from '../backend/unity/yaml.mjs';
import { fold, mintFileId, relKey } from '../backend/unity/ids.mjs';
import { valueOf } from '../backend/unity/value.mjs';
import { designJsonOf, open } from '../frontend/figma/session.mjs';
import { projectView } from '../shell/model.mjs';
import { loadAdapter, dispatch } from '../shell/cli.mjs';

const HEX = '0123456789abcdef0123456789abcdef';
const row = (r, table = 0) => Object.assign([...r], { table });

function ctxFor(tables, { generated = [] } = {}) {
  const rows = tables.flatMap((table, i) => table.map(r => row(r, i)));
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r[0])) byKey.set(r[0], []);
    byKey.get(r[0]).push(r);
  }
  return {
    rows, byKey,
    made: new Map(), objectsOf: new Map(), held: {}, unseen: new Set(),
    generated: new Set(generated), memo: new Map(),
    view: () => ({ pathOf: guid => guid === 'f'.repeat(32) ? 'Assets/Fake.prefab' : '' }),
    unityFile: () => null,
    sourceOf: () => undefined,
  };
}

const entry = (key, type = 'FRAME', extraNames = []) => ({
  node: { id: '1:2', type, name: 'Hello', transform: {}, size: { x: 10, y: 20 }, children: [] },
  parent: null,
  children: [],
  names: [{ key, at: 'own' }, ...extraNames, { key: type, at: 'type' }],
});

test('SPEC 4.1: gid and type target grammar parse into wire fields', () => {
  const gid = `GlobalObjectId_V1-1-${HEX}-123-456`;
  assert.deepEqual(parseGid(gid), { type: '1', guid: HEX, object: '123', prefab: '456' });
  assert.equal(parseGid('GlobalObjectId_V1-1-not-a-guid-123-456'), null);
  assert.deepEqual(parseType('type:224'), { cls: 224, script: null });
  assert.deepEqual(parseType(`type:114:${HEX}`), { cls: 114, script: HEX });
  assert.equal(parseType('type:114:nothex'), null);
});

test('SPEC 3.1/4.1: yaml preserves fileID/guid strings and unsafe integers', () => {
  const text = [
    '--- !u!1 &9223372036854775807',
    'GameObject:',
    '  m_Name: Root',
    '  m_Ref: {fileID: 9007199254740993, guid: 0123456789abcdef0123456789abcdef, type: 3}',
    '  m_Big: 9007199254740993',
    '  m_Safe: 42',
  ].join('\n');
  const [doc] = parseUnityYaml(text);
  assert.equal(doc.fileID, '9223372036854775807');
  assert.equal(doc.members.m_Ref.fileID, '9007199254740993');
  assert.equal(doc.members.m_Ref.guid, HEX);
  assert.equal(doc.members.m_Big, '9007199254740993');
  assert.equal(doc.members.m_Safe, 42);
});

test('SPEC 3.1/4.1: nested member identity uses XOR then positive int63 mask', () => {
  const srcGuid = 'a'.repeat(32);
  const yaml = [
    '--- !u!1001 &555',
    'PrefabInstance:',
    '  m_SourcePrefab: {fileID: 100100000, guid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, type: 3}',
    '  m_Modification:',
    '    m_Modifications: []',
  ].join('\n');
  const mask = (1n << 63n) - 1n;
  const folded = `${(555n ^ 777n) & mask}`;
  const model = fileModel(yaml);
  const sourceOf = guid => guid === srcGuid ? {
    objects: new Map([['777', { typeName: 'RectTransform', classId: 224, members: { m_Name: 'Member' } }]]),
  } : undefined;
  const hit = objectOf(model, { type: '1', guid: HEX, object: folded, prefab: '0' }, sourceOf);
  assert.equal(hit?.classId, 224);
  assert.deepEqual(hit?.g, { type: '1', guid: HEX, object: '777', prefab: '555' });
  assert.equal(fold(['555', '777']), folded);
});

test('SPEC 3.3: relative keys strip I only when not followed by a colon', () => {
  assert.equal(relKey('doc;I1:2;I3:4', 'doc;I1:2'), '3:4');
  assert.equal(relKey('doc;I1:2;I:4', 'doc;I1:2'), 'I:4');
});

test('SPEC I-K3: the upper rule table wins at the same key and field', () => {
  const ctx = ctxFor([
    [['FRAME', 'name', 'type:1', 'm_Name']],
    [['FRAME', 'name', 'type:4', 'm_Name']],
  ]);
  // decide() is whole-row resolution, so exercise the same upper-row contract through landings.
  const target = `GlobalObjectId_V1-2-${HEX}-100-0`;
  ctx.byKey.set('doc;1:2', [row(['doc;1:2', '', target, ''], 0)]);
  ctx.generated.add(target);
  const ls = landings(ctx, entry('doc;1:2'));
  const nameRows = ls.filter(l => l.declared[1] === 'name');
  assert.equal(nameRows.length, 1);
  assert.equal(nameRows[0].declared[2], 'type:1');
});

test('SPEC I-K1/I-K2: type fallback requires generation ownership, and key rows do not shadow it', () => {
  const target = `GlobalObjectId_V1-2-${HEX}-100-0`;
  const tables = [[
    ['doc;1:2', '', target, ''],
    ['doc;1:2', 'name', 'type:1', 'm_Name'],
    ['FRAME', 'name', 'type:1', 'm_Name'],
  ]];

  const unowned = ctxFor(tables);
  const unownedRows = landings(unowned, entry('doc;1:2')).filter(l => l.declared[1] === 'name');
  assert.equal(unownedRows.length, 2, 'rows at own and type keys emit independently');
  assert.equal(unownedRows.filter(l => l.value !== undefined).length, 1,
    'the type-level row is gated off because the target is not directly generated');

  const owned = ctxFor(tables, { generated: [target] });
  const ownedRows = landings(owned, entry('doc;1:2')).filter(l => l.declared[1] === 'name');
  assert.equal(ownedRows.length, 2);
  assert.equal(ownedRows.filter(l => l.value !== undefined).length, 2,
    'direct ctx.generated membership admits the type-level channel without removing the key-level channel');
});

test('SPEC I-K4/I-K5: object kind is component-root-only and none propagates to descendants', () => {
  const obj = `GlobalObjectId_V1-2-${HEX}-100-0`;
  const ownOnly = ctxFor([[['doc;1:2', '', obj, '']]]);
  assert.equal(decide(ownOnly, entry('doc;1:2')).kind, 'types',
    'an object row at at:own must not decide object kind');

  const componentRoot = ctxFor([[['component-token', '', obj, '']]]);
  const e = entry('doc;1:2', 'INSTANCE', [{ key: 'component-token', at: 'component' }]);
  assert.equal(decide(componentRoot, e).kind, 'object');

  const typeOne = ctxFor([[['FRAME', '', 'type:1', '']]]);
  assert.deepEqual(decide(typeOne, entry('doc;1:2')).rows, [], 'type:1 is anchor mechanics, not a deciding component type');

  const noneCtx = ctxFor([[['parent-key', '', NONE, '']]]);
  const parent = { node: { id: 'p', type: 'FRAME', name: 'P' }, parent: null, children: [], names: [{ key: 'parent-key', at: 'own' }] };
  const child = { node: { id: 'c', type: 'FRAME', name: 'C' }, parent, children: [], names: [{ key: 'child-key', at: 'own' }] };
  assert.equal(skipOf(noneCtx, child), 'parent-key');
});

test('SPEC I-K6/I-K7: generation refuses counterparts and records ownership only as made rows', () => {
  const parentGid = `GlobalObjectId_V1-2-${HEX}-900-0`;
  const target = `GlobalObjectId_V1-2-${HEX}-100-0`;
  const paired = ctxFor([[['doc;1:2', '', target, '']]]);
  assert.throws(() => generate(paired, null, entry('doc;1:2'), parentGid), /already has a counterpart/);

  const a = ctxFor([[]]);
  const b = ctxFor([[]]);
  const outA = generate(a, null, entry('doc;1:2'), parentGid);
  const outB = generate(b, null, entry('doc;1:2'), parentGid);
  assert.deepEqual(outA, outB, 'deterministic seed contract makes regeneration stable');
  assert.equal(outA.added.length, 1);
  assert.ok(outA.added[0].components.includes('type:224'), 'generated UI objects carry baseline RectTransform');
  assert.deepEqual(outA.records, [['doc;1:2', '', outA.added[0].unity, '']]);
});

test('SPEC 3.3/I-K12: upstream paints stays lossless across gradients, blend modes, and CROP images', () => {
  const solid = { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } };
  const grad = { type: 'GRADIENT_LINEAR', stops: [{ position: 0, color: { r: 1, g: 1, b: 1, a: 1 } }] };
  const mult = { ...solid, blendMode: 'MULTIPLY' };
  const crop = { type: 'IMAGE', imageScaleMode: 'CROP', imageHash: 'abc' };
  assert.deepEqual(valueOf('paints', [grad], {}).v, { layers: [grad] });
  assert.deepEqual(valueOf('paints', [mult], {}).v, { layers: [mult] });
  assert.deepEqual(valueOf('paints', [crop], { image: h => `sprite:${h}` }).v, {
    layers: [{ ...crop, sprite: 'sprite:abc' }],
  });
});

test('SPEC 3.3/I-K12: upstream text.figma and autoresize pass lossless Figma facts without TMP markup or lossy bools', () => {
  const cells = new Map([
    ['textData.characterStyleIDs', [0, 0, 0, 0]],
    ['textData.styleOverrideTable', { 0: { letterSpacing: { value: 50, units: 'PERCENT' } } }],
  ]);
  const spaced = valueOf('text.figma', 'a<b!', { cells });
  assert.equal(spaced.v.characters, 'a<b!');
  assert.equal(spaced.v.runs.length, 1);
  assert.deepEqual(spaced.v.runs[0].style.letterSpacing, { value: 50, units: 'PERCENT' });

  cells.set('textData.styleOverrideTable', { 0: { textCase: 'TITLE' } });
  const title = valueOf('text.figma', 'abcd', { cells });
  assert.equal(title.v.characters, 'abcd');
  assert.equal(title.v.runs[0].style.textCase, 'TITLE');

  assert.equal(valueOf('autoresize', 'HEIGHT', {}).v, 'HEIGHT');
  assert.equal(valueOf('autoresize', 'WIDTH_AND_HEIGHT', {}).v, 'WIDTH_AND_HEIGHT');
});

test('folded type-1 nested prefab anchor resolves component targets to canonical folded GIDs', () => {
  const srcGuid = 'a'.repeat(32);
  const hostGuid = 'b'.repeat(32);
  const mask = (1n << 63n) - 1n;
  const foldedGo = `${(555n ^ 777n) & mask}`;
  const expectedRt = `${(555n ^ 888n) & mask}`;
  const anchor = `GlobalObjectId_V1-1-${hostGuid}-${foldedGo}-0`;
  const hostYaml = [
    '--- !u!1001 &555',
    'PrefabInstance:',
    `  m_SourcePrefab: {fileID: 100100000, guid: ${srcGuid}, type: 3}`,
    '  m_Modification:',
    '    m_Modifications: []',
  ].join('\n');
  const hostModel = fileModel(hostYaml);
  const src = {
    objects: new Map([
      ['777', { typeName: 'GameObject', classId: 1, members: { m_Name: 'Btn', m_Component: [{ component: { $ref: '888', type: 3 } }] } }],
      ['888', { typeName: 'RectTransform', classId: 224, members: { m_GameObject: { $ref: '777', type: 3 } } }],
    ]),
  };
  const ctx = ctxFor([
    [
      ['doc;1:2', '', anchor, ''],
      ['comp-tok', '', `GlobalObjectId_V1-1-${srcGuid}-1001-0`, ''],
      ['INSTANCE', 'size.x', 'type:224', 'm_SizeDelta.x'],
      ['INSTANCE', 'fillPaints', 'type:114:fe87c0e1cc204ed48ad3b37840f39efc', 'm_Color'],
    ],
  ], { generated: [anchor] });
  ctx.unityFile = g => (g === hostGuid ? { model: hostModel } : null);
  ctx.sourceOf = g => (g === srcGuid ? src : undefined);
  ctx.view = () => ({ pathOf: g => (g === hostGuid ? 'Assets/Host.prefab' : g === srcGuid ? 'Assets/Src.prefab' : '') });
  const e = entry('doc;1:2', 'INSTANCE', [{ key: 'comp-tok', at: 'component' }]);
  e.node.fillPaints = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }];
  const ls = landings(ctx, e);
  const sx = ls.find(l => l.declared[1] === 'size.x');
  assert.equal(sx?.pair?.[2], `GlobalObjectId_V1-1-${hostGuid}-${expectedRt}-0`);
  assert.notEqual(sx?.value, undefined);
  const fp = ls.find(l => l.declared[1] === 'fillPaints');
  assert.equal(fp?.value, undefined, 'structure fillPaints rule is gated off on PrefabInstance root');
});

function storeZip(entries) {
  const chunks = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name, 'utf8');
    const body = Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 10);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(n.length, 26);
    chunks.push(local, n, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 10);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(body.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, n]));
    offset += local.length + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, end]);
}

test('SPEC 0/I-K10: bare .fig is rejected and zip traversal cannot escape the document folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-spec-'));
  try {
    const fig = path.join(dir, 'bare.fig');
    fs.writeFileSync(fig, 'not a zip');
    assert.throws(() => designJsonOf(fig, path.join(dir, 'work')), /bare \.fig is not a document source/);

    const zip = path.join(dir, 'evil.zip');
    fs.writeFileSync(zip, storeZip([['../evil.txt', 'x'], ['design.json', '{}']]));
    const out = path.join(dir, 'zipwork');
    fs.mkdirSync(out, { recursive: true });
    assert.throws(() => designJsonOf(zip, out), /zip entry escapes the folder/);
    assert.equal(fs.existsSync(path.join(out, 'evil.txt')), false);
    assert.equal(fs.existsSync(path.join(dir, 'evil.txt')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SPEC 4.2: deterministic fileID minting stays positive int63', () => {
  for (const seed of ['instance:a/b', 'copy:a/b', 'plain:p/b', 'high-bit-check']) {
    const a = mintFileId(seed);
    const b = mintFileId(seed);
    assert.equal(a, b);
    assert.ok(a > 0n);
    assert.ok(a <= (1n << 63n) - 1n);
  }
});

test('AGENT §2/§3: core works standalone with zero sibling scans for figma-adapter or unity', async () => {
  assert.equal(await loadAdapter(null), null, 'omitting --adapter/F2U_ADAPTER returns null without sibling scan');
  await assert.rejects(() => loadAdapter('/nonexistent/f2u-missing-adapter.mjs'), /adapter not found/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-standalone-'));
  try {
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true });
    const view = projectView(proj, path.join(dir, 'work'), [], true);
    assert.deepEqual(view.paths(), [], 'projectView does not implicitly scan sibling ../unity packages');

    const plainJson = path.join(dir, 'plain.json');
    fs.writeFileSync(plainJson, JSON.stringify({
      _origin: { fileKey: 'STANDALONE1' },
      document: { id: '0:0', type: 'DOCUMENT', name: 'Plain', children: [{ id: '0:1', type: 'CANVAS', name: 'P1', children: [] }] },
    }));
    const opened = open(plainJson, path.join(dir, 'out'));
    assert.equal(opened.fileKey, 'STANDALONE1');

    const zipWithFig = path.join(dir, 'with-fig.zip');
    fs.writeFileSync(zipWithFig, storeZip([['design.json', '{}'], ['selection.fig', 'stub']]));
    assert.throws(() => designJsonOf(zipWithFig, path.join(dir, 'figwork')), /selection\.fig requires opts\.fig2design/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
    assert.ok(ans.components && typeof ans.components === 'object' && typeof ans.components.kind === 'string',
      'component decision present');
    assert.ok(!('nodeFacts' in ans), 'fields answer must not serialize a flat nodeFacts map');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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
    const landed = (pairs, records, engine) => {
      const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, records, made: [A, B], objects, refresh: true, engine });
      assert.equal(ans.ok, true, ans.error);
      return { at: ans.leaves.filter(l => l.pair[3] === 'm_Name').map(l => l.pair[2]), faults: ans.faults.filter(f => f.kind === 'bad-record' || f.kind === 'bad-row') };
    };
    for (const engine of ['legacy', 'reconcile']) {
      assert.deepEqual(landed([[['REC;7:2', '', A, ''], nameRow]], [['REC;7:2', '', B, '']], engine).at, [A], `${engine}: a record outranked an explicit row`);
      assert.deepEqual(landed([[nameRow]], [['REC;7:2', '', B, '']], engine).at, [B], `${engine}: a record alone no longer pairs`);
      assert.deepEqual(landed([[nameRow]], [['REC;7:2', 'name', B, 'm_Name']], engine).faults.map(f => f.kind), ['bad-record'], engine);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SPEC I-E12: a rule at any of a node’s names outranks a record at a more specific name (both engines)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-records-'));
  try {
    const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
    fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const at = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
    // 9:1 is a member of a local component: its names are its own key, then the component key ck/9:1.
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'REC' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: [
        { id: '9:0', type: 'COMPONENT', name: 'C', componentKey: 'ck', visible: true, size: { x: 50, y: 50 }, transform: at, children: [
          { id: '9:1', type: 'TEXT', name: 'Label', visible: true, size: { x: 10, y: 20 }, transform: at, textData: { characters: 'hi' }, children: [] }] }] }] },
    components: { '9:0': { key: 'ck', name: 'C', remote: false } } }));
    const A = `GlobalObjectId_V1-2-${HEX}-100-0`, B = `GlobalObjectId_V1-2-${HEX}-200-0`;
    const objects = { [A]: { comps: [] }, [B]: { comps: [] } };
    const pairs = [[['ck/9:1', '', A, ''], ['REC;9:1', 'name', 'type:1', 'm_Name']]];
    for (const engine of ['legacy', 'reconcile']) {
      const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, records: [['REC;9:1', '', B, '']], made: [A, B], objects, refresh: true, engine });
      assert.equal(ans.ok, true, ans.error);
      assert.deepEqual(ans.leaves.filter(l => l.pair[3] === 'm_Name').map(l => l.pair[2]), [A], `${engine}: a record outranked a rule`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

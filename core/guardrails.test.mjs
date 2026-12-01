// Guardrails for AGENTS.md: keep core/ mechanism-only and pin the contract agents rely on.
// Static checks fail when core/ or a stage folder grows new special-case vocabulary, or when an
// import crosses a stage boundary the wrong way. This file is a guard: widen an
// allowlist only in a guard-only commit (AGENTS.md "Hard constraints").
// Tests marked `todo` encode known bugs: fix the code, then drop `todo` in a guard-only commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DECLARATIONS, domainOf } from '../frontend/figma/figma.mjs';
import { parseGid, parseType } from '../backend/unity/unityfile.mjs';
import { dispatch } from '../shell/cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Stage folders (AGENTS.md five-map table). Every file in them is scanned, wherever it lives.
const STAGES = ['core', 'frontend/figma', 'backend/unity', 'shell'];
const SOURCES = STAGES.flatMap(d => (fs.existsSync(path.join(ROOT, d)) ? fs.readdirSync(path.join(ROOT, d)) : [])
  .filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs')).map(f => `${d}/${f}`)).sort();
// The kernel files carry no domain vocabulary at all and import nothing but each other.
const KERNEL = ['core/reconcile.mjs', 'core/rows.mjs'];
const source = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const base = f => path.posix.basename(f);
const found = (text, re) => [...new Set([...text.matchAll(re)].map(m => m[1]))].sort();
const extra = (have, allowed) => have.filter(x => !allowed.includes(x));

// --- static: vocabulary ratchets -------------------------------------------------

const STRUCTURAL_TYPES = ['CANVAS', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SYMBOL'];
const ERRNO = ['EACCES', 'ENOENT', 'EPERM', 'EROFS'];
// Keyed by file name, so a file keeps (and never widens) its allowance when it moves.
const CAPS_BY_FILE = {
  'figma.mjs': ['TEXT'], // grandfathered: text cells are read only on TEXT nodes
  'value.mjs': ['BOTTOM', 'CENTER', 'HEIGHT', 'IMAGE', 'JUSTIFIED', 'LEFT', 'NONE', 'RIGHT', 'TOP', 'TRUNCATE', 'WIDTH_AND_HEIGHT'], // Figma enum vocabulary
  'yaml.mjs': ['FALSE', 'NULL', 'TRUE'],
};

test('GUARD vocabulary: no new uppercase literals (Figma node types, enums) in core/', () => {
  for (const f of SOURCES) {
    const caps = found(source(f), /['"]([A-Z][A-Z_]{2,})['"]/g);
    assert.deepEqual(extra(caps, KERNEL.includes(f) ? [] : [...STRUCTURAL_TYPES, ...ERRNO, ...(CAPS_BY_FILE[base(f)] ?? [])]), [],
      `${f}: new uppercase literal. Branching on a Figma type belongs in a rule row (AGENTS.md "Where a new mapping goes").`);
  }
});

// Unity serialization members core/ must read to walk files, prefab instances, and hierarchy.
const ENGINE_MEMBERS = [
  'm_Children', 'm_Component', 'm_CorrespondingSourceObject', 'm_Father', 'm_GameObject', 'm_Modification',
  'm_Modifications', 'm_Name', 'm_PrefabInstance', 'm_RemovedComponents', 'm_RemovedGameObjects', 'm_Script',
  'm_SourcePrefab', 'm_TransformParent',
];

test('GUARD vocabulary: no Unity property paths beyond engine serialization members', () => {
  for (const f of SOURCES)
    assert.deepEqual(extra(found(source(f), /\b(m_[A-Za-z0-9_]+)/g), KERNEL.includes(f) ? [] : ENGINE_MEMBERS), [],
      `${f}: Unity property paths are policy and belong in rule tables.`);
});

test('GUARD vocabulary: no GUIDs except the all-zero sentinel', () => {
  for (const f of SOURCES)
    assert.deepEqual(extra(found(source(f), /\b([0-9a-fA-F]{32})\b/g), ['0'.repeat(32)]), [],
      `${f}: component and script GUIDs belong in rule tables.`);
});

test('GUARD vocabulary: only engine-mechanic type: targets (type:1 anchor, type:224 baseline)', () => {
  for (const f of SOURCES)
    assert.deepEqual(extra(found(source(f), /['"`](type:\d+[^'"`]*)['"`]/g), KERNEL.includes(f) ? [] : ['type:1', 'type:224']), [],
      `${f}: type targets belong in rule tables.`);
});

test('GUARD core: core/ holds only the domain-free kernel', () => {
  assert.deepEqual(SOURCES.filter(f => f.startsWith('core/')), [...KERNEL].sort(),
    'domain code belongs in frontend/, backend/ or shell/ (AGENTS.md five-map table)');
  assert.ok(!fs.existsSync(path.join(ROOT, 'core', 'compiler')), 'core/compiler/ is gone; do not bring it back');
});

// Imports flow one way (Ax1): the kernel files import nothing but each other; core/ imports only
// core/; frontend/ (λ) and backend/ (ρ, μ) import only themselves and core/, never each other or
// shell/; shell/ composes everything. Only node: built-ins come from outside the repo.
const MAY_IMPORT = {
  'core/': ['core/'],
  'frontend/': ['frontend/', 'core/'],
  'backend/': ['backend/', 'core/'],
  'shell/': ['shell/', 'frontend/', 'backend/', 'core/'],
};

test('GUARD boundary: imports respect the stage order, and only cli.mjs loads code dynamically', () => {
  assert.ok(SOURCES.length > 10 && SOURCES.some(f => f.startsWith('shell/')), 'vacuous: no stage sources found');
  for (const f of SOURCES) {
    const text = source(f);
    const allowed = MAY_IMPORT[Object.keys(MAY_IMPORT).find(p => f.startsWith(p))];
    for (const spec of found(text, /\bfrom\s+['"]([^'"]+)['"]/g)) {
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('.'), `${f} imports package ${spec}`);
      const rel = path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, f)), spec)).split(path.sep).join('/');
      if (KERNEL.includes(f)) assert.ok(KERNEL.includes(rel), `${f} imports ${rel}: the kernel imports only kernel files`);
      else assert.ok(allowed.some(p => rel.startsWith(p)), `${f} imports ${rel}: stage boundary`);
    }
    if (base(f) !== 'cli.mjs') assert.ok(!/\bimport\s*\(/.test(text), `${f}: dynamic import is reserved for the adapter in cli.mjs`);
  }
});

// --- dynamic: contract properties ------------------------------------------------

const HEX = '0123456789abcdef0123456789abcdef';
const PREFAB_GUID = 'f'.repeat(32);
const rng = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const textNode = (id, extra = {}) => ({
  id, type: 'TEXT', name: `n${id}`, visible: true, opacity: 1,
  transform: { m00: 1, m01: 0, m02: 3, m10: 0, m11: 1, m12: 4 }, size: { x: 10, y: 20 },
  fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }], fontSize: 12,
  textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'NONE', textData: { characters: 'hi' }, children: [], ...extra,
});
const TYPE_TARGETS = ['type:1', 'type:224', `type:114:${HEX}`];

// A world through the real command: a plain TEXT node bound to a scene object, and an instance of
// component TOK (bound to Src.prefab) whose member TEXT derives into the scene instance.
const SCENE = 'e'.repeat(32);
const sceneGid = (object, prefab = '0') => `GlobalObjectId_V1-2-${SCENE}-${object}-${prefab}`;
const fileGid = object => `GlobalObjectId_V1-1-${PREFAB_GUID}-${object}-0`;
const OBJ = sceneGid(100), INST = sceneGid(1, 555), MEMBER = sceneGid(11, 555);
const compsOf = (go, rt, tmp) => ({ comps: [{ cls: 1, object: go }, { cls: 224, object: rt }, { cls: 114, object: tmp, script: HEX }] });
const OBJECTS = {
  [OBJ]: { parent: null, ...compsOf('100', '101', '102') },
  [INST]: { parent: null, source: PREFAB_GUID, ...compsOf('1', '2', '3') },
  [MEMBER]: { parent: INST, source: PREFAB_GUID, ...compsOf('11', '12', '13') },
};
const SRC_PREFAB = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:',
  '--- !u!1 &1', 'GameObject:', '  m_Name: Inst', '  m_Component:', '  - component: {fileID: 2}',
  '--- !u!224 &2', 'RectTransform:', '  m_GameObject: {fileID: 1}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 12}',
  '--- !u!1 &11', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 12}', '  - component: {fileID: 13}',
  '--- !u!224 &12', 'RectTransform:', '  m_GameObject: {fileID: 11}', '  m_Father: {fileID: 2}', '  m_Children: []',
  '--- !u!114 &13', 'MonoBehaviour:', '  m_GameObject: {fileID: 11}', `  m_Script: {fileID: 11500000, guid: ${HEX}, type: 3}`, ''].join('\n');
const kWorld = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-guard-'));
  const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(project, 'Assets', 'Src.prefab'), SRC_PREFAB);
  fs.writeFileSync(path.join(project, 'Assets', 'Src.prefab.meta'), `fileFormatVersion: 2\nguid: ${PREFAB_GUID}\n`);
  const at0 = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'G' }, components: { '9:0': { key: 'TOK', name: 'Tok', remote: true } },
    document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: [textNode('1:2'),
        { id: '2:1', type: 'INSTANCE', name: 'Inst', componentId: '9:0', visible: true, size: { x: 50, y: 50 }, transform: at0, children: [textNode('I2:1;3:1')] }] },
      { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: [
        { id: '9:0', type: 'COMPONENT', name: 'Tok', componentKey: 'TOK', size: { x: 50, y: 50 }, transform: at0, children: [textNode('3:1')] }] }] } }));
  const ask = (command, pairs, made, extra = {}) => dispatch({ command, project, work, docs: [doc], pairs, made, objects: OBJECTS, doc: 0, ...extra });
  return { ask, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const BINDS = [['G;1:2', '', OBJ, ''], ['G;2:1', '', INST, ''], ['TOK', '', fileGid(1), ''], ['TOK/3:1', '', fileGid(11), '']];
// A leaf lands on an object when it targets the object or one of its components.
const on = (gid, leaf) => { const g = parseGid(gid), t = parseGid(leaf.pair[2]); return !!t && t.guid === g.guid && t.prefab === g.prefab && OBJECTS[gid].comps.some(c => c.object === t.object); };

test('GUARD SPEC I-K1 property: type rows never write objects outside generation ownership, and only content into generated Prefab internals', () => {
  const r = rng(20261201);
  const w = kWorld();
  try {
    let generatedWrites = 0, memberWrites = 0;
    const fields = Object.keys(DECLARATIONS);
    for (let trial = 0; trial < 200; trial++) {
      const typeRows = [['TEXT', 'name', 'type:1', 'm_Name'],
        ...Array.from({ length: 6 }, () => ['TEXT', pick(r, fields), pick(r, TYPE_TARGETS), 'm_X'])];
      const pairs = [[...BINDS, ...typeRows]];
      const typeLeaves = a => { assert.equal(a.ok, true, a.error); return a.leaves.filter(l => l.declared[0] === 'TEXT'); };

      // Plain object bound by an artist (brownfield) vs the same object generated by the tool.
      assert.deepEqual(typeLeaves(w.ask('sync', pairs, [], { refresh: trial === 0 })).filter(l => on(OBJ, l)), [], 'brownfield object received a type-row write');
      generatedWrites += typeLeaves(w.ask('sync', pairs, [OBJ])).filter(l => on(OBJ, l)).length;

      // Member of a generated Prefab instance: only content-domain type rows may land.
      const inGen = typeLeaves(w.ask('sync', pairs, [INST])).filter(l => on(MEMBER, l));
      for (const l of inGen) assert.equal(domainOf(l.declared[1]), 'content', `non-content field ${l.declared[1]} leaked into a Prefab internal`);
      memberWrites += inGen.length;
    }
    assert.ok(generatedWrites > 0, 'generated object got no type-row writes (property is vacuous)');
    assert.ok(memberWrites > 0, 'no content write reached a generated Prefab internal (property is vacuous)');
  } finally { w.done(); }
});

// Through the real command: rows reach sync only via the boundary parser, so a malformed target
// is reported as a fault and is never emitted as a write target.
test('GUARD G10: every emitted write target parses as a gid or type: address, and every bad target is a fault', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-g10-'));
  try {
    const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
    fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'G10' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: [textNode('1:2')] }] } }));
    const r = rng(7);
    const good = [`GlobalObjectId_V1-2-${HEX}-5-0`, `unity:GlobalObjectId_V1-2-${HEX}-6-0`, 'type:224', `type:114:${HEX}`];
    const bad = ['none', 'GlobalObjectID_V1-typo', 'type224', '', 'noesis:Button'];
    let emitted = 0, rejected = 0;
    for (let trial = 0; trial < 60; trial++) {
      const pairs = [Array.from({ length: 4 }, () => ['G10;1:2', pick(r, ['name', 'size.x', 'visible']), pick(r, [...good, ...bad]), 'm_X'])];
      // The answer's faults also carry pairing faults; the row faults are exactly the bad rows.
      // The editor answers its object round; κ writes an explicit scene target only once it is known.
      const objects = Object.fromEntries([5, 6].map(o => [`GlobalObjectId_V1-2-${HEX}-${o}-0`, { parent: null, comps: [] }]));
      const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, objects, refresh: trial === 0 });
      assert.equal(ans.ok, true, ans.error);
      for (const l of ans.leaves) assert.ok(parseGid(l.pair[2]) || parseType(l.pair[2]), `unparsed target emitted: ${l.pair[2]}`);
      emitted += ans.leaves.length;
      const badRows = pairs[0].filter(p => bad.includes(p[2]));
      assert.deepEqual(ans.faults.filter(x => x.row !== undefined).map(x => JSON.stringify(x.row)).sort(), badRows.map(p => JSON.stringify(p)).sort(), 'a bad target was not reported as a fault');
      rejected += badRows.length;
    }
    assert.ok(emitted > 20 && rejected > 20, `vacuous: ${emitted} leaves emitted, ${rejected} bad rows`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The editor runs one process per command, but the CLI keeps caches (workspace, project view,
// parsed files) for the life of a process: no answer may depend on which commands ran before it.
test('GUARD G9: an answer does not depend on which commands ran first in the process', () => {
  const pairs = [[...BINDS, ['TEXT', 'textData.characters', `type:114:${HEX}`, 'm_text']]];
  const commands = [['tree', {}], ['fields', { node: 'I2:1;3:1' }], ['sync', {}], ['preview', { node: '1:2' }], ['fields', { node: '1:2' }]];
  const run = order => {
    const w = kWorld();
    try {
      w.ask('status', pairs, [INST], { refresh: true });
      const out = {};
      for (const i of order) { const [c, x] = commands[i]; out[i] = JSON.stringify(w.ask(c, pairs, [INST], x)); }
      return out;
    } finally { w.done(); }
  };
  const alone = Object.fromEntries(commands.map((_, i) => [i, run([i])[i]]));
  assert.ok(JSON.parse(alone[2]).leaves.length > 0 && JSON.parse(alone[0]).nodes.some(n => n.unity === MEMBER), 'vacuous: the fixture neither writes nor derives');
  for (const order of [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3]])
    assert.deepEqual(run(order), alone, `answers changed with command order ${order}`);
});

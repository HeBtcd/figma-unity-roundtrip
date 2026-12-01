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

import { corr, landings } from '../shell/kernel.mjs';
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
  'm_Modifications', 'm_Name', 'm_PrefabInstance', 'm_Script', 'm_SourcePrefab', 'm_TransformParent',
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
const row = (r, table = 0) => Object.assign([...r], { table });
const ctxFor = (rows, { generated = [], held = {} } = {}) => {
  const byKey = new Map();
  for (const r of rows) { if (!byKey.has(r[0])) byKey.set(r[0], []); byKey.get(r[0]).push(r); }
  return {
    rows, byKey, made: new Map(), objectsOf: new Map(), held, unseen: new Set(),
    generated: new Set(generated), memo: new Map(), ws: { authoritative: new Map() },
    view: () => ({ pathOf: g => (g === PREFAB_GUID ? 'Assets/Fake.prefab' : '') }),
    unityFile: () => null, sourceOf: () => undefined,
  };
};
const rng = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const textNode = id => ({
  id, type: 'TEXT', name: `n${id}`, visible: true, opacity: 1,
  transform: { m00: 1, m01: 0, m02: 3, m10: 0, m11: 1, m12: 4 }, size: { x: 10, y: 20 },
  fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }], fontSize: 12,
  textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'NONE', textData: { characters: 'hi' }, children: [],
});
const comps = { comps: [{ cls: 224, object: '101' }, { cls: 114, object: '102', script: HEX }] };
const TYPE_TARGETS = ['type:1', 'type:224', `type:114:${HEX}`];
const typeLeaves = (ctx, e) => landings(ctx, e).filter(l => l.value !== undefined && l.declared[0] === 'TEXT');

test('GUARD SPEC I-K1 property: type rows never write objects outside generation ownership, and only content into generated Prefab internals', () => {
  const r = rng(20261201);
  for (let trial = 0; trial < 200; trial++) {
    const fields = Object.keys(DECLARATIONS);
    const typeRows = [row(['TEXT', 'name', 'type:1', 'm_Name']),
      ...Array.from({ length: 6 }, () => row(['TEXT', pick(r, fields), pick(r, TYPE_TARGETS), 'm_X']))];

    // Plain object bound by an artist (brownfield) vs the same object generated by the tool.
    const obj = `GlobalObjectId_V1-2-${HEX}-100-0`;
    const plain = { node: textNode('1:2'), parent: null, children: [], names: [{ key: 'doc;1:2', at: 'only' }, { key: 'TEXT', at: 'type' }] };
    const bound = [row(['doc;1:2', '', obj, '']), ...typeRows];
    assert.deepEqual(typeLeaves(ctxFor(bound, { held: { [obj]: comps } }), plain), [], 'brownfield object received a type-row write');
    assert.ok(typeLeaves(ctxFor(bound, { generated: [obj], held: { [obj]: comps } }), plain).length > 0, 'generated object got no type-row writes (property is vacuous)');

    // Member of a generated Prefab instance: only content-domain type rows may land.
    const inst = `GlobalObjectId_V1-2-${HEX}-200-0`, member = `GlobalObjectId_V1-2-${HEX}-201-0`;
    const root = { node: { id: '2:1', type: 'INSTANCE', name: 'Inst', children: [] }, parent: null, children: [],
      names: [{ key: 'doc;2:1', at: 'own' }, { key: 'TOK', at: 'component', token: 'TOK' }, { key: 'INSTANCE', at: 'type' }] };
    const kid = { node: textNode('2:2'), parent: root, children: [],
      names: [{ key: 'doc;2:2', at: 'own' }, { key: 'TOK/9:9', at: 'component', token: 'TOK' }, { key: 'TEXT', at: 'type' }] };
    root.children.push(kid);
    const ctx = ctxFor([
      row(['doc;2:1', '', inst, '']), row(['TOK', '', `GlobalObjectId_V1-1-${PREFAB_GUID}-1-0`, '']),
      row(['doc;2:2', '', member, '']), ...typeRows,
    ], { generated: [inst], held: { [member]: comps } });
    for (const l of typeLeaves(ctx, kid))
      assert.equal(domainOf(l.declared[1]), 'content', `non-content field ${l.declared[1]} leaked into a Prefab internal`);
  }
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
      // Both engines. The answer's faults also carry pairing faults; the row faults are exactly the bad rows.
      for (const engine of ['legacy', 'reconcile']) {
        const ans = dispatch({ command: 'sync', project, work, docs: [doc], pairs, refresh: trial === 0, engine });
        assert.equal(ans.ok, true, ans.error);
        for (const l of ans.leaves) assert.ok(parseGid(l.pair[2]) || parseType(l.pair[2]), `${engine}: unparsed target emitted: ${l.pair[2]}`);
        emitted += ans.leaves.length;
        const badRows = pairs[0].filter(p => bad.includes(p[2]));
        assert.deepEqual(ans.faults.filter(x => x.row !== undefined).map(x => JSON.stringify(x.row)).sort(), badRows.map(p => JSON.stringify(p)).sort(), `${engine}: a bad target was not reported as a fault`);
        rejected += badRows.length;
      }
    }
    assert.ok(emitted > 20 && rejected > 20, `vacuous: ${emitted} leaves emitted, ${rejected} bad rows`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('GUARD G9: a counterpart does not depend on which queries ran first', () => {
  const anchor = `GlobalObjectId_V1-2-${HEX}-10-555`, memberGid = `GlobalObjectId_V1-1-${PREFAB_GUID}-777-0`;
  const build = () => {
    const ctx = ctxFor([row(['doc;1:1', '', anchor, '']), row(['TOK/3:4', '', memberGid, ''])], { held: { [anchor]: { source: PREFAB_GUID } } });
    const b = { node: { id: '1:1', name: 'B' }, parent: null, children: [],
      names: [{ key: 'doc;1:1', at: 'own' }, { key: 'TOK', at: 'component', token: 'TOK' }, { key: 'INSTANCE', at: 'type' }] };
    const e = { node: { id: '1:2', name: 'E' }, parent: b, children: [],
      names: [{ key: 'doc;1:2', at: 'own' }, { key: 'TOK/3:4', at: 'component', token: 'TOK' }, { key: 'TEXT', at: 'type' }] };
    b.children.push(e);
    return { ctx, e, b };
  };
  const fresh = build();
  const want = corr(fresh.ctx, fresh.e)?.unity;
  assert.ok(want, 'fixture should pair');
  const scopeFirst = build();
  corr(scopeFirst.ctx, scopeFirst.b); // a lookup that reaches e only through its scope root
  assert.equal(corr(scopeFirst.ctx, scopeFirst.e)?.unity, want);
  const twice = build();
  corr(twice.ctx, twice.e);
  assert.equal(corr(twice.ctx, twice.e)?.unity, want);
  assert.equal(corr(twice.ctx, twice.b)?.unity, corr(build().ctx, build().b)?.unity);
});

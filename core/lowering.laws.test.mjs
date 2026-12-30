import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatch } from '../shell/cli.mjs';

const SEEDS = Number(process.env.F2U_LOWERING_SEEDS ?? 40);
const HOLDER = 'GlobalObjectId_V1-2-00000000000000000000000000000000-0-0';
const rng = seed => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const guidOf = i => (i + 1).toString(16).padStart(32, '0');
const YH = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
const goY = (id, name, father, kids) => [`--- !u!1 &${id}`, 'GameObject:', `  m_Name: ${name}`, '  m_Component:', `  - component: {fileID: ${id + 1}}`,
  `--- !u!224 &${id + 1}`, 'RectTransform:', `  m_GameObject: {fileID: ${id}}`, `  m_Father: {fileID: ${father}}`,
  ...(kids.length ? ['  m_Children:', ...kids.map(k => `  - {fileID: ${k + 1}}`)] : ['  m_Children: []'])].join('\n');
const fnode = (id, type, name, extra = {}) => ({ id, type, name, size: { x: 40, y: 20 }, transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }, children: [], ...extra });

function worldOf(seed) {
  const r = rng(seed);
  const comps = [];
  for (let i = 0, n = 1 + Math.floor(r() * 3); i < n; i++) {
    let next = 1;
    const nest = (ms, pre) => ms.map(m => ({ id: `${pre};${m.id}`, type: m.type, of: m.of, kids: nest(m.kids, `${pre};${m.id}`) }));
    const tree = depth => Array.from({ length: depth < 2 ? Math.floor(r() * 3) : 0 }, () => {
      const id = `${30 + i}:${next++}`;
      if (depth === 0 && i > 0 && r() < 0.35) { const of = Math.floor(r() * i); return { id, type: 'INSTANCE', of, kids: nest(comps[of].members, id) }; }
      const type = pick(r, ['FRAME', 'RECTANGLE']);
      return { id, type, kids: type === 'FRAME' ? tree(depth + 1) : [] };
    });
    comps.push({ i, members: tree(0) });
  }
  const yaml = [], goOf = [];
  for (const c of comps) {
    let id = 100;
    const lines = [], go = new Map(), inner = [];
    const place = (m, father) => {
      let at = father;
      if (r() < 0.3) { const w = (id += 10); lines.push({ id: w, name: 'Wrap', father: at, kids: [] }); lines.find(l => l.id === at)?.kids.push(w); at = w; inner.push(w); }
      const me = (id += 10);
      lines.push({ id: me, name: 'M', father: at, kids: [] }); lines.find(l => l.id === at)?.kids.push(me);
      go.set(m.id, me); inner.push(me);
      for (const k of m.kids) place(k, me);
    };
    lines.push({ id: 100, name: 'Root', father: 0, kids: [] });
    for (const m of c.members) place(m, 100);
    yaml.push([...YH, ...lines.map(l => goY(l.id, l.name, l.father ? l.father + 1 : 0, l.kids))].join('\n') + '\n');
    goOf.push({ go, inner });
  }
  const gid = (i, o) => `GlobalObjectId_V1-1-${guidOf(i)}-${o}-0`;
  const rows = [];
  for (const c of comps) {
    if (r() < 0.85) rows.push([c.i, '', gid(c.i, 100)]);
    const all = []; const walk = ms => { for (const m of ms) { all.push(m); walk(m.kids); } }; walk(c.members);
    for (const m of all) {
      const u = r();
      if (u < 0.35) {
        rows.push([c.i, m.id, gid(c.i, goOf[c.i].go.get(m.id))]);
        if (r() < 0.6) rows.push([c.i, m.id, gid(c.i, goOf[c.i].go.get(m.id) + 1), 'size.x', 'm_SizeDelta.x']);
        if (r() < 0.3) rows.push([c.i, m.id, gid(c.i, 101), '', 'm_Ref']);
      }
      else if (u < 0.4) rows.push([c.i, m.id, gid(c.i, 101), '', 'm_Ref']);
      else if (u < 0.5 && comps.length > 1) rows.push([c.i, m.id, gid((c.i + 1) % comps.length, 100)]);
      else if (u < 0.55 && comps.length > 1 && goOf[(c.i + 1) % comps.length].inner.length) rows.push([c.i, m.id, gid((c.i + 1) % comps.length, pick(r, goOf[(c.i + 1) % comps.length].inner))]);
    }
  }
  const instances = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({ k: k + 1, comp: pick(r, comps) }));
  const records = [];
  for (const { k, comp } of instances) {
    const u = r();
    if (u < 0.25) records.push([`CONS;1:${k}`, '', gid(comp.i, 100), '']);
    else if (u < 0.35 && comps.length > 1) records.push([`CONS;1:${k}`, '', gid((comp.i + 1) % comps.length, 100), '']);
    else if (u < 0.45) records.push([`CONS;1:${k}`, '', gid(comp.i, 9990), '']);
  }
  return { seed, comps, yaml, rows, instances, records, r };
}

function layout(w, { library, published, placement }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-lower-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work);
  w.yaml.forEach((y, i) => {
    fs.writeFileSync(path.join(proj, 'Assets', `P${i}.prefab`), y);
    fs.writeFileSync(path.join(proj, 'Assets', `P${i}.prefab.meta`), `fileFormatVersion: 2\nguid: ${guidOf(i)}\n`);
  });
  const token = i => (published[i] ? `k${i}` : `~consumer/20:${i}`);
  const members = (ms, prefix = '') => ms.map(m => fnode(prefix ? `${prefix}${m.id}` : m.id.includes(';') ? `I${m.id}` : m.id, m.type, 'm',
    { ...(m.of !== undefined ? { componentId: `20:${m.of}` } : {}), children: members(m.kids, prefix) }));
  const master = c => fnode(`20:${c.i}`, 'COMPONENT', `C${c.i}`, { ...(published[c.i] ? { componentKey: `k${c.i}` } : {}), children: members(c.members) });
  const placed = c => placement[c.i] === 'set' ? fnode(`19:${c.i}`, 'COMPONENT_SET', `S${c.i}`, { key: `s${c.i}`, children: [master(c),
      fnode(`21:${c.i}`, 'COMPONENT', `V${c.i}`, { ...(published[c.i] ? { componentKey: `v${c.i}` } : {}), children: [fnode(`22:${c.i}`, 'RECTANGLE', 'v')] })] })
    : placement[c.i] === 'frame' ? fnode(`18:${c.i}`, 'FRAME', `F${c.i}`, { children: [master(c)] }) : master(c);
  const screen = fnode('1:0', 'FRAME', 'Screen', { children: w.instances.map(({ k, comp }) =>
    fnode(`1:${k}`, 'INSTANCE', `I${k}`, { componentId: `20:${comp.i}`, children: members(comp.members, `I1:${k};`) })) });
  const meta = Object.fromEntries(w.comps.flatMap(c => [[`20:${c.i}`, { ...(published[c.i] ? { key: `k${c.i}` } : {}), name: `C${c.i}`, remote: library,
    ...(placement[c.i] === 'set' ? { componentSetId: `19:${c.i}` } : {}) }],
    ...(placement[c.i] === 'set' ? [[`21:${c.i}`, { ...(published[c.i] ? { key: `v${c.i}` } : {}), name: `V${c.i}`, remote: library, componentSetId: `19:${c.i}` }]] : [])]));
  const sets = Object.fromEntries(w.comps.filter(c => placement[c.i] === 'set').map(c => [`19:${c.i}`, { key: `s${c.i}`, name: `S${c.i}` }]));
  const consumer = path.join(dir, 'consumer.json'), lib = path.join(dir, 'library.json');
  const pages = library
    ? [{ id: '0:1', type: 'CANVAS', name: 'Page', children: [screen] },
      { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: w.comps.map(master) }]
    : [{ id: '0:1', type: 'CANVAS', name: 'Page', children: [screen] }, { id: '0:2', type: 'CANVAS', name: 'Components', children: w.comps.map(placed) }];
  fs.writeFileSync(consumer, JSON.stringify({ _origin: { fileKey: 'CONS' }, document: { id: '0:0', type: 'DOCUMENT', name: 'C', children: pages }, components: meta, componentSets: sets }));
  if (library) fs.writeFileSync(lib, JSON.stringify({ _origin: { fileKey: 'LIB' }, document: { id: '0:0', type: 'DOCUMENT', name: 'L', children: [
    { id: '0:1', type: 'CANVAS', name: 'Lib', children: w.comps.map(placed) }] } }));
  const pairs = [w.rows.map(([i, m, g, field = '', prop = '']) => [m ? `${token(i)}/${m}` : token(i), field, g, prop])];
  const req = (command, docs, extra = {}) => {
    const a = dispatch({ command, project: proj, work, docs, pairs, records: w.records, made: [], doc: 0, node: '1:0', refresh: true, ...extra });
    assert.equal(a.ok, true, `seed ${w.seed}: ${a.error}`);
    return a;
  };
  return { dir, consumer, lib, token, req, done: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) };
}

const PLACES = ['top', 'set', 'frame'];
const under = w => new Map([['CONS;1:0', null], ...w.instances.flatMap(({ k, comp }) => {
  const out = [[`CONS;1:${k}`, 'CONS;1:0']];
  const walk = (ms, up) => { for (const m of ms) { const id = `CONS;1:${k};${m.id}`; out.push([id, up]); walk(m.kids, id); } };
  walk(comp.members, `CONS;1:${k}`);
  return out;
})]);
const addOf = a => ({ added: a.added.map(x => [x.key, x.parent, x.template ?? null, (x.members ?? []).map(m => m.key)]), implied: [...a.implied].sort(),
  faults: (a.faults ?? []).filter(f => f.source?.startsWith('CONS;')).map(f => `${f.kind}:${f.source}`).sort() });

test('Aλ1: relabelling component tokens (published ↔ unpublished) commutes with sync and add', () => {
  const seen = { unpublished: 0, members: 0 };
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    const placement = w.comps.map(() => pick(w.r, PLACES));
    const mixed = w.comps.map(() => w.r() < 0.5);
    const answers = [w.comps.map(() => true), mixed, w.comps.map(() => false)].map(published => {
      const L = layout(w, { library: false, published, placement });
      try {
        const norm = x => { let t = JSON.stringify(x); w.comps.forEach(c => { t = t.split(L.token(c.i)).join(`<${c.i}>`); }); return JSON.parse(t); };
        const sync = L.req('sync', [L.consumer]);
        const add = L.req('add', [L.consumer], { into: HOLDER });
        return norm({ pairs: [...sync.pairs].sort(), faults: sync.faults.map(f => `${f.kind}:${f.source ?? ''}`).sort(), add: addOf(add) });
      } finally { L.done(); }
    });
    seen.unpublished += mixed.filter(x => !x).length;
    seen.members += w.rows.filter(r => r[1] && r[4] === undefined).length;
    assert.deepEqual(answers[1], answers[0], `seed ${s}: a mix of unpublished tokens changed the answer`);
    assert.deepEqual(answers[2], answers[0], `seed ${s}: unpublished tokens changed the answer`);
  }
  assert.ok(seen.unpublished > 0 && seen.members > 0, `vacuous: ${JSON.stringify(seen)}`);
});

test('Aμ1: where a master sits, and whether its library is loaded, does not change what add makes', () => {
  const seen = { templates: 0, set: 0, frame: 0, implied: 0 };
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    const published = w.comps.map(() => true);
    const layouts = [w.comps.map(() => 'top'), w.comps.map(() => pick(w.r, PLACES)), w.comps.map(() => 'set'), w.comps.map(() => 'frame')];
    const answers = [];
    for (const placement of layouts) {
      const L = layout(w, { library: true, published, placement });
      try {
        for (const docs of [[L.consumer], [L.consumer, L.lib]]) answers.push(addOf(L.req('add', docs, { into: HOLDER })));
      } finally { L.done(); }
      seen.set += placement.filter(p => p === 'set').length; seen.frame += placement.filter(p => p === 'frame').length;
    }
    for (const a of answers.slice(1)) assert.deepEqual(a, answers[0], `seed ${s}: placement or library loading changed the generation`);
    seen.templates += answers[0].added.filter(x => x[2]).length; seen.implied += answers[0].implied.length;
  }
  assert.ok(seen.templates > 0 && seen.set > 0 && seen.frame > 0 && seen.implied > 0, `vacuous: ${JSON.stringify(seen)}`);
});

const BLOCKING = new Set(['unplaceable', 'unplaced', 'ambiguous', 'conflict']);
const editorKinds = () => {
  const src = fs.readFileSync(new URL('../unity/Editor/Adapters/Model.cs', import.meta.url), 'utf8');
  return new Set([...src.matchAll(/\["([a-z-]+)"\] = "/g)].map(m => m[1]));
};

test('Aμ2: every node add is asked for is made, implied, absorbed, or blocked by a reported fault', () => {
  const seen = { implied: 0, absorbed: 0, underived: 0, unplaceable: 0, uninstantiable: 0, wrappers: 0, nested: 0, kept: 0 };
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    seen.nested += w.comps.flatMap(c => c.members).filter(m => m.type === 'INSTANCE').length;
    for (const library of [false, true]) {
      const L = layout(w, { library, published: w.comps.map(() => true), placement: w.comps.map(() => pick(w.r, PLACES)) });
      try {
        const add = L.req('add', [L.consumer], { into: HOLDER });
        const made = new Set([...add.added.map(x => x.key), ...add.added.flatMap(x => (x.members ?? []).map(m => m.key))]);
        const implied = new Set(add.implied);
        const absorbed = new Set(add.absorbed ?? []);
        const kept = new Set((add.paired ?? []).map(([k]) => k));
        seen.kept += kept.size;
        for (const k of made) assert.ok(!implied.has(k), `seed ${s}: ${k} is both made and implied`);
        const blocked = new Set(add.faults.filter(f => BLOCKING.has(f.kind)).map(f => f.source));
        const tree = under(w);
        for (const k of tree.keys()) {
          let ok = made.has(k) || implied.has(k) || absorbed.has(k) || kept.has(k);
          for (let x = k; !ok && x; x = tree.get(x)) ok = blocked.has(x);
          assert.ok(ok, `seed ${s} library=${library}: ${k} was neither made, implied, absorbed, kept, nor blocked by a fault`);
        }
        seen.implied += implied.size;
        seen.absorbed += absorbed.size;
        for (const f of add.faults) if (f.kind in seen) seen[f.kind]++;
      } finally { L.done(); }
    }
    seen.wrappers += w.yaml.join('').split('m_Name: Wrap').length - 1;
  }
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `vacuous: no ${k} in ${SEEDS} seeds: ${JSON.stringify(seen)}`);
});

const emittedKinds = () => {
  const files = ['core', 'shell'].flatMap(dir => fs.readdirSync(new URL(`../${dir}/`, import.meta.url))
    .filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs')).map(f => `${dir}/${f}`));
  const OP_KINDS = new Set(['create-go', 'instantiate-prefab', 'swap-prefab', 'remove-go', 'reorder', 'set-prop', 'set-mod', 'revert-mod', 'add-components']);
  const editor = fs.readFileSync(new URL('../unity/Editor/Host/RoundtripActions.cs', import.meta.url), 'utf8');
  for (const kind of OP_KINDS) assert.ok(editor.includes(`"${kind}"`), `operation ${kind} has no Unity implementation`);
  const kinds = new Set();
  for (const f of files)
    for (const m of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').matchAll(/\{ kind: '([a-z-]+)', (?!key\b)/g))
      if (!OP_KINDS.has(m[1])) kinds.add(m[1]);
  return kinds;
};

test('Aμ3: preview reports exactly what add does, and every fault kind has a meaning in the editor', () => {
  const meanings = editorKinds();
  const emitted = emittedKinds();
  assert.ok(emitted.size > 10, `vacuous: only ${emitted.size} fault kinds found in the sources`);
  for (const k of emitted) assert.ok(meanings.has(k), `fault kind ${k} is emitted but has no meaning in the editor`);
  let faults = 0;
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    for (const library of [false, true]) {
      const L = layout(w, { library, published: w.comps.map(() => true), placement: w.comps.map(() => pick(w.r, PLACES)) });
      try {
        const docs = library ? [L.consumer, L.lib] : [L.consumer];
        const add = L.req('add', docs, { into: HOLDER }), preview = L.req('preview', docs), sync = L.req('sync', docs);
        assert.deepEqual(addOf(preview), addOf(add), `seed ${s}: preview and add disagree`);
        for (const f of [...add.faults, ...sync.faults]) { faults++; assert.ok(meanings.has(f.kind), `seed ${s}: fault kind ${f.kind} has no meaning in the editor`); }
      } finally { L.done(); }
    }
  }
  assert.ok(faults > 0, 'vacuous: no faults');
});

test('Aμ4: an added object is a template instance exactly when its planned copy is a prefab root', () => {
  const seen = { memberTemplates: 0, uninstantiable: 0, plain: 0 };
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    for (const library of [false, true]) {
      const L = layout(w, { library, published: w.comps.map(() => true), placement: w.comps.map(() => pick(w.r, PLACES)) });
      try {
        const add = L.req('add', library ? [L.consumer, L.lib] : [L.consumer], { into: HOLDER });
        const unin = new Set(add.faults.filter(f => f.kind === 'uninstantiable').map(f => f.source));
        for (const x of add.added) {
          const m = /^GlobalObjectId_V1-1-([0-9a-f]{32})-(\d+)-0$/.exec(x.planned ?? '');
          if (m && m[2] === '100') {
            assert.equal(x.template, m[1], `seed ${s}: ${x.key} copies the root of ${m[1]} but is not an instance of it`);
            if (x.key.split(';').length > 2) seen.memberTemplates++;
          } else {
            assert.equal(x.template, undefined, `seed ${s}: ${x.key} is a template instance of something it does not copy`);
            assert.equal(unin.has(x.key), !!x.planned, `seed ${s}: ${x.key} copies ${x.planned}: uninstantiable must be reported exactly then`);
            if (x.planned) seen.uninstantiable++; else seen.plain++;
          }
        }
      } finally { L.done(); }
    }
  }
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `vacuous: no ${k} in ${SEEDS} seeds: ${JSON.stringify(seen)}`);
});

test('Aμ5: every write sync plans is a leaf, a wait, or a fault', () => {
  const seen = { puts: 0, leaf: 0, awaits: 0 };
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    for (const library of [false, true]) {
      const L = layout(w, { library, published: w.comps.map(() => true), placement: w.comps.map(() => pick(w.r, PLACES)) });
      try {
        const a = L.req('sync', library ? [L.consumer, L.lib] : [L.consumer]);
        const g = a.ledger;
        assert.ok(g, `seed ${s}: sync reports no ledger`);
        assert.equal(g.leaf, a.leaves.length, `seed ${s}: ledger counts ${g.leaf} leaves, sync returns ${a.leaves.length}`);
        assert.equal(g.leaf + g.awaits + g.fault, g.puts + g.clears, `seed ${s}: ${JSON.stringify(g)} does not balance`);
        seen.puts += g.puts; seen.leaf += g.leaf; seen.awaits += g.awaits;
      } finally { L.done(); }
    }
  }
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `vacuous: no ${k} in ${SEEDS} seeds: ${JSON.stringify(seen)}`);
});

test('Aμ6: a node under a kept one is generated under the kept one\'s object', () => {
  let tried = 0;
  for (let s = 1; s <= SEEDS; s++) {
    const w = worldOf(s);
    const L = layout(w, { library: false, published: w.comps.map(() => true), placement: w.comps.map(() => pick(w.r, PLACES)) });
    try {
      const whole = L.req('add', [L.consumer], { into: HOLDER });
      for (const [kept, object] of whole.paired ?? []) {
        if (!/^GlobalObjectId_V1-1-/.test(object)) continue;
        for (const [child, up] of under(w)) {
          if (up !== kept || (whole.paired ?? []).some(([k]) => k === child)) continue;
          const id = 'I' + child.slice('CONS;'.length);
          const a = L.req('add', [L.consumer], { node: id, into: object });
          assert.equal(a.added[0]?.key, child, `seed ${s}: ${child} was not generated`);
          assert.equal(a.added[0].parent, object, `seed ${s}: ${child} is not under ${object}`);
          assert.ok(!a.faults.some(f => f.kind === 'unplaceable' && f.parent === kept), `seed ${s}: ${child} unplaceable under its kept parent`);
          tried++;
        }
      }
    } finally { L.done(); }
  }
  assert.ok(tried > 5, `vacuous: ${tried} nodes under kept ones`);
});

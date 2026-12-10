import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reconcile, canon } from './reconcile.mjs';
import { dispatch } from '../shell/cli.mjs';
import { fold } from '../backend/unity/ids.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUNDLE_PATH = process.env.F2U_ADAPTER
  ? path.resolve(process.env.F2U_ADAPTER)
  : path.resolve(ROOT, 'node_modules', 'figma-adapter', 'translator', 'translator.bundle.mjs');
const TMPG = 'f4688fdb7df04437aeb418b961361dc5';
const CUSTOM_SCRIPT = '1234567890abcdef1234567890abcdef';
const YH = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
const Hx = n => n.toString(16).padStart(32, '0');
const gidX = (t, guid, obj, prefab = '0') => `GlobalObjectId_V1-${t}-${guid}-${obj}-${prefab}`;
const ident = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const guidKiwi = (sessionID, localID) => ({ sessionID, localID });

const loadAdapterBundle = async () => {
  const mod = await import(pathToFileURL(BUNDLE_PATH).href);
  return { path: BUNDLE_PATH, fig2design: mod.fig2design, fig2designPath: BUNDLE_PATH, resolveDesign: mod.resolveDesign };
};

const rngOf = seed => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (r, n) => Math.floor(r() * n);
const pick = (r, xs) => xs[int(r, xs.length)];
const chance = (r, p) => r() < p;

/**
 * Independent Phase 3 Differential Reference Oracle for Figma Layer Overrides + Unity Prefab Overrides.
 * Models effective pass-through hierarchy, slot vs active-proto derivation, twin disambiguation,
 * Unity PrefabInstance ownership + [S, T, B] written ledger, claim locks, and Totality conservation.
 */
function oracleReconcile(sourceIR, targetIR, rules, ownership) {
  const sNodes = new Map(sourceIR.nodes.map(n => [n.id, n]));
  const tNodes = new Map(targetIR.nodes.map(n => [n.id, n]));
  const sChildren = new Map([...sNodes.keys()].map(id => [id, []]));
  for (const n of sourceIR.nodes) if (n.parent != null && sChildren.has(n.parent)) sChildren.get(n.parent).push(n.id);
  for (const [p, kids] of sChildren) kids.sort((a, b) => (sNodes.get(a).order ?? 0) - (sNodes.get(b).order ?? 0));
  const tChildren = new Map([...tNodes.keys()].map(id => [id, []]));
  for (const n of targetIR.nodes) if (n.parent != null && tChildren.has(n.parent)) tChildren.get(n.parent).push(n.id);
  for (const [p, kids] of tChildren) kids.sort((a, b) => (tNodes.get(a).order ?? 0) - (tNodes.get(b).order ?? 0));

  const tPartOwner = new Map();
  for (const n of targetIR.nodes) for (const p of Object.values(n.parts ?? {})) tPartOwner.set(p, n.id);
  const tExists = id => tNodes.has(id) || tPartOwner.has(id);

  // Parse rule rows
  const noneRules = new Map(), passRules = new Map(), pairRules = new Map(), placeRules = new Map(), writeRules = new Map();
  const addRule = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  rules.forEach((table, tIdx) => table.forEach(([k, a, tg, b]) => {
    if (a === '' && b === '' && tg === 'none') addRule(noneRules, k, { table: tIdx });
    else if (a === '' && b === '' && tg === 'pass') addRule(passRules, k, { table: tIdx });
    else if (a === '' && b === '' && tg.startsWith('=')) addRule(pairRules, k, { table: tIdx, target: tg.slice(1) });
    else if (a === '' && b === '' && tg.startsWith('^')) addRule(placeRules, k, { table: tIdx, target: tg.slice(1) });
    else if (a !== '' && b !== '') addRule(writeRules, k, { table: tIdx, attr: a, target: tg, tattr: b });
  }));

  const matchOf = (s, map) => (s.names ?? []).flatMap((nm, i) => (map.get(nm.key) ?? []).map(row => ({ reach: nm.reach, rank: [i, row.table], row })));

  // 1. Exclusions & Pass-through wrappers
  const excluded = new Set();
  const markExcl = id => { excluded.add(id); for (const k of sChildren.get(id) ?? []) markExcl(k); };
  for (const n of sourceIR.nodes) if (!excluded.has(n.id) && matchOf(n, noneRules).some(m => m.reach === 'spec')) markExcl(n.id);

  const passed = new Set();
  for (const n of sourceIR.nodes) if (!excluded.has(n.id) && matchOf(n, passRules).some(m => m.reach === 'spec')) passed.add(n.id);

  const effParent = id => {
    let p = sNodes.get(id)?.parent ?? null;
    while (p != null && passed.has(p)) p = sNodes.get(p)?.parent ?? null;
    return p;
  };
  const effKids = id => {
    const out = [];
    const visit = p => {
      for (const k of sChildren.get(p) ?? []) {
        if (passed.has(k)) visit(k);
        else out.push(k);
      }
    };
    visit(id);
    return out;
  };

  // 2. Direct pairing (rules > records)
  const records = new Map();
  for (const [s, t] of ownership.records ?? []) {
    if (!sNodes.has(s)) continue;
    if (!records.has(s)) records.set(s, []);
    records.get(s).push(t);
  }
  const paired = new Map(); // s -> { t, via }
  const held = new Set();
  for (const n of sourceIR.nodes) {
    if (excluded.has(n.id) || passed.has(n.id)) continue;
    const ms = matchOf(n, pairRules).filter(m => m.reach === 'spec' && tNodes.has(m.row.target));
    if (ms.length) {
      ms.sort((a, b) => (a.rank[0] - b.rank[0]) || (a.rank[1] - b.rank[1]));
      const best = ms[0].rank;
      const tgs = [...new Set(ms.filter(m => m.rank[0] === best[0] && m.rank[1] === best[1]).map(m => m.row.target))];
      if (tgs.length === 1) paired.set(n.id, { t: tgs[0], via: 'rule' });
      else held.add(n.id);
      continue;
    }
    const recs = [...new Set((records.get(n.id) ?? []).filter(t => tNodes.has(t)))];
    if (recs.length === 1) paired.set(n.id, { t: recs[0], via: 'record' });
    else if (recs.length > 1) held.add(n.id);
  }

  const placeOf = new Map();
  for (const n of sourceIR.nodes) {
    if (excluded.has(n.id) || passed.has(n.id) || paired.has(n.id) || held.has(n.id)) continue;
    const ms = matchOf(n, placeRules).filter(m => m.reach === 'spec' && tNodes.has(m.row.target));
    if (!ms.length) continue;
    ms.sort((a, b) => (a.rank[0] - b.rank[0]) || (a.rank[1] - b.rank[1]));
    const best = ms[0].rank;
    const tgs = [...new Set(ms.filter(m => m.rank[0] === best[0] && m.rank[1] === best[1]).map(m => m.row.target))];
    if (tgs.length === 1) placeOf.set(n.id, tgs[0]);
    else held.add(n.id);
  }

  // 3. Derivation edges: slotMaster (from*) and protoMaster (proto* -> from*)
  const slotMasterOf = id => {
    const seen = new Set();
    for (let x = sNodes.get(id)?.from ?? null; x != null && !seen.has(x); x = sNodes.get(x)?.from ?? null) {
      seen.add(x);
      if (paired.has(x)) return paired.get(x).t;
    }
    return null;
  };
  const protoMasterOf = id => {
    const s = sNodes.get(id);
    if (!s?.proto) return slotMasterOf(id);
    const seen = new Set();
    for (let x = s.proto; x != null && !seen.has(x); ) {
      seen.add(x);
      if (paired.has(x)) return paired.get(x).t;
      x = sNodes.get(x)?.proto ?? sNodes.get(x)?.from ?? null;
    }
    return null;
  };

  const tSteps = t => {
    const m = new Map();
    let d = 0;
    for (let x = t; x != null && !m.has(x); x = tNodes.get(x)?.from ?? null) m.set(x, d++);
    return m;
  };
  const nearestT = (cands, master, min) => {
    let best = Infinity, out = [];
    for (const c of cands) {
      const d = tSteps(c).get(master);
      if (d === undefined || d < min || d > best) continue;
      if (d < best) { best = d; out = []; }
      out.push(c);
    }
    return out.sort();
  };
  const takenT = new Set([...paired.values()].map(v => v.t));
  const unboundBelow = rootT => {
    const out = [];
    const st = [...(tChildren.get(rootT) ?? [])];
    while (st.length) {
      const x = st.pop();
      if (takenT.has(x)) continue;
      out.push(x);
      st.push(...(tChildren.get(x) ?? []));
    }
    return out;
  };
  const twinsOf = (id, filterFn) => {
    const ep = effParent(id);
    const sibs = placeOf.has(id) || ep === null ? [id] : effKids(ep);
    const sm = slotMasterOf(id);
    return sibs.filter(k => filterFn(k) && slotMasterOf(k) === sm);
  };

  // Topological order matching Kahn (parents + from + proto before dependents)
  const depsOf = id => {
    const n = sNodes.get(id);
    return [...new Set([
      ...(n.parent ? [n.parent, ...(sChildren.get(n.parent) ?? []).flatMap(k => [sNodes.get(k).from, sNodes.get(k).proto]).filter(f => f && f !== id)] : []),
      ...(n.from ? [n.from] : []),
      ...(n.proto ? [n.proto] : []),
    ])];
  };
  const topo = [];
  {
    const rem = new Map(sourceIR.nodes.map(n => [n.id, depsOf(n.id).length]));
    const users = new Map(sourceIR.nodes.map(n => [n.id, []]));
    for (const n of sourceIR.nodes) for (const d of depsOf(n.id)) users.get(d)?.push(n.id);
    const ready = sourceIR.nodes.map(n => n.id).filter(id => rem.get(id) === 0);
    while (ready.length) {
      const id = ready.pop();
      topo.push(id);
      for (const u of users.get(id) ?? []) {
        rem.set(u, rem.get(u) - 1);
        if (rem.get(u) === 0) ready.push(u);
      }
    }
  }

  // Derived pairing with fixed-point clash resolution
  const eligible = new Set(sourceIR.nodes.map(n => n.id).filter(id => !excluded.has(id) && !passed.has(id) && !paired.has(id) && !held.has(id)));
  const shared = new Set();
  for (;;) {
    for (const [id, v] of [...paired]) if (v.via === 'derived') paired.delete(id);
    const derHeld = new Set();
    for (const id of topo) {
      if (!eligible.has(id) || shared.has(id)) continue;
      const sm = slotMasterOf(id);
      const ep = effParent(id);
      const scope = (ep != null ? paired.get(ep)?.t : null) ?? placeOf.get(id) ?? null;
      if (sm && scope) {
        const cands = nearestT(unboundBelow(scope), sm, 1);
        if (cands.length === 1 && twinsOf(id, k => eligible.has(k)).length === 1) {
          paired.set(id, { t: cands[0], via: 'derived' });
        } else if (cands.length) {
          derHeld.add(id);
        }
      }
    }
    const byT = new Map();
    for (const [id, v] of paired) if (v.via === 'derived') byT.set(v.t, [...(byT.get(v.t) ?? []), id]);
    const clashes = [...byT.values()].filter(xs => xs.length > 1);
    if (!clashes.length) {
      for (const id of derHeld) held.add(id);
      for (const id of shared) held.add(id);
      break;
    }
    for (const xs of clashes) for (const id of xs) shared.add(id);
  }

  // Unity ownership: record roots +PrefabInstance member descendants
  const recRoots = new Set();
  for (const [s, ts] of records) for (const t of ts) if (paired.get(s)?.t === t) recRoots.add(t);
  const isMember = t => {
    const n = tNodes.get(t);
    const pf = n?.parent != null ? tNodes.get(n.parent)?.from : null;
    if (!n?.from || !pf) return false;
    for (let x = tNodes.get(n.from)?.parent ?? null; x != null; x = tNodes.get(x)?.parent ?? null) if (x === pf) return true;
    return false;
  };
  const ownsNode = t => !!tNodes.get(t) && (recRoots.has(t) || (tNodes.get(t).parent != null && isMember(t) && ownsNode(tNodes.get(t).parent)));
  const owns = t => ownsNode(t) || (tPartOwner.has(t) && ownsNode(tPartOwner.get(t)));

  // Replaces & implied creates
  const pairCounts = new Map();
  for (const v of paired.values()) pairCounts.set(v.t, (pairCounts.get(v.t) ?? 0) + 1);
  const replaced = new Map();
  const replaces = [];
  const nonOwnedSwaps = [];
  for (const id of topo) {
    const p = paired.get(id)?.t;
    if (!p) continue;
    const pm = protoMasterOf(id);
    const s = sNodes.get(id);
    if (pm && !tSteps(p).has(pm)) {
      const isSwap = s.proto != null || (tNodes.get(p)?.from != null && tNodes.get(pm)?.parent === null);
      if (isSwap && owns(p) && pairCounts.get(p) === 1) {
        replaces.push({ seed: id, target: { node: p }, from: tNodes.get(p).from ?? null, to: pm });
        replaced.set(id, { image: pm, target: p });
        const st = [...(sChildren.get(id) ?? [])];
        while (st.length) {
          const k = st.pop();
          if (paired.get(k)?.via === 'derived') paired.delete(k);
          st.push(...(sChildren.get(k) ?? []));
        }
      } else if (isSwap && !owns(p)) {
        nonOwnedSwaps.push(id);
      }
    }
  }

  const creates = [];
  const createdImg = new Map();
  const preorder = [];
  const walkPre = id => { preorder.push(id); for (const k of sChildren.get(id) ?? []) walkPre(k); };
  for (const n of sourceIR.nodes) if (n.parent == null) walkPre(n.id);
  const strictDesc = t => {
    const out = [];
    const st = [...(tChildren.get(t) ?? [])];
    while (st.length) { const x = st.pop(); out.push(x); st.push(...(tChildren.get(x) ?? [])); }
    return out;
  };
  for (const id of preorder) {
    if (excluded.has(id) || passed.has(id) || paired.has(id) || held.has(id)) continue;
    const ep = effParent(id);
    const pl = placeOf.get(id);
    if (ep === null && !pl) continue;
    if (pl && ep != null && paired.has(ep) && paired.get(ep).t !== pl) continue;
    if (ep != null && !pl && !paired.has(ep) && !createdImg.has(ep)) continue;
    const s = sNodes.get(id);
    const sm = slotMasterOf(id);
    const pm = protoMasterOf(id);
    const img = pl ? undefined : (createdImg.get(ep) ?? replaced.get(ep)?.image);
    const inCopy = sm && img ? nearestT(strictDesc(img), sm, 0) : [];
    if (inCopy.length === 1 && twinsOf(id, k => !excluded.has(k) && !passed.has(k) && !paired.has(k) && !held.has(k)).length === 1) {
      let eff = inCopy[0];
      if (s.proto != null && pm && !tSteps(inCopy[0]).has(pm)) {
        replaces.push({ seed: id, target: { seed: id }, from: inCopy[0], to: pm });
        eff = pm;
      }
      createdImg.set(id, eff);
      creates.push({ seed: id, implied: true, from: inCopy[0] });
    } else {
      createdImg.set(id, pm || null);
      creates.push({ seed: id, implied: false, from: pm || null });
    }
  }

  // 4. Write resolution & [S, T, B] written ledger semantics
  const claims = new Set((ownership.claims ?? []).map(c => canon([c[0], c[1]])));
  const written = new Set((ownership.written ?? []).map(w => canon([w[0], w[1], w[2]])));
  const isDerivedTarget = (sid, tg) => {
    const pm = protoMasterOf(sid);
    if (!pm) return false;
    if (tg.node !== undefined) {
      const owner = tPartOwner.get(tg.node) ?? tg.node;
      if (replaced.get(sid)?.target === owner) return true;
      return tSteps(owner).has(pm);
    }
    const img = createdImg.get(tg.seed);
    return !!img && tSteps(img).has(pm);
  };
  const impliedSeeds = new Set(creates.filter(c => c.implied).map(c => c.seed));
  const isPrefabMemberTarget = (sid, tg) => {
    if (!isDerivedTarget(sid, tg)) return false;
    if (tg.node !== undefined) {
      const owner = tPartOwner.get(tg.node) ?? tg.node;
      return isMember(owner);
    }
    return tg.seed !== undefined && impliedSeeds.has(tg.seed);
  };

  const slots = new Map();
  const suppressedKinds = [];
  for (const id of preorder) {
    if (excluded.has(id)) continue;
    const s = sNodes.get(id);
    const self = paired.has(id) ? { node: paired.get(id).t } : createdImg.has(id) ? { seed: id } : null;
    for (const { row, rank, reach } of matchOf(s, writeRules)) {
      const fact = s.facts?.[row.attr];
      if (!fact) continue;
      if (!self && !row.target.startsWith('=')) { suppressedKinds.push({ kind: 'unpaired', source: id, attr: row.attr, tattr: row.tattr }); continue; }
      let tg;
      if (row.target === '.') tg = self;
      else if (row.target.startsWith('./')) {
        const part = row.target.slice(2);
        if (self.seed) tg = { seed: self.seed, part };
        else if (tNodes.get(self.node)?.parts?.[part]) tg = { node: tNodes.get(self.node).parts[part] };
        else continue;
      } else {
        const tn = row.target.slice(1);
        if (!tExists(tn)) continue;
        tg = { node: tn };
      }
      if (tg.node && claims.has(canon([tg.node, row.tattr]))) { suppressedKinds.push({ kind: 'claimed', source: id, attr: row.attr, tattr: row.tattr }); continue; }
      if (tg.node && reach === 'gen' && !owns(tg.node)) { suppressedKinds.push({ kind: 'unowned', source: id, attr: row.attr, tattr: row.tattr }); continue; }
      let intent, fromInh = false;
      if (fact.unset) intent = 'unset';
      else if (reach === 'gen' && fact.inherited === true && isPrefabMemberTarget(id, tg)) {
        if (!(tg.node && written.has(canon([id, tg.node, row.tattr])))) {
          suppressedKinds.push({ kind: 'inherited', source: id, attr: row.attr, tattr: row.tattr });
          continue;
        }
        intent = 'unset';
        fromInh = true;
      } else {
        intent = { set: fact.set };
      }
      const key = canon([tg, row.tattr]);
      if (!slots.has(key)) slots.set(key, { target: tg, attr: row.tattr, cands: [] });
      slots.get(key).cands.push({ rank, intent, by: [id, row.attr], fromInh });
    }
  }
  const puts = [], clears = [];
  for (const { target, attr, cands } of slots.values()) {
    const active = cands.filter(c => !c.fromInh);
    const pool = active.length ? active : cands;
    pool.sort((a, b) => (a.rank[0] - b.rank[0]) || (a.rank[1] - b.rank[1]));
    const best = pool[0].rank;
    const top = pool.filter(c => c.rank[0] === best[0] && c.rank[1] === best[1]);
    for (const c of cands) {
      if (top.includes(c)) continue;
      suppressedKinds.push({ kind: c.fromInh && active.length ? 'inherited' : 'shadowed', source: c.by[0], attr: c.by[1], tattr: attr });
    }
    const intents = new Set(top.map(c => canon(c.intent)));
    if (intents.size > 1) continue;
    const by = [...top.map(c => c.by)].sort((a, b) => (canon(a) < canon(b) ? -1 : canon(a) > canon(b) ? 1 : 0));
    if (top[0].intent === 'unset') clears.push({ target, attr, by });
    else puts.push({ target, attr, v: top[0].intent.set, by });
  }
  return { paired, creates, replaces, puts, clears, suppressedKinds, nonOwnedSwaps, excluded, passed };
}

function richOracleWorld(r) {
  const S = [], T = [];
  const rules = [[], [], []];
  const records = [], claims = [], written = [];
  const t = (id, parent, order, from = null, parts = {}) => { T.push({ id, parent, order, from, parts }); return id; };
  const s = (id, parent, order, from = null, proto = null, facts = {}) => {
    S.push({ id, parent, order, from, proto, names: [{ key: `k:${id}`, reach: 'spec' }, { key: 'ty:BTN', reach: 'gen' }], facts });
    return id;
  };
  const pair = (sid, tid) => rules[0].push([`k:${sid}`, '', `=${tid}`, '']);

  // Masters: BtnA, BtnB, Dialog (containing 2 BtnA twins: ok & cancel)
  t('tA', null, 0); t('tA/lbl', 'tA', 0, null, { txt: 'tA/lbl#txt' });
  t('tB', null, 1); t('tB/lbl', 'tB', 0, null, { txt: 'tB/lbl#txt' });
  t('tD', null, 2);
  t('tD/ok', 'tD', 0, 'tA'); t('tD/ok/lbl', 'tD/ok', 0, 'tA/lbl', { txt: 'tD/ok/lbl#txt' });
  t('tD/can', 'tD', 1, 'tA'); t('tD/can/lbl', 'tD/can', 0, 'tA/lbl', { txt: 'tD/can/lbl#txt' });
  t('tScene', null, 3);

  s('sA', null, 0); s('sA/lbl', 'sA', 0); pair('sA', 'tA'); pair('sA/lbl', 'tA/lbl');
  s('sB', null, 1); s('sB/lbl', 'sB', 0); pair('sB', 'tB'); pair('sB/lbl', 'tB/lbl');
  s('sD', null, 2);
  s('sD/ok', 'sD', 0, 'sA'); s('sD/ok/lbl', 'sD/ok', 0, 'sA/lbl');
  s('sD/can', 'sD', 1, 'sA'); s('sD/can/lbl', 'sD/can', 0, 'sA/lbl');
  pair('sD', 'tD'); pair('sD/ok', 'tD/ok'); pair('sD/can', 'tD/can');
  s('sScene', null, 3); pair('sScene', 'tScene');

  const nInst = 1 + int(r, 3);
  for (let i = 0; i < nInst; i++) {
    const owned = chance(r, 0.7);
    const swapOk = chance(r, 0.5);
    const usePass = chance(r, 0.5);
    const unpackCan = chance(r, 0.4);
    const ti = `ti${i}`;
    t(ti, 'tScene', i, unpackCan ? null : 'tD');
    t(`${ti}/ok`, ti, 0, unpackCan ? null : 'tD/ok');
    t(`${ti}/ok/lbl`, `${ti}/ok`, 0, unpackCan ? null : 'tD/ok/lbl', { txt: `${ti}/ok/lbl#txt` });
    t(`${ti}/can`, ti, 1, unpackCan ? null : 'tD/can');
    t(`${ti}/can/lbl`, `${ti}/can`, 0, unpackCan ? null : 'tD/can/lbl', { txt: `${ti}/can/lbl#txt` });

    const si = `si${i}`;
    s(si, 'sScene', i, 'sD');
    if (owned) records.push([si, ti]); else pair(si, ti);
    const okParent = usePass ? `${si}/wrap` : si;
    if (usePass) {
      s(`${si}/wrap`, si, 0);
      rules[0].push([`k:${si}/wrap`, '', 'pass', '']);
    }
    const ok = `${si}/ok`;
    const okProto = swapOk ? 'sB' : null;
    s(ok, okParent, 0, 'sD/ok', okProto);
    if (swapOk && !unpackCan) {
      // Swapped child slot under si/ok
      s(`${ok}/lbl`, ok, 0, 'sB/lbl', null, {
        text: chance(r, 0.6) ? { set: `SWAP_${i}` } : { set: 'defB', inherited: true },
      });
    } else {
      const inh = chance(r, 0.6);
      s(`${ok}/lbl`, ok, 0, 'sD/ok/lbl', null, {
        text: inh ? { set: 'defA', inherited: true } : { set: `OV_${i}` },
        stretch: chance(r, 0.5) ? { set: 120 } : { set: 80, inherited: true },
      });
    }
    s(`${si}/can`, si, 1, 'sD/can');
    const canInh = chance(r, 0.6);
    s(`${si}/can/lbl`, `${si}/can`, 0, 'sD/can/lbl', null, {
      text: canInh ? { set: 'defA', inherited: true } : { set: `CAN_${i}` },
    });

    if (chance(r, 0.4)) written.push([`${si}/can/lbl`, `${ti}/can/lbl#txt`, 'm_text']);
    if (chance(r, 0.4)) claims.push([`${ti}/ok/lbl`, 'm_SizeDelta']);
    if (chance(r, 0.3)) rules[1].push([`k:${ok}/lbl`, 'text', './txt', 'm_text']);
    rules[2].push(['ty:BTN', 'text', './txt', 'm_text']);
    rules[2].push(['ty:BTN', 'stretch', '.', 'm_SizeDelta']);
  }
  return { S: { nodes: S }, T: { nodes: T, complete: true }, rules, own: { records, claims, written } };
}

test('Phase 3 Differential Oracle: reconcile matches independent Figma/Unity override semantics across 200 fuzzed worlds + Totality conservation', () => {
  const sortCanon = xs => [...xs].sort((a, b) => (canon(a) < canon(b) ? -1 : canon(a) > canon(b) ? 1 : 0));
  let swaps = 0, passes = 0, clears = 0, claimedCount = 0, inhSuppressed = 0, nonOwnedSwaps = 0;
  for (let i = 0; i < 200; i++) {
    const r = rngOf(9137 + i * 7919);
    const w = richOracleWorld(r);
    const actual = reconcile(w.S, w.T, w.rules, w.own);
    const ref = oracleReconcile(w.S, w.T, w.rules, w.own);

    assert.equal(canon(actual.plan.pairs), canon(sortCanon([...ref.paired].map(([s, v]) => [s, v.t, v.via]))), `trial ${i}: pairs mismatch`);
    assert.equal(canon(actual.plan.replaces), canon(sortCanon(ref.replaces)), `trial ${i}: replaces mismatch`);
    assert.equal(canon(actual.plan.puts), canon(sortCanon(ref.puts)), `trial ${i}: puts mismatch`);
    assert.equal(canon(actual.plan.clears), canon(sortCanon(ref.clears)), `trial ${i}: clears mismatch`);
    assert.equal(canon(sortCanon(actual.plan.creates.map(c => ({ seed: c.seed, implied: c.implied, from: c.from })))),
      canon(sortCanon(ref.creates)), `trial ${i}: creates mismatch`);

    const actSupp = sortCanon(actual.suppressed.filter(x => x.attr !== undefined).map(x => ({ kind: x.kind, source: x.source, attr: x.attr, tattr: x.tattr })));
    const refSupp = sortCanon(ref.suppressedKinds.filter(x => x.attr !== undefined));
    assert.equal(canon(actSupp), canon(refSupp), `trial ${i}: suppressed write candidates mismatch`);
    const actNonOwned = sortCanon(actual.suppressed.filter(x => x.kind === 'non-owned-swap').map(x => x.source));
    const refNonOwned = sortCanon(ref.nonOwnedSwaps ?? []);
    assert.equal(canon(actNonOwned), canon(refNonOwned), `trial ${i}: non-owned-swap suppressed mismatch`);

    // Totality conservation law: zero silent drops for every write candidate
    const wonBy = new Set([...actual.plan.puts, ...actual.plan.clears].flatMap(x => x.by.map(([s, a]) => canon([s, a, x.attr]))));
    const suppBy = new Set(actual.suppressed.filter(x => x.attr !== undefined).map(x => canon([x.source, x.attr, x.tattr])));
    const faultBy = new Set(actual.faults.filter(f => f.source && f.attr).map(f => canon([f.source, f.attr])));
    const needSet = new Set(actual.needs);
    for (const s of w.S.nodes) {
      if (ref.excluded.has(s.id)) continue;
      for (const nm of s.names) {
        for (const [k, a, tg, b] of w.rules.flat()) {
          if (k !== nm.key || a === '' || b === '' || !s.facts[a]) continue;
          const accounted = wonBy.has(canon([s.id, a, b]))
            || suppBy.has(canon([s.id, a, b]))
            || faultBy.has(canon([s.id, a]))
            || (tg.startsWith('=') && needSet.has(tg.slice(1)));
          assert.ok(accounted, `trial ${i}: candidate (${s.id}, ${a} -> ${tg}.${b}) dropped`);
        }
      }
    }

    if (actual.plan.replaces.length) swaps++;
    if (ref.passed.size) passes++;
    if (actual.plan.clears.length) clears++;
    if (actual.suppressed.some(x => x.kind === 'claimed')) claimedCount++;
    if (actual.suppressed.some(x => x.kind === 'inherited')) inhSuppressed++;
    if (actual.suppressed.some(x => x.kind === 'non-owned-swap')) nonOwnedSwaps++;
  }
  assert.ok(swaps > 50 && passes > 50 && clears > 20 && claimedCount > 30 && inhSuppressed > 50 && nonOwnedSwaps > 20,
    `vacuous fuzz coverage: swaps=${swaps}, passes=${passes}, clears=${clears}, claimed=${claimedCount}, inh=${inhSuppressed}, nonOwned=${nonOwnedSwaps}`);
});

test('Phase 3 E2E Oracle: nested twins (Dialog with >=2 BtnMaster) + explicit "pass" wrapper pass-through', async () => {
  const adapter = await loadAdapterBundle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-twins-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), docPath = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  try {
    const BTN = Hx(0xa1), DLG = Hx(0xa2), HOST = Hx(0xa3);
    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab'), [...YH,
      '--- !u!1 &100', 'GameObject:', '  m_Name: Btn', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 103}',
      '--- !u!1 &102', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 103}', '  - component: {fileID: 104}',
      '--- !u!224 &103', 'RectTransform:', '  m_GameObject: {fileID: 102}', '  m_Father: {fileID: 101}', '  m_Children: []',
      '--- !u!114 &104', 'MonoBehaviour:', '  m_GameObject: {fileID: 102}', `  m_Script: {fileID: 11500000, guid: ${TMPG}, type: 3}`, '  m_text: def',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab.meta'), `fileFormatVersion: 2\nguid: ${BTN}\n`);

    fs.writeFileSync(path.join(proj, 'Assets', 'Dialog.prefab'), [...YH,
      '--- !u!1 &200', 'GameObject:', '  m_Name: Dialog', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 211}', '  - {fileID: 221}',
      '--- !u!1001 &2100', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      '--- !u!224 &211 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN}, type: 3}`, '  m_PrefabInstance: {fileID: 2100}',
      '--- !u!1001 &2200', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      '--- !u!224 &221 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN}, type: 3}`, '  m_PrefabInstance: {fileID: 2200}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Dialog.prefab.meta'), `fileFormatVersion: 2\nguid: ${DLG}\n`);

    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab'), [...YH,
      '--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}',
      '--- !u!1001 &5550', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${DLG}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &556 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 201, guid: ${DLG}, type: 3}`, '  m_PrefabInstance: {fileID: 5550}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${HOST}\n`);

    const designDoc = {
      _origin: { fileKey: 'TWINS' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [
          {
            id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
            children: [
              { id: '10:1', type: 'SYMBOL', name: 'BtnMaster', componentKey: 'btn_k', size: { x: 80, y: 30 }, transform: ident,
                children: [{ id: '10:2', type: 'TEXT', name: 'Label', size: { x: 60, y: 20 }, transform: ident, textData: { characters: 'Default' }, fontSize: 14 }] },
              { id: '20:1', type: 'SYMBOL', name: 'DialogMaster', componentKey: 'dlg_k', size: { x: 300, y: 200 }, transform: ident,
                children: [
                  { id: '20:2', type: 'INSTANCE', name: 'OK', componentId: '10:1', size: { x: 80, y: 30 }, transform: ident },
                  { id: '20:3', type: 'INSTANCE', name: 'Cancel', componentId: '10:1', size: { x: 80, y: 30 }, transform: ident },
                ] },
            ],
          },
          {
            id: '0:1', type: 'CANVAS', name: 'Page 1',
            children: [
              {
                id: '1:0', type: 'FRAME', name: 'Host', size: { x: 400, y: 300 }, transform: ident,
                children: [
                  {
                    id: '1:99', type: 'FRAME', name: 'PassWrapper', size: { x: 300, y: 200 }, transform: ident,
                    children: [
                      {
                        id: '1:1', type: 'INSTANCE', name: 'DlgInst', componentId: '20:1', size: { x: 300, y: 200 }, transform: ident,
                        symbolData: {
                          symbolID: guidKiwi(20, 1),
                          symbolOverrides: [
                            { guidPath: { guids: [guidKiwi(20, 2), guidKiwi(10, 2)] }, textData: { characters: 'Confirm' } },
                            { guidPath: { guids: [guidKiwi(20, 3), guidKiwi(10, 2)] }, textData: { characters: 'Dismiss' } },
                          ],
                        },
                        overrides: [
                          { id: 'I1:1;I20:2;10:2', overriddenFields: ['characters'] },
                          { id: 'I1:1;I20:3;10:2', overriddenFields: ['characters'] },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      components: {
        '10:1': { key: 'btn_k', name: 'BtnMaster', remote: true },
        '20:1': { key: 'dlg_k', name: 'DialogMaster', remote: true },
      },
    };
    const resolved = adapter.resolveDesign(structuredClone(designDoc));
    fs.writeFileSync(docPath, JSON.stringify(resolved));

    const hostGid = gidX(1, HOST, 500);
    const dlgInstGid = gidX(1, HOST, fold(['5550', '200']));
    const okGid = gidX(1, HOST, fold(['5550', fold(['2100', '100'])]));
    const okLblGid = gidX(1, HOST, fold(['5550', fold(['2100', '102'])]));
    const canGid = gidX(1, HOST, fold(['5550', fold(['2200', '100'])]));
    const canLblGid = gidX(1, HOST, fold(['5550', fold(['2200', '102'])]));
    const pairs = [
      [
        ['TWINS;1:0', '', hostGid, ''],
        ['TWINS;1:1', '', dlgInstGid, ''],
        ['TWINS;1:99', '', 'pass', ''],
        ['btn_k', '', gidX(1, BTN, 100), ''],
        ['btn_k/10:2', '', gidX(1, BTN, 102), ''],
        ['dlg_k', '', gidX(1, DLG, 200), ''],
        ['dlg_k/20:2', '', gidX(1, DLG, fold(['2100', '100'])), ''],
        ['dlg_k/20:3', '', gidX(1, DLG, fold(['2200', '100'])), ''],
      ],
      [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']],
    ];
    const syncRes = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records: [['TWINS;1:1', '', dlgInstGid, '']], made: [hostGid, dlgInstGid], refresh: true }, { adapter });
    assert.equal(syncRes.ok, true, syncRes.error);
    assert.ok(!syncRes.pairs.some(([s]) => s === 'TWINS;1:99'), 'pass wrapper must not pair');
    assert.deepEqual(syncRes.pairs.find(([s]) => s === 'TWINS;1:1;20:2'), ['TWINS;1:1;20:2', okGid, 'derived']);
    assert.deepEqual(syncRes.pairs.find(([s]) => s === 'TWINS;1:1;20:3'), ['TWINS;1:1;20:3', canGid, 'derived']);
    assert.deepEqual(syncRes.pairs.find(([s]) => s === 'TWINS;1:1;20:2;10:2'), ['TWINS;1:1;20:2;10:2', okLblGid, 'derived']);
    assert.deepEqual(syncRes.pairs.find(([s]) => s === 'TWINS;1:1;20:3;10:2'), ['TWINS;1:1;20:3;10:2', canLblGid, 'derived']);

    const okWrite = syncRes.ops.find(op => op.kind === 'set-mod' && op.source === 'TWINS;1:1;20:2;10:2' && op.property === 'm_text');
    const canWrite = syncRes.ops.find(op => op.kind === 'set-mod' && op.source === 'TWINS;1:1;20:3;10:2' && op.property === 'm_text');
    assert.equal(okWrite?.value?.characters, 'Confirm');
    assert.equal(canWrite?.value?.characters, 'Dismiss');
    assert.ok(okWrite.target !== canWrite.target, 'twins must write to distinct Unity label instances');

    // Verify pass-through also works for creating an unpaired child inside a pass wrapper under Host
    const treeRes = dispatch({ command: 'tree', project: proj, work, docs: [docPath], pairs, records: [['TWINS;1:1', '', dlgInstGid, '']], made: [hostGid, dlgInstGid], refresh: true }, { adapter });
    assert.equal(treeRes.ok, true, treeRes.error);
    const wrapTree = treeRes.nodes.find(n => n.id === '1:99');
    assert.equal(wrapTree.pass, 'TWINS;1:99');
    assert.equal(wrapTree.corrKind, 'unpaired');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 3 E2E Oracle: INSTANCE_SWAP / Variant switch emits swap-prefab, keepOverrides + superseded dropOverrides, and blocks unowned swap', async () => {
  const adapter = await loadAdapterBundle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-swap-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), docPath = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  try {
    const BTN_A = Hx(0xb1), BTN_B = Hx(0xb2), DLG = Hx(0xb3), HOST = Hx(0xb4);
    const makeBtnYaml = (name, defaultText) => [...YH,
      '--- !u!1 &100', 'GameObject:', `  m_Name: ${name}`, '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 103}',
      '--- !u!1 &102', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 103}', '  - component: {fileID: 104}',
      '--- !u!224 &103', 'RectTransform:', '  m_GameObject: {fileID: 102}', '  m_Father: {fileID: 101}', '  m_Children: []',
      '--- !u!114 &104', 'MonoBehaviour:', '  m_GameObject: {fileID: 102}', `  m_Script: {fileID: 11500000, guid: ${TMPG}, type: 3}`, `  m_text: ${defaultText}`,
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnA.prefab'), makeBtnYaml('BtnA', 'defA'));
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnA.prefab.meta'), `fileFormatVersion: 2\nguid: ${BTN_A}\n`);
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnB.prefab'), makeBtnYaml('BtnB', 'defB'));
    fs.writeFileSync(path.join(proj, 'Assets', 'BtnB.prefab.meta'), `fileFormatVersion: 2\nguid: ${BTN_B}\n`);

    fs.writeFileSync(path.join(proj, 'Assets', 'Dialog.prefab'), [...YH,
      '--- !u!1 &200', 'GameObject:', '  m_Name: Dialog', '  m_Component:', '  - component: {fileID: 201}',
      '--- !u!224 &201', 'RectTransform:', '  m_GameObject: {fileID: 200}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 211}',
      '--- !u!1001 &210', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN_A}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 201}', '    m_Modifications: []',
      '--- !u!224 &211 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN_A}, type: 3}`, '  m_PrefabInstance: {fileID: 210}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Dialog.prefab.meta'), `fileFormatVersion: 2\nguid: ${DLG}\n`);

    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab'), [...YH,
      '--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}',
      '--- !u!1001 &555', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${DLG}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &556 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 201, guid: ${DLG}, type: 3}`, '  m_PrefabInstance: {fileID: 555}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${HOST}\n`);

    const designDoc = {
      _origin: { fileKey: 'SWAP' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [
          {
            id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
            children: [
              { id: '10:1', type: 'SYMBOL', name: 'BtnA', componentKey: 'btn_a', size: { x: 80, y: 30 }, transform: ident,
                children: [{ id: '10:2', type: 'TEXT', name: 'Label', size: { x: 60, y: 20 }, transform: ident, textData: { characters: 'A' }, fontSize: 14 }] },
              { id: '11:1', type: 'SYMBOL', name: 'BtnB', componentKey: 'btn_b', size: { x: 90, y: 34 }, transform: ident,
                children: [{ id: '11:2', type: 'TEXT', name: 'LabelB', size: { x: 70, y: 20 }, transform: ident, textData: { characters: 'B' }, fontSize: 16 }] },
              { id: '20:1', type: 'SYMBOL', name: 'Dialog', componentKey: 'dlg_k', size: { x: 300, y: 200 }, transform: ident,
                children: [{ id: '20:2', type: 'INSTANCE', name: 'Action', componentId: '10:1', size: { x: 80, y: 30 }, transform: ident }] },
            ],
          },
          {
            id: '0:1', type: 'CANVAS', name: 'Page',
            children: [
              {
                id: '1:0', type: 'FRAME', name: 'Host', size: { x: 400, y: 300 }, transform: ident,
                children: [
                  {
                    id: '1:1', type: 'INSTANCE', name: 'DlgInst', componentId: '20:1', size: { x: 300, y: 200 }, transform: ident,
                    symbolData: {
                      symbolID: guidKiwi(20, 1),
                      symbolOverrides: [
                        { guidPath: { guids: [guidKiwi(20, 2)] }, overriddenSymbolID: guidKiwi(11, 1) },
                        // Surviving override mapped to BtnB's LabelB (11:2)
                        { guidPath: { guids: [guidKiwi(20, 2), guidKiwi(11, 2)] }, textData: { characters: 'DANGER' } },
                        // Superseded old override pointing to BtnA's Label (10:2)
                        { guidPath: { guids: [guidKiwi(20, 2), guidKiwi(10, 2)] }, textData: { characters: 'OldA' }, opacity: 0.5 },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      components: {
        '10:1': { key: 'btn_a', name: 'BtnA', remote: true },
        '11:1': { key: 'btn_b', name: 'BtnB', remote: true },
        '20:1': { key: 'dlg_k', name: 'Dialog', remote: true },
      },
    };
    const resolved = adapter.resolveDesign(designDoc);
    assert.equal(resolved._resolve.version, 2);
    assert.equal(resolved._resolve.provenance.swappedTo['I1:1;20:2'].wasComp, '10:1');
    assert.equal(resolved._resolve.provenance.swappedTo['I1:1;20:2'].toComp, '11:1');
    assert.equal(resolved._resolve.superseded.length, 1);
    fs.writeFileSync(docPath, JSON.stringify(resolved));

    const hostGid = gidX(1, HOST, 500);
    const dlgInstGid = gidX(1, HOST, fold(['555', '200']));
    const actGid = gidX(1, HOST, fold(['555', fold(['210', '100'])]));
    const btnARoot = gidX(1, BTN_A, 100);
    const btnBRoot = gidX(1, BTN_B, 100);
    const pairs = [
      [
        ['SWAP;1:0', '', hostGid, ''],
        ['SWAP;1:1', '', dlgInstGid, ''],
        ['btn_a', '', btnARoot, ''],
        ['btn_a/10:2', '', gidX(1, BTN_A, 102), ''],
        ['btn_b', '', btnBRoot, ''],
        ['btn_b/11:2', '', gidX(1, BTN_B, 102), ''],
        ['dlg_k', '', gidX(1, DLG, 200), ''],
        ['dlg_k/20:2', '', gidX(1, DLG, fold(['210', '100'])), ''],
      ],
      [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text']],
    ];

    // 1) Unowned brownfield swap is blocked safely
    const blocked = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records: [], made: [], refresh: true }, { adapter });
    assert.equal(blocked.ok, true, blocked.error);
    assert.deepEqual(blocked.replaces, []);
    assert.ok(!blocked.ops.some(op => op.kind === 'swap-prefab'));
    assert.ok(blocked.suppressed.some(s => s.kind === 'non-owned-swap' && s.source === 'SWAP;1:1;20:2' && s.target === actGid));
    assert.ok(blocked.faults.some(f => f.kind === 'mismatch' && f.source === 'SWAP;1:1;20:2'));

    // 2) Owned swap emits swap-prefab + keeps surviving overrides + surfaces superseded dropOverrides
    const owned = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records: [['SWAP;1:1', '', dlgInstGid, '']], made: [hostGid, dlgInstGid], refresh: true }, { adapter });
    assert.equal(owned.ok, true, owned.error);
    assert.equal(owned.replaces.length, 1);
    const rep = owned.replaces[0];
    assert.equal(rep.seed, 'SWAP;1:1;20:2');
    assert.equal(rep.target, actGid);
    assert.equal(rep.to, btnBRoot);
    assert.equal(rep.toAssetGuid, BTN_B);
    assert.ok(rep.keepOverrides.some(k => k.source === 'SWAP;1:1;20:2;11:2' && k.value?.characters === 'DANGER'), 'surviving override included in keepOverrides');
    assert.ok(rep.dropOverrides.some(d => d.fields?.textData?.characters === 'OldA'), 'superseded override surfaced in dropOverrides');
    assert.ok(owned.ops.some(op => op.kind === 'swap-prefab' && op.toAssetGuid === BTN_B && op.target === actGid));

    const treeOwned = dispatch({ command: 'tree', project: proj, work, docs: [docPath], pairs, records: [['SWAP;1:1', '', dlgInstGid, '']], made: [hostGid, dlgInstGid], refresh: true }, { adapter });
    const swapTreeNode = treeOwned.nodes.find(n => n.id === 'I1:1;20:2');
    assert.equal(swapTreeNode.swap?.owned, true);
    assert.equal(swapTreeNode.swap?.toAssetGuid, BTN_B);

    const fieldsOwned = dispatch({ command: 'fields', project: proj, work, docs: [docPath], pairs, records: [['SWAP;1:1', '', dlgInstGid, '']], made: [hostGid, dlgInstGid], doc: 0, node: 'I1:1;20:2', refresh: true }, { adapter });
    assert.equal(fieldsOwned.swap?.owned, true);
    assert.equal(fieldsOwned.swap?.toAssetGuid, BTN_B);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 3 E2E Oracle: Override -> Reset -> Unpack AND Override -> Reset -> Rebind preserve manual Unity edits via [S, T, B] writtenOverrides', async () => {
  const adapter = await loadAdapterBundle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-ledger-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), docPath = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  try {
    const BTN = Hx(0xc1), HOST = Hx(0xc2);
    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab'), [...YH,
      '--- !u!1 &100', 'GameObject:', '  m_Name: Btn', '  m_Component:', '  - component: {fileID: 101}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 103}',
      '--- !u!1 &102', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 103}', '  - component: {fileID: 104}',
      '--- !u!224 &103', 'RectTransform:', '  m_GameObject: {fileID: 102}', '  m_Father: {fileID: 101}', '  m_Children: []',
      '--- !u!114 &104', 'MonoBehaviour:', '  m_GameObject: {fileID: 102}', `  m_Script: {fileID: 11500000, guid: ${TMPG}, type: 3}`, '  m_text: MasterTxt', '  m_fontSize: 14',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Btn.prefab.meta'), `fileFormatVersion: 2\nguid: ${BTN}\n`);

    const hostPrefab = path.join(proj, 'Assets', 'Host.prefab');
    fs.writeFileSync(hostPrefab, [...YH,
      '--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 556}', '  - {fileID: 656}',
      '--- !u!1001 &555', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &556 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN}, type: 3}`, '  m_PrefabInstance: {fileID: 555}',
      '--- !u!1001 &655', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &656 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN}, type: 3}`, '  m_PrefabInstance: {fileID: 655}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Host.prefab.meta'), `fileFormatVersion: 2\nguid: ${HOST}\n`);

    const writeDoc = overriddenText => {
      const doc = {
        _origin: { fileKey: 'LEDGER' },
        document: {
          id: '0:0', type: 'DOCUMENT', name: 'Doc',
          children: [
            {
              id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
              children: [{
                id: '10:1', type: 'SYMBOL', name: 'Btn', componentKey: 'btn_k', size: { x: 80, y: 30 }, transform: ident,
                children: [{ id: '10:2', type: 'TEXT', name: 'Label', size: { x: 60, y: 20 }, transform: ident, textData: { characters: 'MasterTxt' }, fontSize: 14 }],
              }],
            },
            {
              id: '0:1', type: 'CANVAS', name: 'Page',
              children: [{
                id: '1:0', type: 'FRAME', name: 'Host', size: { x: 300, y: 200 }, transform: ident,
                children: [{
                  id: '1:1', type: 'INSTANCE', name: 'BtnInst', componentId: '10:1', size: { x: 80, y: 30 }, transform: ident,
                  ...(overriddenText != null ? {
                    symbolData: { symbolID: guidKiwi(10, 1), symbolOverrides: [{ guidPath: { guids: [guidKiwi(10, 2)] }, textData: { characters: overriddenText } }] },
                    overrides: [{ id: 'I1:1;10:2', overriddenFields: ['characters'] }],
                  } : {}),
                }],
              }],
            },
          ],
        },
        components: { '10:1': { key: 'btn_k', name: 'Btn', remote: true } },
      };
      fs.writeFileSync(docPath, JSON.stringify(adapter.resolveDesign(doc)));
    };

    const hostGid = gidX(1, HOST, 500);
    const inst1Gid = gidX(1, HOST, fold(['555', '100']));
    const lbl1TmpGid = gidX(1, HOST, fold(['555', '104']));
    const inst2Gid = gidX(1, HOST, fold(['655', '100']));
    const lbl2TmpGid = gidX(1, HOST, fold(['655', '104']));
    const pairs = [
      [['LEDGER;1:0', '', hostGid, ''], ['LEDGER;1:1', '', inst1Gid, ''], ['btn_k', '', gidX(1, BTN, 100), ''], ['btn_k/10:2', '', gidX(1, BTN, 102), '']],
      [['TEXT', 'textData.characters', `type:114:${TMPG}`, 'm_text'], ['TEXT', 'fontSize', `type:114:${TMPG}`, 'm_fontSize']],
    ];
    const records = [['LEDGER;1:1', '', inst1Gid, '']];

    // Step 1: Override text in Figma -> set-mod + writtenDelta.add (fontSize is inherited, so NOT written and manual Unity fontSize is preserved)
    writeDoc('CustomTxt');
    const s1 = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, writtenOverrides: [], made: [hostGid, inst1Gid], refresh: true }, { adapter });
    assert.equal(s1.ok, true, s1.error);
    const setTextOp = s1.ops.find(op => op.kind === 'set-mod' && op.property === 'm_text');
    assert.equal(setTextOp?.value?.characters, 'CustomTxt');
    assert.deepEqual(setTextOp?.recordWritten, ['LEDGER;1:1;10:2', lbl1TmpGid, 'm_text']);
    assert.ok(!s1.ops.some(op => op.property === 'm_fontSize'), 'un-overridden fontSize must not overwrite manual Unity edit');
    assert.ok(s1.suppressed.some(x => x.kind === 'inherited' && x.tattr === 'm_fontSize'));
    const ledger = [...s1.writtenDelta.add];

    // Step 2: Reset override in Figma -> 1-shot revert-mod consumes [S, T, B] from ledger; round 2 converges to suppressed(inherited)
    writeDoc(null);
    const s2 = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, writtenOverrides: ledger, made: [hostGid, inst1Gid], refresh: true }, { adapter });
    assert.equal(s2.ok, true, s2.error);
    const revOp = s2.ops.find(op => op.kind === 'revert-mod' && op.target === lbl1TmpGid && op.property === 'm_text');
    assert.ok(revOp, 'reset on derived PrefabInstance must emit 1-shot revert-mod');
    assert.deepEqual(s2.writtenDelta.remove, [['LEDGER;1:1;10:2', lbl1TmpGid, 'm_text']]);

    const s2Fix = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records, writtenOverrides: [], made: [hostGid, inst1Gid], refresh: true }, { adapter });
    assert.deepEqual(s2Fix.ops, [], 'after ledger consumed, round 2 is a fixpoint with 0 ops');

    // Step 3a: Override -> Reset -> Unpack (inst1 unpacked into plain GameObjects)
    // Because target is no longer derived, inherited master value now lands as set-prop (not revert-mod)
    fs.writeFileSync(hostPrefab, [...YH,
      '--- !u!1 &500', 'GameObject:', '  m_Name: Host', '  m_Component:', '  - component: {fileID: 501}',
      '--- !u!224 &501', 'RectTransform:', '  m_GameObject: {fileID: 500}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 701}', '  - {fileID: 656}',
      '--- !u!1 &700', 'GameObject:', '  m_Name: BtnUnpacked', '  m_Component:', '  - component: {fileID: 701}',
      '--- !u!224 &701', 'RectTransform:', '  m_GameObject: {fileID: 700}', '  m_Father: {fileID: 501}', '  m_Children:', '  - {fileID: 703}',
      '--- !u!1 &702', 'GameObject:', '  m_Name: Label', '  m_Component:', '  - component: {fileID: 703}', '  - component: {fileID: 704}',
      '--- !u!224 &703', 'RectTransform:', '  m_GameObject: {fileID: 702}', '  m_Father: {fileID: 701}', '  m_Children: []',
      '--- !u!114 &704', 'MonoBehaviour:', '  m_GameObject: {fileID: 702}', `  m_Script: {fileID: 11500000, guid: ${TMPG}, type: 3}`, '  m_text: Old', '  m_fontSize: 14',
      '--- !u!1001 &655', 'PrefabInstance:', `  m_SourcePrefab: {fileID: 100100000, guid: ${BTN}, type: 3}`,
      '  m_Modification:', '    m_TransformParent: {fileID: 501}', '    m_Modifications: []',
      '--- !u!224 &656 stripped', 'RectTransform:', `  m_CorrespondingSourceObject: {fileID: 101, guid: ${BTN}, type: 3}`, '  m_PrefabInstance: {fileID: 655}',
    ].join('\n') + '\n');
    const unpackedInst = gidX(1, HOST, 700), unpackedLbl = gidX(1, HOST, 702), unpackedTmp = gidX(1, HOST, 704);
    const pairsUnpack = [
      [['LEDGER;1:0', '', hostGid, ''], ['LEDGER;1:1', '', unpackedInst, ''], ['LEDGER;1:1;10:2', '', unpackedLbl, ''],
        ['btn_k', '', gidX(1, BTN, 100), ''], ['btn_k/10:2', '', gidX(1, BTN, 102), '']],
      pairs[1],
    ];
    const sUnpack = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs: pairsUnpack,
      records: [['LEDGER;1:1', '', unpackedInst, ''], ['LEDGER;1:1;10:2', '', unpackedLbl, '']],
      writtenOverrides: ledger, made: [hostGid, unpackedInst], refresh: true }, { adapter });
    assert.equal(sUnpack.ok, true, sUnpack.error);
    const putPlain = sUnpack.ops.find(op => op.kind === 'set-prop' && op.target === unpackedTmp && op.property === 'm_text');
    assert.equal(putPlain?.value?.characters, 'MasterTxt', 'after Unpack, reset master value writes cleanly via set-prop');
    assert.ok(!sUnpack.ops.some(op => op.kind === 'revert-mod'), 'unpacked plain GO must never emit revert-mod');

    // Step 3b: Override -> Reset -> Rebind to inst2Gid while old [S, lbl1TmpGid, m_text] remains in ledger
    // Must NOT emit revert-mod onto lbl2TmpGid because ledger is keyed by [S, T, B]!
    const pairsRebind = [
      [['LEDGER;1:0', '', hostGid, ''], ['LEDGER;1:1', '', inst2Gid, ''], ['btn_k', '', gidX(1, BTN, 100), ''], ['btn_k/10:2', '', gidX(1, BTN, 102), '']],
      pairs[1],
    ];
    const sRebind = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs: pairsRebind,
      records: [['LEDGER;1:1', '', inst2Gid, '']], writtenOverrides: ledger, made: [hostGid, inst2Gid], refresh: true }, { adapter });
    assert.equal(sRebind.ok, true, sRebind.error);
    assert.ok(!sRebind.ops.some(op => op.target === lbl2TmpGid && op.kind === 'revert-mod'), 'old target ledger must not revert rebound target');
    assert.ok(sRebind.suppressed.some(x => x.kind === 'inherited' && x.target === lbl2TmpGid && x.tattr === 'm_text'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 3 E2E Oracle: derivedSymbolData AutoLayout stretch + Unity LayoutGroup claims + multi-component ordinal & non-UI built-in components', async () => {
  const adapter = await loadAdapterBundle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-claims-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work'), docPath = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  try {
    const CARD = Hx(0xd1), HOST = Hx(0xd2);
    const SCENE = Hx(0xd3);
    fs.writeFileSync(path.join(proj, 'Assets', 'Card.prefab'), [...YH,
      '--- !u!1 &100', 'GameObject:', '  m_Name: Card', '  m_Component:', '  - component: {fileID: 101}', '  - component: {fileID: 102}', '  - component: {fileID: 103}', '  - component: {fileID: 104}', '  - component: {fileID: 105}',
      '--- !u!224 &101', 'RectTransform:', '  m_GameObject: {fileID: 100}', '  m_Father: {fileID: 0}', '  m_Children:', '  - {fileID: 111}',
      '--- !u!95 &102', 'Animator:', '  m_GameObject: {fileID: 100}',
      '--- !u!82 &103', 'AudioSource:', '  m_GameObject: {fileID: 100}', '  m_Volume: 1',
      '--- !u!82 &104', 'AudioSource:', '  m_GameObject: {fileID: 100}', '  m_Volume: 0.5',
      '--- !u!114 &105', 'MonoBehaviour:', '  m_GameObject: {fileID: 100}', `  m_Script: {fileID: 11500000, guid: ${CUSTOM_SCRIPT}, type: 3}`,
      '--- !u!1 &110', 'GameObject:', '  m_Name: StretchItem', '  m_Component:', '  - component: {fileID: 111}',
      '--- !u!224 &111', 'RectTransform:', '  m_GameObject: {fileID: 110}', '  m_Father: {fileID: 101}', '  m_Children: []',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'Assets', 'Card.prefab.meta'), `fileFormatVersion: 2\nguid: ${CARD}\n`);

    const designDoc = {
      _origin: { fileKey: 'CLAIMS' },
      document: {
        id: '0:0', type: 'DOCUMENT', name: 'Doc',
        children: [
          {
            id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true,
            children: [{
              id: '10:1', type: 'SYMBOL', name: 'Card', componentKey: 'card_k', size: { x: 100, y: 40 }, transform: ident,
              layoutMode: 'HORIZONTAL', itemSpacing: 8, paddingLeft: 4,
              children: [
                { id: '10:2', type: 'FRAME', name: 'StretchItem', size: { x: 80, y: 20 }, transform: ident, children: [] },
              ],
            }],
          },
          {
            id: '0:1', type: 'CANVAS', name: 'Page',
            children: [{
              id: '1:0', type: 'FRAME', name: 'Host', size: { x: 300, y: 200 }, transform: ident,
              children: [{
                id: '1:1', type: 'INSTANCE', name: 'CardInst', componentId: '10:1', size: { x: 240, y: 40 }, transform: ident,
                opacity: 0.9, itemSpacing: 12, paddingLeft: 10, layoutMode: 'VERTICAL',
                overrides: [{ id: '1:1', overriddenFields: ['opacity', 'itemSpacing', 'paddingLeft', 'layoutMode', 'name'] }],
                derivedSymbolData: [{ guidPath: { guids: [guidKiwi(10, 2)] }, size: { x: 220, y: 20 } }],
                symbolData: { symbolID: guidKiwi(10, 1), symbolOverrides: [] },
              }],
            }],
          },
        ],
      },
      components: { '10:1': { key: 'card_k', name: 'Card', remote: true } },
    };
    const resolved = adapter.resolveDesign(designDoc);
    assert.deepEqual(resolved._resolve.provenance.derivedOf['I1:1;10:2']?.fields, ['size']);
    fs.writeFileSync(docPath, JSON.stringify(resolved));

    const hostGid = gidX(2, SCENE, 500);
    const instGo = gidX(2, SCENE, 600, 555);
    const rtGid = gidX(2, SCENE, 601, 555);
    const childGo = gidX(2, SCENE, 610, 555);
    const childRtGid = gidX(2, SCENE, 611, 555);
    const animGid = gidX(2, SCENE, 602, 555);
    const aud0Gid = gidX(2, SCENE, 603, 555);
    const aud1Gid = gidX(2, SCENE, 604, 555);
    const scr0Gid = gidX(2, SCENE, 605, 555);
    const scr1Gid = gidX(2, SCENE, 606, 555);

    const objects = {
      [hostGid]: { parent: null, name: 'Host', comps: [{ cls: 1, object: '500' }, { cls: 224, object: '501' }] },
      [instGo]: {
        parent: hostGid, source: CARD, siblingIndex: 0,
        prefab: { kind: 'prefab-root', instRoot: instGo, assetGuid: CARD, srcChain: [gidX(1, CARD, 100)] },
        comps: [
          { cls: 1, object: '100', gid: instGo, ordinal: 0 },
          { cls: 224, object: '101', gid: rtGid, ordinal: 0 },
          { cls: 0, type: 'UnityEngine.Animator', object: '102', gid: animGid, ordinal: 0 },
          { cls: 0, type: 'UnityEngine.AudioSource', object: '103', gid: aud0Gid, ordinal: 0 },
          { cls: 0, type: 'UnityEngine.AudioSource', object: '104', gid: aud1Gid, ordinal: 1 },
          { cls: 114, object: '105', gid: scr0Gid, script: CUSTOM_SCRIPT, ordinal: 0 },
          { cls: 114, object: '106', gid: scr1Gid, script: CUSTOM_SCRIPT, ordinal: 1 },
        ],
      },
      [childGo]: {
        parent: instGo, source: CARD, siblingIndex: 0,
        prefab: { kind: 'prefab-member', instRoot: instGo, assetGuid: CARD, srcChain: [gidX(1, CARD, 110)] },
        comps: [
          { cls: 1, object: '110', gid: childGo, ordinal: 0 },
          { cls: 224, object: '111', gid: childRtGid, ordinal: 0 },
        ],
        claims: [{ target: childRtGid, prop: 'm_SizeDelta.x', reason: 'HorizontalLayoutGroup' }],
      },
    };
    const pairs = [[
      ['CLAIMS;1:0', '', hostGid, ''],
      ['CLAIMS;1:1', '', instGo, ''],
      ['card_k', '', gidX(1, CARD, 100), ''],
      ['card_k/10:2', '', gidX(1, CARD, 110), ''],
      ['FRAME', 'size.x', 'type:224', 'm_SizeDelta.x'],
      ['INSTANCE', 'opacity', 'type:builtin:UnityEngine.Animator', 'm_Speed'],
      ['INSTANCE', 'itemSpacing', 'type:builtin:UnityEngine.AudioSource#0', 'm_Volume'],
      ['INSTANCE', 'paddingLeft', 'type:builtin:UnityEngine.AudioSource#1', 'm_Volume'],
      ['INSTANCE', 'layoutMode', `type:114:${CUSTOM_SCRIPT}#0`, 'm_Mode'],
      ['INSTANCE', 'name', `type:114:${CUSTOM_SCRIPT}#1`, 'm_Label'],
    ]];

    const fieldsRes = dispatch({ command: 'fields', project: proj, work, docs: [docPath], pairs, records: [['CLAIMS;1:1', '', instGo, '']], made: [hostGid, instGo], objects, doc: 0, node: 'I1:1;10:2', refresh: true }, { adapter });
    assert.equal(fieldsRes.ok, true, fieldsRes.error);
    const sizeField = fieldsRes.fields.find(f => f.path === 'size.x');
    assert.equal(sizeField.overrideSource, 'derived-layout');
    assert.ok(sizeField.suppressed.some(s => s.kind === 'claimed' && s.reason === 'HorizontalLayoutGroup'), 'claimed reason surfaced on field');

    const syncRes = dispatch({ command: 'sync', project: proj, work, docs: [docPath], pairs, records: [['CLAIMS;1:1', '', instGo, '']], made: [hostGid, instGo], objects, refresh: true }, { adapter });
    assert.equal(syncRes.ok, true, syncRes.error);
    assert.ok(!syncRes.ops.some(op => op.target === childRtGid && op.property === 'm_SizeDelta.x'), 'claimed derived size.x must NOT write');
    assert.ok(syncRes.suppressed.some(s => s.kind === 'claimed' && s.target === childRtGid && s.tattr === 'm_SizeDelta.x' && s.reason === 'HorizontalLayoutGroup'));
    assert.equal(syncRes.ops.find(op => op.target === animGid && op.property === 'm_Speed')?.value, 0.9);
    assert.equal(syncRes.ops.find(op => op.target === aud0Gid && op.property === 'm_Volume')?.value, 12);
    assert.equal(syncRes.ops.find(op => op.target === aud1Gid && op.property === 'm_Volume')?.value, 10);
    assert.equal(syncRes.ops.find(op => op.target === scr0Gid && op.property === 'm_Mode')?.value, 'VERTICAL');
    assert.equal(syncRes.ops.find(op => op.target === scr1Gid && op.property === 'm_Label')?.value, 'CardInst');

    // Preview retains PrefabInstance derived overrides without subjective dropping (on unpaired preview target)
    const previewPairs = [pairs[0].filter(r => r[0] !== 'CLAIMS;1:0' && r[0] !== 'CLAIMS;1:1')];
    const prevRes = dispatch({ command: 'preview', project: proj, work, docs: [docPath], pairs: previewPairs, records: [], made: [], doc: 0, node: '1:0', refresh: true }, { adapter });
    assert.equal(prevRes.ok, true, prevRes.error);
    assert.ok(prevRes.leaves.some(l => l.source === 'CLAIMS;1:1;10:2' && l.property === 'm_SizeDelta.x'), 'preview must retain nested/prefab derived overrides');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Phase 3 E2E Oracle: persistent --serve NDJSON sidecar handles workspace/didChange, $/cancelRequest, fields/sync/render-ir, and clean EOF exit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-serve-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work');
  fs.mkdirSync(path.join(proj, 'Assets'), { recursive: true }); fs.mkdirSync(work, { recursive: true });
  const cliPath = path.resolve('shell/cli.mjs');
  const templateZip = path.resolve('unity/Templates/default.zip');
  const defaultPairs = JSON.parse(fs.readFileSync(path.resolve('unity/Templates/default.json'), 'utf8')).pairs;
  let child;
  try {
    child = spawn(process.execPath, [cliPath, '--serve', '--adapter', BUNDLE_PATH], {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    const responses = [];
    let buf = '';
    const waiters = [];
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      for (;;) {
        const nl = buf.indexOf('\n');
        if (nl < 0) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        responses.push(msg);
        while (waiters.length && waiters[0].check()) waiters.shift().resolve();
      }
    });
    const waitFor = pred => new Promise((resolve, reject) => {
      const check = () => responses.some(pred);
      if (check()) return resolve();
      const timer = setTimeout(() => reject(new Error('timeout waiting for NDJSON response')), 8000);
      waiters.push({ check, resolve: () => { clearTimeout(timer); resolve(); } });
    });
    const send = obj => { child.stdin.write(JSON.stringify(obj) + '\n'); };

    send({ id: 1, command: 'workspace/didChange', project: proj, work, docs: [templateZip], pairs: [defaultPairs], records: [], made: [], writtenOverrides: [], refresh: true });
    await waitFor(r => r.id === 1);
    const r1 = responses.find(r => r.id === 1);
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r1.epoch, 1);

    send({ id: 2, command: 'tree', doc: 0 });
    send({ id: 3, command: 'fields', doc: 0, node: '1:2' });
    send({ id: 4, command: '$/cancelRequest', cancelId: 3 });
    send({ id: 5, command: 'render-ir', docPath: templateZip });
    await waitFor(r => r.id === 2);
    await waitFor(r => r.id === 3);
    await waitFor(r => r.id === 5);

    const r2 = responses.find(r => r.id === 2);
    assert.equal(r2.ok, true);
    assert.ok(r2.nodes.length > 0);
    const r3 = responses.find(r => r.id === 3);
    assert.equal(r3.ok === false ? r3.superseded : true, true);
    const r5 = responses.find(r => r.id === 5);
    assert.equal(r5.ok, true, r5.error);
    assert.ok(Array.isArray(r5.ir?.entries) && r5.ir.entries.length > 0);

    send({ id: 6, command: 'workspace/didChange', writtenOverrides: [['s1', 't1', 'm_text']] });
    await waitFor(r => r.id === 6);
    assert.equal(responses.find(r => r.id === 6).epoch, 2);

    child.stdin.end();
    const exitCode = await new Promise(resolve => child.on('close', resolve));
    assert.equal(exitCode, 0);
    assert.equal(stderr, '');
  } finally {
    try { child?.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 3 Sidecar Cache: reuses memoized projectView/unityFile/rowCache across queries and invalidates on invalidatedPaths / refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-oracle-cache-'));
  const proj = path.join(dir, 'proj'), work = path.join(dir, 'work');
  const prefabRel = 'Assets/Btn.prefab';
  const prefabAbs = path.join(proj, prefabRel);
  const metaAbs = prefabAbs + '.meta';
  const guid = '1234567890abcdef1234567890abcdef';
  const writePrefab = withImage => {
    const comps = withImage ? ['  - component: {fileID: 200}', '  - component: {fileID: 300}'] : ['  - component: {fileID: 200}'];
    const lines = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100',
      'GameObject:',
      '  m_ObjectHideFlags: 0',
      '  m_Component:',
      ...comps,
      '  m_Name: Btn',
      '--- !u!224 &200',
      'RectTransform:',
      '  m_GameObject: {fileID: 100}',
      '  m_Father: {fileID: 0}',
      '  m_Children: []',
      '  m_LocalPosition: {x: 0, y: 0, z: 0}',
      '  m_AnchoredPosition: {x: 0, y: 0}',
      '  m_SizeDelta: {x: 100, y: 40}',
      '  m_Pivot: {x: 0.5, y: 0.5}',
    ];
    if (withImage) {
      lines.push(
        '--- !u!114 &300',
        'MonoBehaviour:',
        '  m_GameObject: {fileID: 100}',
        '  m_Enabled: 1',
        '  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}',
        '  m_Color: {r: 1, g: 1, b: 1, a: 1}',
      );
    }
    lines.push('');
    fs.writeFileSync(prefabAbs, lines.join('\n'));
  };
  fs.mkdirSync(path.dirname(prefabAbs), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  writePrefab(false);
  fs.writeFileSync(metaAbs, `fileFormatVersion: 2\nguid: ${guid}\nPrefabImporter:\n  externalObjects: {}\n`);

  const cliPath = path.resolve('shell/cli.mjs');
  const templateZip = path.resolve('unity/Templates/default.zip');
  const defaultPairs = JSON.parse(fs.readFileSync(path.resolve('unity/Templates/default.json'), 'utf8')).pairs;
  let child;
  try {
    child = spawn(process.execPath, [cliPath, '--serve', '--adapter', BUNDLE_PATH], {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    const responses = [];
    let buf = '';
    const waiters = [];
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      for (;;) {
        const nl = buf.indexOf('\n');
        if (nl < 0) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        responses.push(msg);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].check()) waiters.splice(i, 1)[0].resolve();
        }
      }
    });
    const waitFor = pred => new Promise((resolve, reject) => {
      const check = () => responses.some(pred);
      if (check()) return resolve();
      const timer = setTimeout(() => reject(new Error('timeout waiting for NDJSON response')), 8000);
      waiters.push({ check, resolve: () => { clearTimeout(timer); resolve(); } });
    });
    const send = obj => { child.stdin.write(JSON.stringify(obj) + '\n'); };
    const req = async obj => { send(obj); await waitFor(r => r.id === obj.id); return responses.find(r => r.id === obj.id); };

    const pairs = [defaultPairs];

    const r1 = await req({ id: 1, command: 'workspace/didChange', project: proj, work, docs: [templateZip], pairs, records: [], made: [], writtenOverrides: [], refresh: true });
    assert.equal(r1.ok, true, r1.error);

    const t0 = await req({ id: 2, command: 'tree', doc: 0 });
    assert.equal(t0.ok, true, t0.error);
    const node = (t0.nodes || []).find(n => n.key && n.id);
    assert.ok(node, 'expected a tree node with key and id');

    const records = [[node.key, '', `GlobalObjectId_V1-1-${guid}-100-0`, '']];
    const rBind = await req({ id: 3, command: 'workspace/didChange', project: proj, work, docs: [templateZip], pairs, records, made: [], writtenOverrides: [] });
    assert.equal(rBind.ok, true, rBind.error);

    const q1 = await req({ id: 4, command: 'fields', doc: 0, node: node.id });
    const q2 = await req({ id: 5, command: 'fields', doc: 0, node: node.id });
    assert.equal(q1.ok, true, q1.error);
    assert.equal(q2.ok, true, q2.error);
    assert.deepEqual(q2.fields, q1.fields);
    assert.equal((q1.faults || []).some(f => f.kind === 'missing-part'), true, `expected missing-part fault in q1: ${JSON.stringify(q1.faults)}`);

    writePrefab(true);
    const r2 = await req({
      id: 6,
      command: 'workspace/didChange',
      project: proj,
      work,
      docs: [templateZip],
      pairs,
      records,
      made: [],
      writtenOverrides: [],
      invalidatedPaths: [prefabRel],
    });
    assert.equal(r2.ok, true, r2.error);

    const q3 = await req({ id: 7, command: 'fields', doc: 0, node: node.id });
    assert.equal(q3.ok, true, q3.error);
    assert.equal((q3.faults || []).length, 0, `expected zero faults after adding component, got: ${JSON.stringify(q3.faults)}`);
    assert.equal(JSON.stringify(q3).includes(`GlobalObjectId_V1-1-${guid}-300-0`), true, `expected resolved component 300 in q3`);

    child.stdin.end();
    const exitCode = await new Promise(resolve => child.on('close', resolve));
    assert.equal(exitCode, 0);
    assert.equal(stderr, '');
  } finally {
    try { child?.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

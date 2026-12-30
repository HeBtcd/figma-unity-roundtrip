import { assign } from '../../backend/unity/cells.mjs';
import { fail } from './prefab-yaml.mjs';

const structure = new Set([
  'm_Father', 'm_Children', 'm_GameObject', 'm_Component', 'm_Script',
  'm_PrefabInstance', 'm_CorrespondingSourceObject', 'm_PrefabAsset',
]);

function pathOf(path) {
  const input = typeof path === 'string' ? path.split('.') : [];
  if (!input.length || structure.has(input[0])) fail('unsupported structural override ' + path);
  const parts = [];
  for (let i = 0; i < input.length; i++) {
    const key = input[i];
    if (key === 'Array' && i > 0) {
      const op = input[++i];
      if (op === 'size' && i === input.length - 1) parts.push('$size');
      else {
        const match = /^data\[(0|[1-9]\d*)\]$/.exec(op);
        if (!match) fail('unsupported array override ' + path);
        parts.push(Number(match[1]));
      }
    } else {
      if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key))
        fail('invalid override propertyPath ' + path);
      parts.push(key);
    }
  }
  return parts;
}

const isRef = v => v && typeof v === 'object' && typeof v.fileID === 'string';

function valueOf(mod, before, where) {
  const { objectReference: ref, value } = mod;
  if (!isRef(ref) || typeof value !== 'string') fail('invalid override value on ' + where);
  if (isRef(before)) {
    if (value !== '') fail('unexpected scalar in reference override ' + where);
    return { ...ref };
  }
  if (ref.fileID !== '0' || ref.guid !== undefined) fail('unexpected reference override ' + where);
  if (typeof before === 'string') return value;
  if (typeof before === 'boolean' && /^(0|1|true|false)$/i.test(value)) return /^(1|true)$/i.test(value);
  if (typeof before === 'number' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)
      && Number.isFinite(Number(value))) return Number(value);
  fail('unsupported override value ' + JSON.stringify(value) + ' on ' + where);
}

// A hex string does not specify its element type. Decode only fields whose
// script schema is supplied explicitly by the project. Preserve their raw
// format when returning the materialized component.
function unpack(doc, key, fieldTypes, packed) {
  const script = doc.members.m_Script?.guid;
  const raw = doc.members[key];
  if (typeof raw !== 'string' || !script || fieldTypes?.[script]?.[key] !== 'int[]') return;
  if (!/^(?:[\da-f]{8})*$/i.test(raw)) fail('invalid packed int[] on ' + doc.fileID + '.' + key);
  const bytes = Buffer.from(raw, 'hex');
  doc.members[key] = Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readInt32LE(4 * i));
  packed.push({ doc, key });
}

function pack({ doc, key }) {
  const array = doc.members[key];
  const bytes = Buffer.alloc(array.length * 4);
  for (const [i, value] of array.entries()) {
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
      fail('invalid int[] override on ' + doc.fileID + '.' + key);
    bytes.writeInt32LE(value, i * 4);
  }
  doc.members[key] = bytes.toString('hex');
}

// Unity can grow an empty collection and serialize only the assigned
// leaves. Keep those explicit facts, without inventing script defaults.
// An empty or numeric value on a schema-less field is ambiguous.
function newElement(mod, where) {
  if (mod.objectReference?.fileID !== '0') return { fileID: '0' };
  const event = /\.m_PersistentCalls\.m_Calls\.Array\.data\[\d+\]\.(.+)$/.exec(mod.propertyPath)?.[1];
  if (event === 'm_Mode' || event === 'm_CallState') return 0;
  if (event === 'm_Target') return { fileID: '0' };
  if (['m_MethodName', 'm_TargetAssemblyTypeName', 'm_Arguments.m_ObjectArgumentAssemblyTypeName'].includes(event)) return '';
  if (mod.value && !Number.isFinite(Number(mod.value)) && !/^(true|false|null|~)$/i.test(mod.value)) return '';
  fail('unknown array element type on ' + where);
}

export function applyOverrides(via, objects, fieldTypes, removed) {
  const packed = [], grown = [];
  const mods = via.mod.m_Modifications;
  for (const mod of mods) {
    const path = mod?.propertyPath;
    const steps = pathOf(path);
    const id = via.target(mod.target, path, mod);
    // A removed component or subtree has no surviving property values.
    if (!id || removed.has(id)) continue;
    const doc = objects.get(id);
    const where = mod.target.fileID + '.' + path;
    if (steps.length > 1) unpack(doc, steps[0], fieldTypes, packed);
    let before = doc.members;
    for (const [i, step] of steps.entries()) {
      if (step === '$size' || typeof step === 'number') {
        if (!Array.isArray(before)) fail('expected array for ' + where + ' (packed fields require fieldTypes)');
        if (step === '$size') before = before.length;
        else {
          if (step >= before.length) {
            via.unused(mod, 'out of bounds array override ' + where);
            before = undefined;
            break;
          }
          const growth = grown.find(g => g.doc === doc && step >= g.from && g.steps.length === i
            && g.steps.every((s, j) => s === steps[j]));
          if (growth && !growth.from) {
            if (steps.slice(i + 1).some(s => typeof s === 'number' || s === '$size'))
              fail('nested array schema required for ' + where);
            before = packed.some(p => p.doc === doc && p.key === steps[0]) ? 0 : newElement(mod, where);
            break;
          }
          before = growth ? before[0] : before[step];
        }
      } else if (before && typeof before === 'object' && !Array.isArray(before) && !isRef(before)) {
        if (!Object.hasOwn(before, step)) {
          // Newer Unity exports omit the legacy root order field. The
          // serialized parent m_Children list still determines traversal.
          if (path === 'm_RootOrder' && doc.classId === 224) before = 0;
          else {
            via.unused(mod, 'missing serialized field ' + where);
            before = undefined;
            break;
          }
        } else before = before[step];
      } else fail('invalid override path ' + where);
    }
    if (before === undefined) continue;
    const value = valueOf(mod, before, where);
    if (steps.at(-1) === '$size') {
      if (!Number.isInteger(value) || value < 0 || value > before + mods.length)
        fail('invalid or uninitialized array size on ' + where);
      if (value > before) grown.push({ doc, steps: steps.slice(0, -1), from: before, where });
    }
    doc.members = assign(doc.members, path, value);
  }
  for (const { doc, steps, where, from } of grown) {
    const array = steps.reduce((v, k) => v?.[k], doc.members);
    if (array?.includes(undefined) && steps.length===1 && ['m_fontMaterials','m_fontSharedMaterials'].includes(steps[0]) &&
        doc.members.m_Script?.guid==='f4688fdb7df04437aeb418b961361dc5' && from===0){
      for(let i=0;i<array.length;i++)if(array[i]===undefined)array[i]={fileID:'0'};
    }
    if (array?.includes(undefined)) fail('uninitialized array elements on ' + where);
  }
  for (const item of packed) pack(item);
}

import fs from 'node:fs';
import crypto from 'node:crypto';
import { parseUnityYaml, unityRefs } from '../backend/unity/yaml.mjs';
import { assign } from '../backend/unity/cells.mjs';
import { mintFileId } from '../backend/unity/ids.mjs';
import { parseGid, parseType } from '../backend/unity/unityfile.mjs';

const IMAGE_SCRIPT = 'fe87c0e1cc204ed48ad3b37840f39efc';
const TMP_SCRIPT = 'f4688fdb7df04437aeb418b961361dc5';

const isObject = v => v != null && typeof v === 'object' && !Array.isArray(v);
const isRef = v => isObject(v) && '$ref' in v;
const ref = (id, guid = undefined, type = undefined) => ({ $ref: id == null ? null : `${id}`, ...(guid === undefined ? {} : { guid, type: type ?? 3 }) });
const round4 = v => Math.round(v * 1e4) / 1e4;

const numberText = v => {
  if (!Number.isFinite(v)) throw new Error(`non-finite yaml number ${v}`);
  if (Object.is(v, -0)) return '0';
  return Number.isInteger(v) ? `${v}` : `${round4(v)}`;
};

const scalarText = v => {
  if (v == null) return 'null';
  if (typeof v === 'number') return numberText(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return JSON.stringify(v);
  throw new Error(`unsupported yaml scalar ${typeof v}`);
};

const refText = v => {
  const parts = [`fileID: ${v.$ref == null ? 0 : v.$ref}`];
  if (v.guid !== undefined) parts.push(`guid: ${v.guid}`, `type: ${v.type ?? 3}`);
  return `{${parts.join(', ')}}`;
};

const vectorKeys = new Set(['x', 'y', 'z', 'w', 'r', 'g', 'b', 'a']);
const inlineObject = v => {
  if (!isObject(v)) return false;
  if (isRef(v)) return true;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.length <= 4 && keys.every(k => vectorKeys.has(k) && typeof v[k] === 'number');
};

const flowText = v => {
  if (isRef(v)) return refText(v);
  if (Array.isArray(v)) return v.length === 0 ? '[]' : null;
  if (inlineObject(v)) return `{${Object.entries(v).map(([k, x]) => `${k}: ${flowText(x)}`).join(', ')}}`;
  if (isObject(v)) return Object.keys(v).length === 0 ? '{}' : null;
  return scalarText(v);
};

const emitField = (lines, key, value, ind) => {
  const pad = ' '.repeat(ind);
  const flow = flowText(value);
  if (flow != null) {
    lines.push(`${pad}${key}: ${flow}`);
    return;
  }
  lines.push(`${pad}${key}:`);
  if (Array.isArray(value)) {
    for (const item of value) {
      const itemFlow = flowText(item);
      if (itemFlow != null) {
        lines.push(`${pad}  - ${itemFlow}`);
        continue;
      }
      if (isObject(item) && Object.keys(item).length === 1) {
        const [childKey, childValue] = Object.entries(item)[0];
        const childFlow = flowText(childValue);
        if (childFlow != null) {
          lines.push(`${pad}  - ${childKey}: ${childFlow}`);
          continue;
        }
      }
      throw new Error(`unsupported yaml array item under ${key}`);
    }
    return;
  }
  if (!isObject(value)) throw new Error(`unsupported yaml value under ${key}`);
  for (const [childKey, childValue] of Object.entries(value)) emitField(lines, childKey, childValue, ind + 2);
};

export const serializeUnityYaml = docs => {
  const lines = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
  for (const doc of docs) {
    lines.push(`--- !u!${doc.classId} &${doc.fileID}${doc.stripped ? ' stripped' : ''}`, `${doc.typeName}:`);
    for (const [key, value] of Object.entries(doc.members)) emitField(lines, key, value, 2);
  }
  return `${lines.join('\n')}\n`;
};

const stable = v => {
  if (Array.isArray(v)) return v.map(stable);
  if (!isObject(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]));
};

const matrixRotation = value => {
  const m00 = value?.m00 ?? 1;
  const m01 = value?.m01 ?? 0;
  const m10 = value?.m10 ?? 0;
  const m11 = value?.m11 ?? 1;
  const mirror = m00 * m11 - m01 * m10 < 0 ? -1 : 1;
  const deg = round4((-Math.atan2(mirror * m10, mirror * m00) * 180) / Math.PI);
  return { deg, mirror };
};

const paintFacts = value => {
  const layers = Array.isArray(value?.layers) ? value.layers.filter(p => p && p.visible !== false) : [];
  if (layers.length === 0) return { none: true };
  if (layers.some(p => p.blendMode != null && p.blendMode !== 'NORMAL' && p.blendMode !== 'PASS_THROUGH')) throw new Error('unsupported paint blend mode');
  if (layers.every(p => p.type === 'SOLID' && isObject(p.color))) {
    let r = 0;
    let g = 0;
    let b = 0;
    let coverage = 0;
    for (const p of layers) {
      const a = (p.color.a ?? 1) * (p.opacity ?? 1);
      const outA = a + coverage * (1 - a);
      if (outA > 0) {
        r = ((p.color.r ?? 0) * a + r * coverage * (1 - a)) / outA;
        g = ((p.color.g ?? 0) * a + g * coverage * (1 - a)) / outA;
        b = ((p.color.b ?? 0) * a + b * coverage * (1 - a)) / outA;
      }
      coverage = outA;
    }
    return { none: false, color: { r: round4(r), g: round4(g), b: round4(b), a: round4(coverage) } };
  }
  if (layers.length === 1 && layers[0].type === 'IMAGE') {
    if (layers[0].imageScaleMode === 'CROP') throw new Error('unsupported image CROP scale mode');
    const hash = layers[0].image?.hash ?? layers[0].imageHash;
    if (!hash) throw new Error('image paint has no hash');
    return { none: false, image: layers[0], color: { r: 1, g: 1, b: 1, a: layers[0].opacity ?? 1 } };
  }
  throw new Error('unsupported paint layer composition');
};

const escapeTmp = text => `${text ?? ''}`.replaceAll('<', '<noparse><</noparse>');

const hex8 = c => [c?.r ?? 0, c?.g ?? 0, c?.b ?? 0, c?.a ?? 1]
  .map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0'))
  .join('');

const SUPPORTED_RUN_KEYS = new Set(['fills', 'fillPaints', 'fontSize', 'fontWeight', 'fontName', 'letterSpacing', 'lineHeight', 'textCase', 'textDecoration', 'hyperlink', 'styleID']);
const TEXT_CASE_TAG = { ORIGINAL: '', UPPER: 'uppercase', LOWER: 'lowercase' };
const DECORATION_TAG = { NONE: '', UNDERLINE: 'u', STRIKETHROUGH: 's' };

function buildRunTags(style) {
  if (!isObject(style)) return { open: '', close: '' };
  for (const k of Object.keys(style)) if (!SUPPORTED_RUN_KEYS.has(k)) throw new Error(`unsupported TMP run style key ${k}`);
  const tags = [];
  const rawPaints = style.fillPaints ?? style.fills;
  if (rawPaints != null) {
    const wrapped = Array.isArray(rawPaints) ? { layers: rawPaints } : rawPaints;
    const p = paintFacts(wrapped);
    if (p.image) throw new Error('TMP image paints are not representable in rich text');
    tags.push(['color', `=#${hex8(p.none ? { r: 0, g: 0, b: 0, a: 0 } : p.color)}`]);
  }
  if (style.fontSize !== undefined) {
    if (typeof style.fontSize !== 'number') throw new Error('invalid TMP run fontSize');
    tags.push(['size', `=${style.fontSize}`]);
  }
  let boldAdded = false;
  if (style.fontWeight !== undefined) {
    if (typeof style.fontWeight !== 'number') throw new Error('invalid TMP run fontWeight');
    if (style.fontWeight >= 600) { tags.push(['b', '']); boldAdded = true; }
  }
  if (style.fontName !== undefined) {
    if (!isObject(style.fontName)) throw new Error('invalid TMP run fontName');
    const fs = `${style.fontName.style ?? ''}`;
    if (!boldAdded && /bold/i.test(fs)) tags.push(['b', '']);
    if (/italic/i.test(fs)) tags.push(['i', '']);
  }
  if (style.letterSpacing !== undefined) {
    if (!isObject(style.letterSpacing) || typeof style.letterSpacing.value !== 'number') throw new Error('invalid TMP run letterSpacing');
    const u = style.letterSpacing.units;
    if (u === 'PIXELS') tags.push(['cspace', `=${round4(style.letterSpacing.value)}`]);
    else if (u === 'PERCENT') tags.push(['cspace', `=${round4(style.letterSpacing.value / 100)}em`]);
    else throw new Error(`unsupported TMP letterSpacing units ${u}`);
  }
  if (style.lineHeight !== undefined) {
    if (!isObject(style.lineHeight)) throw new Error('invalid TMP run lineHeight');
    const u = style.lineHeight.units;
    if (u === 'PIXELS' && typeof style.lineHeight.value === 'number') tags.push(['line-height', `=${round4(style.lineHeight.value)}`]);
    else if (u === 'PERCENT' && typeof style.lineHeight.value === 'number') tags.push(['line-height', `=${round4(style.lineHeight.value)}%`]);
    else if (u !== 'AUTO') throw new Error(`unsupported TMP lineHeight units ${u}`);
  }
  if (style.textCase !== undefined) {
    if (!(style.textCase in TEXT_CASE_TAG)) throw new Error(`unsupported TMP textCase ${style.textCase}`);
    const t = TEXT_CASE_TAG[style.textCase];
    if (t) tags.push([t, '']);
  }
  if (style.textDecoration !== undefined) {
    if (!(style.textDecoration in DECORATION_TAG)) throw new Error(`unsupported TMP textDecoration ${style.textDecoration}`);
    const t = DECORATION_TAG[style.textDecoration];
    if (t) tags.push([t, '']);
  }
  return {
    open: tags.map(([t, a]) => `<${t}${a}>`).join(''),
    close: [...tags].reverse().map(([t]) => `</${t}>`).join(''),
  };
}

function toTmpText(v) {
  if (typeof v === 'string') return escapeTmp(v);
  const chars = `${v?.characters ?? v?.text ?? ''}`;
  const runs = Array.isArray(v?.runs) ? v.runs : [];
  if (runs.length === 0) return escapeTmp(chars);
  const valid = runs
    .filter(Boolean)
    .map(r => ({ start: Math.max(0, Math.trunc(r.start ?? 0)), end: Math.min(chars.length, Math.trunc(r.end ?? 0)), style: r.style }))
    .filter(r => r.end > r.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const hit = valid.find(r => r.start <= i && i < r.end);
    if (!hit) {
      let nextStart = chars.length;
      for (const r of valid) if (r.start > i && r.start < nextStart) nextStart = r.start;
      out += escapeTmp(chars.slice(i, nextStart));
      i = nextStart;
      continue;
    }
    const slice = escapeTmp(chars.slice(i, hit.end));
    const tags = buildRunTags(hit.style);
    out += `${tags.open}${slice}${tags.close}`;
    i = hit.end;
  }
  return out;
}

export class PrefabFile {
  constructor(file, guid) {
    this.file = file;
    this.guid = guid;
    this.docs = parseUnityYaml(fs.readFileSync(file, 'utf8')).map(doc => ({ ...doc, members: unityRefs(doc.members) }));
    this.reindex();
  }

  reindex() {
    this.objects = new Map(this.docs.map(doc => [`${doc.fileID}`, doc]));
  }

  save() {
    fs.writeFileSync(this.file, serializeUnityYaml(this.docs));
  }

  object(id) {
    return this.objects.get(`${id}`);
  }

  transformOfGameObject(id) {
    const go = this.object(id);
    if (!go || go.classId !== 1) throw new Error(`missing GameObject ${id}`);
    for (const component of go.members.m_Component ?? []) {
      const candidate = this.object(component.component?.$ref);
      if (candidate && (candidate.classId === 224 || candidate.classId === 4)) return candidate;
    }
    throw new Error(`GameObject ${id} has no transform`);
  }

  gameObjectForComponent(id) {
    const doc = this.object(id);
    if (!doc) throw new Error(`missing object ${id}`);
    return doc.classId === 1 ? doc : this.object(doc.members.m_GameObject?.$ref);
  }

  appendChild(parentGameObjectId, childTransformId) {
    const parentTransform = this.transformOfGameObject(parentGameObjectId);
    parentTransform.members.m_Children ??= [];
    parentTransform.members.m_Children.push(ref(childTransformId));
  }

  addPlain(entry) {
    const unity = parseGid(entry.unity);
    const parent = parseGid(entry.parent);
    if (!unity || !parent || unity.guid !== this.guid || parent.guid !== this.guid) throw new Error('addPlain only supports objects in this prefab asset');
    if (this.object(unity.object)) throw new Error(`object ${unity.object} already exists`);
    const types = entry.components ?? [];
    if (!types.includes('type:224')) throw new Error(`generated object ${entry.key} lacks type:224`);
    const transformId = `${mintFileId(`f2u-headless/${entry.unity}/type:224`)}`;
    const monoTypes = types.filter(type => type.startsWith('type:114:'));
    const canvasId = monoTypes.length ? `${mintFileId(`f2u-headless/${entry.unity}/type:222`)}` : null;
    const componentIds = [transformId, ...(canvasId ? [canvasId] : [])];
    const mono = monoTypes.map(type => {
      const parsed = parseType(type);
      if (!parsed?.script) throw new Error(`unsupported generated component ${type}`);
      return { type, script: parsed.script, id: `${mintFileId(`f2u-headless/${entry.unity}/${type}`)}` };
    });
    componentIds.push(...mono.map(x => x.id));

    const go = {
      fileID: unity.object,
      classId: 1,
      typeName: 'GameObject',
      stripped: false,
      members: {
        serializedVersion: 6,
        m_Layer: 5,
        m_Name: entry.name,
        m_TagString: 'Untagged',
        m_Icon: ref(null),
        m_NavMeshLayer: 0,
        m_StaticEditorFlags: 0,
        m_IsActive: 1,
        m_Component: componentIds.map(id => ({ component: ref(id) })),
      },
    };
    const parentTransform = this.transformOfGameObject(parent.object);
    const rt = {
      fileID: transformId,
      classId: 224,
      typeName: 'RectTransform',
      stripped: false,
      members: {
        m_ObjectHideFlags: 0,
        m_CorrespondingSourceObject: ref(null),
        m_PrefabInstance: ref(null),
        m_PrefabAsset: ref(null),
        m_GameObject: ref(unity.object),
        m_LocalRotation: { x: 0, y: 0, z: 0, w: 1 },
        m_LocalPosition: { x: 0, y: 0, z: 0 },
        m_LocalScale: { x: 1, y: 1, z: 1 },
        m_ConstrainProportionsScale: 0,
        m_Children: [],
        m_Father: ref(parentTransform.fileID),
        m_LocalEulerAnglesHint: { x: 0, y: 0, z: 0 },
        m_AnchorMin: { x: 0, y: 1 },
        m_AnchorMax: { x: 0, y: 1 },
        m_AnchoredPosition: { x: 0, y: 0 },
        m_SizeDelta: { x: 100, y: 100 },
        m_Pivot: { x: 0, y: 1 },
      },
    };
    const docs = [go, rt];
    if (canvasId) docs.push({
      fileID: canvasId,
      classId: 222,
      typeName: 'CanvasRenderer',
      stripped: false,
      members: {
        m_ObjectHideFlags: 0,
        m_CorrespondingSourceObject: ref(null),
        m_PrefabInstance: ref(null),
        m_PrefabAsset: ref(null),
        m_GameObject: ref(unity.object),
        m_CullTransparentMesh: 1,
      },
    });
    for (const part of mono) docs.push({
      fileID: part.id,
      classId: 114,
      typeName: 'MonoBehaviour',
      stripped: false,
      members: monoMembers(part.script, unity.object),
    });
    this.docs.push(...docs);
    this.reindex();
    parentTransform.members.m_Children ??= [];
    parentTransform.members.m_Children.push(ref(transformId));
    return { gameObject: go, transform: rt, components: docs.slice(2) };
  }

  requireTopLeftTransform(id) {
    const rt = this.object(id);
    if (!rt || rt.classId !== 224) throw new Error(`positional leaf target ${id} is not a RectTransform`);
    const parent = this.object(rt.members.m_Father?.$ref);
    for (const [label, t] of [['target', rt], ['parent', parent]]) {
      if (!t) throw new Error(`missing ${label} transform for positional leaf`);
      for (const key of ['m_AnchorMin', 'm_AnchorMax', 'm_Pivot']) {
        const v = t.members[key];
        if (!v || v.x !== 0 || v.y !== 1) throw new Error(`headless positional apply supports only top-left anchor/pivot fixtures; ${label}.${key} differs`);
      }
    }
  }

  convertedValue(leaf, doc) {
    const property = leaf.pair[3];
    const value = leaf.value;
    switch (property) {
      case 'm_Name': return `${value ?? ''}`;
      case 'm_IsActive': return value ? 1 : 0;
      case 'm_SizeDelta.x':
      case 'm_SizeDelta.y': return round4(value);
      case 'm_AnchoredPosition.x':
        this.requireTopLeftTransform(doc.fileID);
        return round4(value);
      case 'm_AnchoredPosition.y':
        this.requireTopLeftTransform(doc.fileID);
        return -round4(value);
      case 'm_LocalEulerAnglesHint.z': return matrixRotation(value).deg;
      case 'm_LocalRotation': {
        const deg = matrixRotation(value).deg;
        const half = (deg * Math.PI) / 360;
        return { x: 0, y: 0, z: round4(Math.sin(half)), w: round4(Math.cos(half)) };
      }
      case 'm_LocalScale.x': return matrixRotation(value).mirror;
      case 'm_HorizontalAlignment': return { LEFT: 1, CENTER: 2, RIGHT: 4, JUSTIFIED: 8 }[value] ?? missing(`horizontal alignment ${value}`);
      case 'm_VerticalAlignment': return { TOP: 256, CENTER: 512, BOTTOM: 1024 }[value] ?? missing(`vertical alignment ${value}`);
      case 'm_enableWordWrapping': return value !== 'WIDTH_AND_HEIGHT' && value !== 'False' ? 1 : 0;
      case 'm_fontSize':
      case 'm_fontSizeBase': return round4(value);
      case 'm_text': return toTmpText(value);
      case 'm_fontColor': {
        const paint = paintFacts(value);
        if (paint.image) throw new Error('TMP image paints are not representable as m_fontColor');
        return paint.none ? { r: 0, g: 0, b: 0, a: 0 } : paint.color;
      }
      case 'm_Color': {
        const paint = paintFacts(value);
        if (paint.image) return paint.color;
        return paint.none ? { r: 1, g: 1, b: 1, a: 0 } : paint.color;
      }
      case 'm_Enabled':
        return typeof value === 'boolean' ? (value ? 1 : 0)
          : typeof value === 'number' ? (value !== 0 ? 1 : 0)
          : (paintFacts(value).none ? 0 : 1);
      case 'm_Sprite': {
        const paint = paintFacts(value);
        if (!paint.image) return ref(null);
        if (!paint.image.sprite) throw new Error('image paint has no resolved sprite reference');
        return paint.image.sprite;
      }
      default: throw new Error(`unsupported headless leaf property ${property}`);
    }
  }

  applyLeaves(leaves) {
    for (const leaf of leaves) {
      const target = parseGid(leaf.pair[2]);
      if (!target || target.guid !== this.guid) throw new Error(`leaf target is outside this prefab: ${leaf.pair[2]}`);
      const doc = this.object(target.object);
      if (!doc) throw new Error(`leaf target missing from prefab: ${leaf.pair[2]}`);
      doc.members = assign(doc.members, leaf.pair[3], this.convertedValue(leaf, doc));
    }
  }

  structuralDigest() {
    const fact = this.docs.map(doc => ({ fileID: `${doc.fileID}`, classId: doc.classId, typeName: doc.typeName, members: doc.members }));
    return crypto.createHash('sha256').update(JSON.stringify(stable(fact))).digest('hex');
  }

  childrenOfRoot() {
    const root = this.docs.find(doc => doc.classId === 1 && this.transformOfGameObject(doc.fileID).members.m_Father?.$ref == null);
    const rt = this.transformOfGameObject(root.fileID);
    return (rt.members.m_Children ?? []).map(childRef => {
      const childTransform = this.object(childRef.$ref);
      const childObject = this.object(childTransform?.members.m_GameObject?.$ref);
      return childObject && childTransform ? { object: childObject, transform: childTransform } : null;
    }).filter(Boolean);
  }
}

const missing = what => { throw new Error(`unsupported ${what}`); };

const monoMembers = (script, gameObjectId) => {
  const base = {
    m_ObjectHideFlags: 0,
    m_CorrespondingSourceObject: ref(null),
    m_PrefabInstance: ref(null),
    m_PrefabAsset: ref(null),
    m_GameObject: ref(gameObjectId),
    m_Enabled: 1,
    m_EditorHideFlags: 0,
    m_Script: ref(11500000, script, 3),
    m_Name: '',
    m_EditorClassIdentifier: '',
    m_Material: ref(null),
    m_Color: { r: 1, g: 1, b: 1, a: 1 },
    m_RaycastTarget: 1,
    m_RaycastPadding: { x: 0, y: 0, z: 0, w: 0 },
    m_Maskable: 1,
    m_OnCullStateChanged: { m_PersistentCalls: { m_Calls: [] } },
  };
  if (script === IMAGE_SCRIPT) return {
    ...base,
    m_Sprite: ref(null),
    m_Type: 0,
    m_PreserveAspect: 0,
    m_FillCenter: 1,
    m_FillMethod: 4,
    m_FillAmount: 1,
    m_FillClockwise: 1,
    m_FillOrigin: 0,
    m_UseSpriteMesh: 0,
    m_PixelsPerUnitMultiplier: 1,
  };
  if (script === TMP_SCRIPT) return {
    ...base,
    m_text: '',
    m_isRightToLeft: 0,
    m_fontAsset: ref(null),
    m_sharedMaterial: ref(null),
    m_fontColor: { r: 1, g: 1, b: 1, a: 1 },
    m_fontSize: 14,
    m_fontSizeBase: 14,
    m_enableWordWrapping: 1,
    m_isOrthographic: 1,
    m_HorizontalAlignment: 1,
    m_VerticalAlignment: 512,
  };
  throw new Error(`unsupported headless MonoBehaviour script ${script}`);
};

export const loadPrefab = (file, guid) => new PrefabFile(file, guid);
export const gidObjectId = gid => parseGid(gid)?.object;
export { IMAGE_SCRIPT, TMP_SCRIPT };

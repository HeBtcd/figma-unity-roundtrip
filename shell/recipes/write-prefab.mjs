// Fresh static uGUI assets. The caller owns file I/O, .meta files and resource
// resolution. Local links are always rebuilt, never copied from a source asset.
import { mintFileId } from '../../backend/unity/ids.mjs';

const scripts = { TMP: 'f4688fdb7df04437aeb418b961361dc5', Image: 'fe87c0e1cc204ed48ad3b37840f39efc' };
const classIds = { GameObject: 1, RectTransform: 224, CanvasRenderer: 222, TMP: 114, Image: 114 };
const fail = message => { throw new Error('writePrefab: ' + message); };
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const link = (id = 0) => `{fileID: ${id}}`;
const nil = link();
const topLeft = { x: 0, y: 1 }, zero = { x: 0, y: 0, z: 0 };
const white = { r: 1, g: 1, b: 1, a: 1 };

// Only keys from these templates are emitted. Defaults give each value its
// wire type. Null denotes an external asset, never an arbitrary local fileID.
const rect = {
  m_LocalRotation: { ...zero, w: 1 }, m_LocalPosition: zero, m_LocalScale: { x: 1, y: 1, z: 1 },
  m_ConstrainProportionsScale: false, m_LocalEulerAnglesHint: zero,
  m_AnchorMin: topLeft, m_AnchorMax: topLeft, m_AnchoredPosition: { x: 0, y: 0 },
  m_SizeDelta: { x: 100, y: 100 }, m_Pivot: topLeft,
};
const graphic = {
  m_Enabled: true, m_Material: null, m_Color: white, m_RaycastTarget: true,
  m_RaycastPadding: { ...zero, w: 0 }, m_Maskable: true,
};
const image = {
  ...graphic, m_Sprite: null, m_Type: 0, m_PreserveAspect: false, m_FillCenter: true,
  m_FillMethod: 4, m_FillAmount: 1, m_FillClockwise: true, m_FillOrigin: 0,
  m_UseSpriteMesh: false, m_PixelsPerUnitMultiplier: 1,
};
const text = {
  ...graphic, m_isRightToLeft: false, m_fontAsset: null, m_sharedMaterial: null,
  m_fontColor: white, m_fontSize: 14, m_fontWeight: 400, m_fontStyle: 0,
  m_HorizontalAlignment: 1, m_VerticalAlignment: 256, m_characterSpacing: 0,
  m_wordSpacing: 0, m_lineSpacing: 0, m_paragraphSpacing: 0, m_enableWordWrapping: true,
  m_wordWrappingRatios: 0.4, m_overflowMode: 0, m_enableKerning: true, m_enableExtraPadding: false,
  m_isRichText: false, m_parseCtrlCharacters: false, m_isOrthographic: true, m_margin: { ...zero, w: 0 },
};
const enums = {
  m_Type: [0, 1, 2, 3], m_FillMethod: [0, 1, 2, 3, 4], m_FillOrigin: [0, 1, 2, 3],
  m_HorizontalAlignment: [1, 2, 4, 8, 16, 32], m_VerticalAlignment: [256, 512, 1024, 2048, 4096, 8192],
  m_fontWeight: [100, 200, 300, 400, 500, 600, 700, 800, 900], m_overflowMode: [0, 1, 2, 3, 4, 5, 6],
};

function quote(value, path) {
  if (typeof value !== 'string' || !value.isWellFormed()) fail('invalid string ' + path);
  // YAML 1.1 also recognizes line breaks that JSON does not escape.
  return JSON.stringify(value).replace(/[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function asset(value, path) {
  if (value === null) return nil;
  const { fileID, guid, type = path.endsWith('m_Sprite') ? 3 : 2 } = value ?? {};
  if (!(Number.isSafeInteger(fileID) || (typeof fileID === 'string' && /^(?:0|-?[1-9]\d{0,18})$/.test(fileID)))
      || BigInt.asIntN(64, BigInt(fileID)) !== BigInt(fileID))
    fail('expected an exact signed 64-bit fileID at ' + path);
  if (String(fileID) === '0' && guid === undefined) return nil;
  if (String(fileID) === '0' || typeof guid !== 'string' || !/^[a-f0-9]{32}$/i.test(guid)
      || /^0+$/.test(guid) || ![0, 1, 2, 3].includes(type))
    fail('invalid external asset reference at ' + path);
  return `{fileID: ${fileID}, guid: ${guid.toLowerCase()}, type: ${type}}`;
}

function number(value, path) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || (value !== 0 && Math.fround(value) === 0))
    fail('invalid number at ' + path);
  return value;
}

function field(value, initial, path) {
  if (initial === null) return asset(value, path);
  if (typeof initial === 'string') return quote(value, path);
  if (typeof initial === 'number') return number(value, path);
  if (typeof initial === 'boolean') {
    if (![true, false, 1, 0].includes(value)) fail('invalid flag at ' + path);
    return Number(value);
  }
  const entries = Object.keys(initial).map(k => {
    const component = k === 'a' && value?.a === undefined ? 1 : value?.[k];
    return `${k}: ${number(component, path + '.' + k)}`;
  });
  return '{' + entries.join(', ') + '}';
}

function fields(source, defaults, path) {
  const out = {};
  for (const [key, initial] of Object.entries(defaults)) {
    const value = Object.hasOwn(source, key) ? source[key] : initial;
    if (enums[key] && !enums[key].includes(value)) fail('invalid enum at ' + path + '.' + key);
    out[key] = field(value, initial, path + '.' + key);
  }
  return out;
}

function missing(id, field, fallback, options, omitted) {
  if (!options.allowDefaults) fail('missing ' + id + '.' + field + ' (set allowDefaults to use ' + fallback + ')');
  omitted.add(field + ' (default ' + fallback + ')');
}

function textFields(source, id, options, omitted) {
  const path = id + '.TMP';
  const { m_text, m_fontAsset = options.fontAsset ?? null } = source;
  // A project material is tied to its font atlas. Do not apply it to a
  // different font merely because the node omits a material.
  const sameFont = source.m_fontAsset === undefined || (options.fontAsset && m_fontAsset &&
    m_fontAsset.guid === options.fontAsset.guid && String(m_fontAsset.fileID) === String(options.fontAsset.fileID));
  const { m_sharedMaterial = sameFont ? options.sharedMaterial ?? null : null } = source;
  const out = fields({ ...source, m_fontAsset, m_sharedMaterial }, text, path);
  out.m_text = quote(m_text, path + '.m_text');
  if (out.m_fontSize <= 0) fail('expected positive ' + path + '.m_fontSize');
  if (!Number.isInteger(out.m_fontStyle) || out.m_fontStyle < 0 || out.m_fontStyle > 1023)
    fail('invalid ' + path + '.m_fontStyle');
  if (source.m_fontSize === undefined) missing(id, 'TMP.m_fontSize', '14', options, omitted);
  if (out.m_fontAsset === nil) omitted.add('TMP.m_fontAsset (unassigned, project fallback required)');
  if (source.m_fontSizeBase !== undefined && source.m_fontSizeBase !== out.m_fontSize) omitted.add('TMP.m_fontSizeBase');
  if (source.m_enableAutoSizing) omitted.add('TMP.m_enableAutoSizing');
  out.m_fontSizeBase = out.m_fontSize;
  out.m_textAlignment = 65535;
  out.m_enableAutoSizing = 0;
  out.m_faceColor = '{serializedVersion: 2, rgba: 4294967295}';
  const color = { ...white, ...source.m_fontColor };
  const rgba = [...'rgba'].reduce((sum, k, i) =>
    sum + Math.round(Math.min(1, Math.max(0, color[k])) * 255) * 256 ** i, 0);
  out.m_fontColor32 = `{serializedVersion: 2, rgba: ${rgba}}`;
  return out;
}

// Stable across node array permutations, sibling insertions and value edits.
// Sibling ties use the same ordinal string ordering as the translation kernel.
function hierarchy(tree) {
  if (!Array.isArray(tree?.nodes)) fail('expected a Unity tree');
  const index = new Map(), files = new Set();
  for (const node of tree.nodes) {
    if (!record(node)) fail('invalid Unity node');
    const { id, parent = null, order = 0, attrs = {}, parts } = node;
    if (!id || typeof id !== 'string' || !Number.isFinite(order) || !record(attrs) || !record(parts))
      fail('invalid Unity node ' + id);
    if (index.has(id)) fail('duplicate node ' + id);
    if (!record(parts.RectTransform)) fail('RectTransform required on ' + id);
    for (const name of ['CanvasRenderer', 'Image', 'TMP'])
      if (Object.hasOwn(parts, name) && !record(parts[name])) fail('invalid ' + name + ' on ' + id);
    if (parts.TMP && parts.Image) fail('TMP and Image require separate GameObjects on ' + id);
    const ids = {};
    for (const name of Object.keys(classIds)) {
      if (name !== 'GameObject' && !parts[name] && !(name === 'CanvasRenderer' && (parts.TMP || parts.Image))) continue;
      const file = String(mintFileId(JSON.stringify(['ugui-static', id, name])));
      if (files.has(file)) fail('local fileID collision on ' + id);
      files.add(file);
      ids[name] = file;
    }
    index.set(id, { id, parent, order, attrs, parts, ids, children: [] });
  }
  const rows = [];
  for (const n of index.values()) {
    if (n.parent === null) rows.push(n);
    else {
      const parent = index.get(n.parent);
      if (!parent) fail('missing parent on ' + n.id);
      parent.children.push(n);
      n.father = parent.ids.RectTransform;
    }
  }
  if (!rows.length && index.size) fail('cycle in hierarchy');
  if (rows.length !== 1) fail('expected one root, got ' + rows.length);
  for (const row of rows) {
    row.children.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const child of row.children) rows.push(child);
  }
  if (rows.length !== index.size) fail('cycle in hierarchy');
  return rows;
}

const common = { m_ObjectHideFlags: 0, m_CorrespondingSourceObject: nil, m_PrefabInstance: nil, m_PrefabAsset: nil };

function emit(lines, row, name, values, omitted) {
  const cls = classIds[name];
  lines.push(`--- !u!${cls} &${row.ids[name]}`, (cls === 114 ? 'MonoBehaviour' : name) + ':');
  const members = { ...common, ...(cls === 1 ? {} : { m_GameObject: link(row.ids.GameObject) }), ...values };
  for (const [key, value] of Object.entries(members)) {
    if (Array.isArray(value)) {
      lines.push('  ' + key + ':' + (value.length ? '' : ' []'));
      for (const item of value) lines.push('  - ' + item);
    } else lines.push(`  ${key}: ${value}`);
  }
  const source = cls === 1 ? row.attrs : row.parts[name];
  if (source?.m_OnCullStateChanged?.m_PersistentCalls?.m_Calls?.length) omitted.add(name + '.m_OnCullStateChanged');
  for (const key of Object.keys(source ?? {})) {
    if (key === '$fileID' || (cls === 1 && ['name', 'active'].includes(key))) continue;
    if (!Object.hasOwn(members, key)) omitted.add(name + '.' + key);
  }
}

/**
 * Encode a complete, single-root logical Unity tree into a new prefab.
 * Invalid topology, missing geometry/font sizes, unencodable values and bad
 * asset links throw. Only allowDefaults permits absent geometry and font sizes.
 * The omitted list describes defaulted values and dropped parts or members.
 */
export function writePrefabResult(tree, options = {}) {
  if (!record(options)) fail('expected options');
  if (options.allowDefaults !== undefined && typeof options.allowDefaults !== 'boolean') fail('invalid allowDefaults');
  const { layer = 5 } = options;
  if (!Number.isInteger(layer) || layer < 0 || layer > 31) fail('invalid layer');
  const omitted = new Set(), lines = ['%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:'];
  for (const row of hierarchy(tree)) {
    const { id, attrs, parts, ids, children, father } = row;
    for (const key of Object.keys(parts))
      if (key === 'GameObject' || !Object.hasOwn(classIds, key)) omitted.add('component ' + key);
    const go = fields(attrs, { m_Layer: layer, m_TagString: 'Untagged' }, id);
    if (!Number.isInteger(go.m_Layer) || go.m_Layer < 0 || go.m_Layer > 31) fail('invalid m_Layer on ' + id);
    emit(lines, row, 'GameObject', {
      serializedVersion: 6,
      m_Component: Object.values(ids).slice(1).map(file => 'component: ' + link(file)),
      ...go, m_Name: quote(attrs.name ?? attrs.m_Name ?? id, id + '.name'),
      m_Icon: nil, m_NavMeshLayer: 0, m_StaticEditorFlags: 0,
      m_IsActive: field(attrs.active ?? attrs.m_IsActive ?? true, true, id + '.active'),
    }, omitted);
    const rt = parts.RectTransform;
    if (rt.m_SizeDelta === undefined) missing(id, 'RectTransform.m_SizeDelta', '100x100', options, omitted);
    if (rt.m_AnchoredPosition === undefined) missing(id, 'RectTransform.m_AnchoredPosition', '0,0', options, omitted);
    emit(lines, row, 'RectTransform', {
      ...fields(rt, rect, id + '.RectTransform'),
      m_Children: children.map(c => link(c.ids.RectTransform)), m_Father: link(father),
    }, omitted);
    if (ids.CanvasRenderer)
      emit(lines, row, 'CanvasRenderer', fields(parts.CanvasRenderer ?? {}, { m_CullTransparentMesh: true },
        id + '.CanvasRenderer'), omitted);
    const graphicName = ids.TMP ? 'TMP' : ids.Image ? 'Image' : null;
    if (!graphicName) continue;
    const style = ids.TMP ? textFields(parts.TMP, id, options, omitted) : fields(parts.Image, image, id + '.Image');
    emit(lines, row, graphicName, {
      m_EditorHideFlags: 0, m_Script: `{fileID: 11500000, guid: ${scripts[graphicName]}, type: 3}`,
      m_Name: '', m_EditorClassIdentifier: '', ...style,
      m_OnCullStateChanged: '\n    m_PersistentCalls:\n      m_Calls: []',
    }, omitted);
  }
  return { yaml: lines.join('\n') + '\n', omitted: [...omitted].sort() };
}

export function writePrefab(tree, options) {
  return writePrefabResult(tree, options).yaml;
}

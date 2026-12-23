// Compare Unity's independently imported tree with offline reads of the
// same bytes. Report rejects separately from mismatches and host failures.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { createPrefabResolver, readPrefab } from '../../shell/recipes/read-prefab.mjs';

const { values } = parseArgs({ options: {
  source: { type: 'string' }, project: { type: 'string' }, out: { type: 'string' },
  'field-types': { type: 'string' }, 'report-unused': { type: 'boolean' },
} });
const { project, source } = values;
if (!project || !source)
  throw new Error('Expected --source <prefab-dir> --project <isolated-dir> [--field-types file.json] [--report-unused] [--out new.json]');

const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const lines = file => read(join(project, file)).trimEnd().split(/\r?\n/);
const paths = lines('list.txt'), expected = lines('oracle.jsonl');
if (!paths[0] || expected.length !== paths.length || new Set(paths).size !== paths.length)
  throw new Error('Empty, incomplete or duplicate oracle records');
const fieldTypes = values['field-types'] ? JSON.parse(read(values['field-types'])) : undefined;
const resolvePrefab = createPrefabResolver(source);
const summary = {
  total: paths.length, oracleFailed: 0, readFailed: 0, compared: 0, matched: 0, mismatched: 0,
  comparedWithDiagnostics: 0, nodes: 0, images: 0, texts: 0, componentIds: 0,
};
const records = [];
const rectFields = { lo: 'm_AnchorMin', hi: 'm_AnchorMax', sizeDelta: 'm_SizeDelta', anchored: 'm_AnchoredPosition', pivot: 'm_Pivot' };
const globalID = (guid, id) => 'GlobalObjectId_V1-1-' + guid + '-' + BigInt.asUintN(64, BigInt(id)) + '-0';

function compare(nodes, oracle, guid, differences) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const nextOrder = new Map();
  function check(i, field, unity, offline) {
    if (unity !== offline) differences.push({ i, field, unity, offline });
  }
  const scalar = (i, field, a, b) => check(i, field, Math.fround(a), Math.fround(b));
  check(-1, 'length', oracle.length, nodes.length);
  summary.nodes += oracle.length;
  for (const [i, host] of oracle.entries()) {
    if (!nodes[i]) break;
    const { id, parent, order, attrs, parts } = nodes[i];
    const ordinal = nextOrder.get(host.parent) ?? 0;
    nextOrder.set(host.parent, ordinal + 1);
    check(i, 'id', host.id, globalID(guid, id));
    check(i, 'parent', host.parent, parent === null ? -1 : index.get(parent));
    check(i, 'order', ordinal, order);
    check(i, 'name', host.name, attrs.name);
    check(i, 'active', host.active, attrs.active);
    check(i, 'componentCount', host.components.length, Object.keys(parts).length);
    for (const [k, key] of Object.keys(parts).entries()) {
      const type = key.split('#')[0];
      if (!type.startsWith('MonoBehaviour:'))
        check(i, 'components[' + k + ']', host.components[k], type === 'TMP' ? 'TextMeshProUGUI' : type);
      if (host.componentIds?.[k]) {
        summary.componentIds++;
        check(i, 'componentIds[' + k + ']', host.componentIds[k], globalID(guid, parts[key].$fileID));
      }
    }
    check(i, 'Image', host.components.includes('Image'), !!parts.Image);
    check(i, 'TMP', host.components.includes('TextMeshProUGUI'), !!parts.TMP);
    if (host.components.includes('Image')) summary.images++;
    if (host.components.includes('TextMeshProUGUI')) {
      summary.texts++;
      check(i, 'text', host.text, parts.TMP?.m_text);
      scalar(i, 'fontSize', host.fontSize, parts.TMP?.m_fontSize);
    }
    for (const [k, field] of Object.entries(rectFields))
      for (const axis of ['x', 'y']) scalar(i, field + '.' + axis, host[k][axis], parts.RectTransform[field]?.[axis]);
  }
}

for (const [i, path] of paths.entries()) {
  const host = JSON.parse(expected[i]);
  if (host.path !== path || !/^Assets\/QATest\/[^:\\]+\.prefab$/.test(path)
      || path.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Invalid or mismatched oracle path ' + path);
  const file = path.slice('Assets/QATest/'.length);
  const bytes = readFileSync(join(source, file));
  const guidOf = f => /^guid: ([a-f0-9]{32})\s*$/im.exec(read(f + '.meta'))?.[1]?.toLowerCase();
  const guid = guidOf(join(source, file));
  if (!guid || guid !== guidOf(join(project, path)) || !bytes.equals(readFileSync(join(project, path))))
    throw new Error('Oracle did not use the same asset bytes and GUID for ' + file);
  const rec = { file, differences: [], diagnostics: [] };
  records.push(rec);
  if (host.error) { rec.oracleError = host.error; summary.oracleFailed++; }
  let tree;
  try {
    tree = readPrefab(bytes.toString('utf8'), {
      guid, resolvePrefab, fieldTypes, assetName: basename(file, '.prefab'),
      onUnusedOverride: values['report-unused'] ? d => rec.diagnostics.push(d) : undefined,
    });
  } catch (error) {
    rec.readError = error.message;
    summary.readFailed++;
    continue;
  }
  if (host.error) continue;
  summary.compared++;
  if (rec.diagnostics.length) summary.comparedWithDiagnostics++;
  compare(tree.nodes, host.nodes, guid, rec.differences);
  if (rec.differences.length) summary.mismatched++;
  else summary.matched++;
}

if (values.out) writeFileSync(values.out, JSON.stringify({ summary, records }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(summary, null, 2));
for (const rec of records) if (rec.differences.length) console.error(rec.file, rec.differences[0]);
if (!summary.compared || summary.mismatched) process.exitCode = 1;

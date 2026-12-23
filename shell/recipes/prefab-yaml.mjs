import { parseUnityYaml } from '../../backend/unity/yaml.mjs';

export function fail(message) { throw new Error('readPrefab: ' + message); }

// Unity emits YAML escapes beyond JSON, including \xB7 for a middle dot.
// Consume escaped backslashes once, so a literal "\\xB7" stays literal.
const escapes = { '0': '\0', a: '\x07', v: '\v', e: '\x1b', ' ': ' ', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };
function quoted(raw, line) {
  if (raw[0] === "'") return raw.slice(1, -1).replaceAll("''", "'");
  try {
    const json = raw.replace(/\\(x[\da-fA-F]{2}|U[\da-fA-F]{8}|.)/g, (pair, code) => {
      if (code.length > 1) return JSON.stringify(String.fromCodePoint(parseInt(code.slice(1), 16))).slice(1, -1);
      return Object.hasOwn(escapes, code) ? JSON.stringify(escapes[code]).slice(1, -1) : pair;
    });
    return JSON.parse(json);
  } catch {
    fail('invalid quoted text at line ' + line);
  }
}

// The general Unity parser infers numeric/boolean types. Preserve lexical
// strings before inference. A modification value has the *destination* type,
// which is only known after resolving the template and property path.
function prepare(text, fieldTypes) {
  const lines = text.split(/\r?\n/);
  let instance = false, schema;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('--- !u!')) {
      instance = line.startsWith('--- !u!1001 ');
      schema = undefined;
      continue;
    }
    if (fieldTypes && line.startsWith('  m_Script:'))
      schema = fieldTypes[/guid: ([a-f0-9]{32})/i.exec(line)?.[1]?.toLowerCase()];
    // Some Unity versions wrap long flow mappings before the "type" member.
    if (line.endsWith(',') && /\{fileID:[^{}]*,$/.test(line) && /^\s+type: \d+\}\s*$/.test(lines[i + 1])) {
      lines[i] += ' ' + lines[i + 1].trim();
      lines[++i] = '';
      continue;
    }
    const field = instance ? /^( +value:)[ \t]*(.*)$/s.exec(line)
      : /^(  [\w]+:)[ \t]*(.*)$/s.exec(line);
    if (!field) continue;
    const name = field[1].trimStart().slice(0, -1);
    const isQuoted = field[2].startsWith("'") || field[2].startsWith('"');
    if (!instance && !isQuoted && !['m_Name', 'm_text', 'm_Text'].includes(name) && schema?.[name] !== 'int[]') continue;
    const start = i, indent = field[1].indexOf(field[1].trimStart());
    let raw = field[2];
    if (/^[|>]/.test(raw)) fail('block text scalars are unsupported at line ' + (i + 1));
    if (raw.startsWith('{') || raw.startsWith('[')) continue;
    if (!raw && schema?.[name] === 'int[]' && lines[i + 1]?.startsWith('  - ')) continue;
    if (raw.startsWith("'") || raw.startsWith('"')) {
      const complete = raw[0] === "'" ? /^'(?:[^']|'')*'$/ : /^"(?:[^"\\]|\\.)*"$/s;
      let breaks = 0;
      while (!complete.test(raw.trimEnd())) {
        const next = lines[++i];
        if (next === undefined || (next.trim() && !next.startsWith(' '.repeat(indent + 1)) && next.trim() !== raw[0]))
          fail('unterminated quoted text at line ' + (start + 1));
        if (!next.trim()) { breaks++; continue; }
        if (raw[0] === '"' && /(?:^|[^\\])(?:\\\\)*\\$/.test(raw)) raw = raw.slice(0, -1);
        else raw += (breaks ? (raw[0] === '"' ? '\\n' : '\n').repeat(breaks) : ' ');
        raw += next.trimStart();
        breaks = 0;
      }
      raw = quoted(raw.trimEnd(), start + 1);
    } else if (raw) {
      raw = raw.trimEnd();
      while (lines[i + 1]?.startsWith(' '.repeat(indent + 1)) && lines[i + 1].trim())
        raw += ' ' + lines[++i].trim();
    }
    lines[start] = field[1] + ' ' + JSON.stringify(raw).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    lines.fill('', start + 1, i + 1);
  }
  return lines.join('\n');
}

const classNames = new Map([[1, 'GameObject'], [4, 'Transform'], [114, 'MonoBehaviour'],
  [224, 'RectTransform'], [1001, 'PrefabInstance']]);

export function prefabDocuments(text, fieldTypes) {
  if (typeof text !== 'string') fail('expected Unity YAML text');
  const docs = parseUnityYaml(prepare(text, fieldTypes));
  if (!docs.length) fail('no YAML documents');
  const byID = new Map();
  for (const doc of docs) {
    const { fileID: id, members: m } = doc;
    if (!doc.typeName || !/^-?[1-9]\d{0,18}$/.test(id) || byID.has(id)
        || BigInt.asIntN(64, BigInt(id)).toString() !== id) fail('invalid or duplicate document ' + id);
    if (classNames.has(doc.classId) && classNames.get(doc.classId) !== doc.typeName)
      fail('class ID and type mismatch on ' + id);
    if (!doc.stripped && ((m.m_PrefabInstance?.fileID ?? '0') !== '0'
        || (m.m_CorrespondingSourceObject?.fileID ?? '0') !== '0'))
      fail('unsupported non-stripped template link on ' + id);
    byID.set(id, doc);
  }
  return byID;
}

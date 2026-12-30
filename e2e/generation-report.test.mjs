import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../shell/cli.mjs';

const script = 'b'.repeat(32);
const target = n => `GlobalObjectId_V1-2-${'a'.repeat(32)}-${n}-0`;
const text = (id, family, style) => ({
  id, type: 'TEXT', name: 'Label', textData: { characters: 'Value' }, fontName: { family, style }, children: [],
});
const frame = (id, children = []) => ({ id, type: 'FRAME', name: 'Frame', children });

function fixture(t, documents, rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fur-generation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const docs = documents.map(({ fileKey, page, dependencies = [] }) => {
    const doc = path.join(dir, fileKey + '.json');
    const document = { id: '0:0', type: 'DOCUMENT', name: 'Design', children: [
      { id: '0:1', type: 'CANVAS', name: 'Page', children: page },
      { id: '0:dependencies', type: 'CANVAS', name: 'Dependencies', internalOnly: true, children: dependencies },
    ] };
    fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey }, document }));
    return doc;
  });
  const objects = {};
  for (const [, field, key] of rows) {
    if (field !== '') continue;
    const id = Number(key.split('-')[3]);
    objects[key] = { parent: null, comps: [
      { cls: 224, object: String(id + 1) }, { cls: 114, object: String(id + 2), script },
    ] };
  }
  const server = createServer();
  server.handle({ command: 'workspace/didChange', project: dir, work: dir, docs, pairs: [rows] });
  return extra => server.handle({ command: 'sync', objects, ...extra });
}

const bind = (key, n) => [[key, '', target(n), ''], [key, 'fontName', 'type:114:' + script, 'm_fontAsset'],
  [key, 'textData.characters', 'type:114:' + script, 'm_text']];

test('generation report follows actual hierarchy and keeps the global sync unchanged', t => {
  const sync = fixture(t, [{
    fileKey: 'A',
    page: [
      frame('1:1', [
        { id: '3:0', type: 'INSTANCE', name: 'Button', componentId: '5:0', children: [] },
        text('8:9', 'Atlas/Book', 'Thin'), text('8:8', 'Atlas/Book', 'Thin'),
        text('2:4', 'Atlas', 'Book/Thin'),
      ]),
      frame('1:10'), text('1:11', 'Other', 'Bold'),
    ],
    dependencies: [{ id: '5:0', type: 'COMPONENT', componentKey: 'btn', name: 'Button', children: [] }],
  }], [
    ['A;1:1', '', target(100), ''], ['A;3:0', '', target(200), ''],
    ...bind('A;8:9', 300), ...bind('A;8:8', 400), ...bind('A;2:4', 500), ...bind('A;1:11', 600),
    ['bad row'],
  ]);
  const baseline = sync();
  assert.equal(baseline.ok, true, baseline.error);
  assert.equal('generationReport' in baseline, false);
  const { generationReport: report, ...rest } = sync({ generationRoots: ['1:1'] });
  assert.deepEqual(rest, baseline);
  assert.deepEqual(report.fonts, [{ family: 'Atlas/Book', style: 'Thin', count: 2, nodeId: '8:8' }, { family: 'Atlas', style: 'Book/Thin', count: 1, nodeId: '2:4' }]);
  assert.deepEqual(report.outside.map(f => [f.kind, f.source]).sort(), [
    ['unencodable', 'A;1:11'], ['unplaced', 'A;1:10'],
  ]);
  assert.ok(rest.dependencies.some(d => d.source === 'master:btn'));
  assert.equal(report.local.filter(f => f.kind === 'unencodable').length, 3);
  assert.ok(report.local.some(f => f.kind === 'bad-row'));
  assert.equal(report.local.length + report.outside.length, rest.faults.length);
  assert.equal(rest.leaves.length, 4);
  assert.equal(report.outsideWrites, 1);
  assert.deepEqual(sync({ generationRoots: ['8:9', '1:1', '1:1'] }).generationReport, report);
  const both = sync({ generationRoots: ['1:1', '1:11'] }).generationReport;
  assert.equal(both.outsideWrites, 0);
  assert.equal(both.fonts.length, 3);
  const global = sync({ generationRoots: [] }).generationReport;
  assert.deepEqual(global, { local: baseline.faults, outside: [], fonts: both.fonts, outsideWrites: 0 });
  for (const stale of [['9:9'], ['5:0'], ['1:1', '9:9']])
    assert.deepEqual(sync({ generationRoots: stale }).generationReport, global);
  assert.deepEqual(sync(), baseline);
});

test('generationRoots resolves ids in the requested document and refuses malformed lists', t => {
  const sync = fixture(t, [
    { fileKey: 'A', page: [text('1:1', 'First', 'Bold')] },
    { fileKey: 'B', page: [text('1:1', 'Second', 'Light')] },
  ], [...bind('A;1:1', 100), ...bind('B;1:1', 200)]);
  for (const [doc, family] of ['First', 'Second'].entries()) {
    const report = sync({ doc, generationRoots: ['1:1'] }).generationReport;
    assert.equal(report.fonts[0].family, family);
    assert.equal(report.local.length, 1);
    assert.equal(report.outside.length, 1);
    assert.equal(report.outsideWrites, 1);
  }
  for (const generationRoots of ['1:1', [null], [''], [42]]) {
    const res = sync({ generationRoots });
    assert.equal(res.ok, false);
    assert.match(res.error, /generationRoots/);
  }
});

test('a shared write is counted once only when every contributor is outside', t => {
  const same = ['1:1', '1:2'];
  const rows = same.flatMap(id => [['A;' + id, '', target(100), ''], ['A;' + id, 'name', 'type:1', 'm_Name']]);
  const sync = fixture(t, [{ fileKey: 'A', page: [...same, '2:0'].map(id => frame(id)) }], rows);
  const res = sync({ generationRoots: ['2:0'] });
  assert.equal(res.leaves.length, 1);
  assert.equal(res.leaves[0].contributors.length, 2);
  assert.equal(res.generationReport.outsideWrites, 1);
  for (const id of same) assert.equal(sync({ generationRoots: [id] }).generationReport.outsideWrites, 0);
});

test('font samples select the actual instance member in tree and fields', t => {
  const member = 'I3:0;5:1';
  const sync = fixture(t, [{
    fileKey: 'A',
    page: [{ id: '3:0', type: 'INSTANCE', name: 'Button', componentId: '5:0', children: [text(member, 'Atlas', 'Thin')] }],
    dependencies: [{ id: '5:0', type: 'COMPONENT', componentKey: 'btn', name: 'Button', children: [text('5:1', 'Atlas', 'Regular')] }],
  }], [['A;3:0', '', target(100), ''], ...bind('A;3:0;5:1', 200)]);
  const { generationReport: report } = sync({ generationRoots: ['3:0'] });
  assert.deepEqual(report.fonts, [{ family: 'Atlas', style: 'Thin', count: 1, nodeId: member }]);
  const node = report.fonts[0].nodeId;
  const hit = sync({ command: 'tree' }).nodes.find(n => n.id === node);
  assert.equal(hit.key, 'A;3:0;5:1');
  assert.equal(hit.parent, '3:0');
  const fields = sync({ command: 'fields', node });
  assert.equal(fields.ok, true, fields.error);
  assert.equal(fields.key, hit.key);
  assert.ok(fields.faults.some(f => f.field === 'fontName' && f.source === hit.key));
  assert.deepEqual(sync({ generationRoots: [node] }).generationReport.fonts, report.fonts);
});

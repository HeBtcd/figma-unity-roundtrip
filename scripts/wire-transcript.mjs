#!/usr/bin/env node
// Records a kernel wire transcript for the engine-free editor check (unity/Check~).
// Drives `sync` through the same needs → objects rounds the editor runs (RoundtripActions.Sync),
// answering object requests from a fake object store, and writes every answer line verbatim.
// Usage: node scripts/wire-transcript.mjs <out.json> [engine]   (engine: omitted = the CLI default)
// This file is a guard: change it only in a guard-only commit (AGENTS.md "Hard constraints").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatch } from '../shell/cli.mjs';

const out = process.argv[2];
const engine = process.argv[3];
if (!out) { console.error('usage: node scripts/wire-transcript.mjs <out.json> [engine]'); process.exit(2); }

const GUID = '0123456789abcdef0123456789abcdef';
const GO = `GlobalObjectId_V1-2-${GUID}-100-0`;
const STORE = { [GO]: { comps: [{ cls: 114, object: '102', script: GUID }] } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f2u-wire-'));
try {
  const project = path.join(dir, 'proj'), work = path.join(dir, 'work'), doc = path.join(dir, 'design.json');
  fs.mkdirSync(path.join(project, 'Assets'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const at = (x, y) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
  fs.writeFileSync(doc, JSON.stringify({ _origin: { fileKey: 'WIRE' }, document: { id: '0:0', type: 'DOCUMENT', name: 'Doc', children: [
    { id: '0:1', type: 'CANVAS', name: 'Page', children: [
      { id: '7:1', type: 'FRAME', name: 'Root', visible: true, size: { x: 100, y: 50 }, transform: at(0, 0), children: [
        { id: '7:2', type: 'TEXT', name: 'Label', visible: true, size: { x: 10, y: 20 }, transform: at(3, 4), textData: { characters: 'hi' }, children: [] }] }] }] } }));
  const pairs = [[
    ['WIRE;7:2', 'name', GO, 'm_Name'],
    ['WIRE;7:2', 'textData.characters', `type:114:${GUID}`, 'm_text'],
  ]];
  const request = extra => ({ command: 'sync', project, work, docs: [doc], pairs, ...(engine ? { engine } : {}), ...extra });

  const transcript = [];
  const ask = req => { const line = JSON.stringify(dispatch(req)); transcript.push({ answer: line }); return JSON.parse(line); };
  const wanted = a => [...(a.needs ?? []), ...(a.leaves ?? []).map(l => l.pair?.[2])].filter(Boolean);
  const objects = {};
  const supply = ids => { let added = 0; for (const id of ids) if (!(id in objects)) { objects[id] = STORE[id] ?? null; added++; } return added; };

  let answer = ask(request({ refresh: true }));
  supply(wanted(answer));
  answer = ask(request({ objects }));
  for (let round = 0; round < 3 && supply(wanted(answer)); round++) answer = ask(request({ objects }));

  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(transcript, null, 1));
  console.log(`wire transcript (${engine ?? 'default engine'}): ${transcript.length} answers → ${out}`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

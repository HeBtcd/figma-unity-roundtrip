#!/usr/bin/env node
// The command-line boundary owns files. Projection and encoding are reusable
// independently, including when a caller supplies its own mapping program.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readDesign, listDesignLayers, designLayer, describeLayer } from './recipes/read-design.mjs';
import { readPrefab, createPrefabResolver } from './recipes/read-prefab.mjs';
import { translateUI } from './recipes/ugui.mjs';
import { writePrefabResult } from './recipes/write-prefab.mjs';
import { writeDesignResult, buildRestoreBundleManifest } from './recipes/write-design.mjs';

const usage = `FUR · fresh files only
  node shell/translate.mjs list <export.zip|design.json> [--node id]
  node shell/translate.mjs to-unity <export.zip|design.json> <new.prefab> [--node id] [--config file.json]
  node shell/translate.mjs to-figma <input.prefab> <new.design.json> [--viewport 1920x1080]
        [--prefabs directory]... [--report-unused] [--bundle] [--config file.json]
JSON config accepts scale, appearance, viewport, fieldTypes, unity and figma.
The viewport is in Unity units. Any size corrections or text wrappers require an explicit figma policy.`;

const read = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
const dirOf = { 'to-unity': 'figma-to-unity', 'to-figma': 'unity-to-figma' };
const allowed = (value, keys, path) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('expected object at ' + path);
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error('unknown option ' + path + '.' + key);
};

function validate(config) {
  allowed(config, ['scale', 'appearance', 'viewport', 'fieldTypes', 'unity', 'figma'], 'config');
  if (config.unity !== undefined)
    allowed(config.unity, ['layer', 'allowDefaults', 'fontAsset', 'sharedMaterial'], 'unity');
  if (config.figma !== undefined)
    allowed(config.figma, ['fontName', 'pageName', 'name', 'smallSize', 'textChildren'], 'figma');
  if (config.viewport !== undefined) {
    allowed(config.viewport, ['x', 'y'], 'viewport');
    if (![config.viewport.x, config.viewport.y].every(n => Number.isFinite(n) && n > 0))
      throw new Error('expected positive viewport dimensions in Unity units');
  }
}

export function translateArtifact(direction, source, config = {}, sprites) {
  validate(config);
  const { scale = 1, appearance = 'solid', viewport } = config;
  const result = translateUI(direction, source, { scale, appearance, viewport, sprites });
  if (!result.tree) {
    const { needs, faults } = result;
    throw Object.assign(new Error('incomplete translation'), { needs, faults });
  }
  const { profile, tree } = result;
  const forward = direction === 'figma-to-unity';
  const written = forward ? writePrefabResult(tree, config.unity) : writeDesignResult(result.roots, { ...config.figma, sprites });
  const report = {
    direction, profile, nodes: tree.nodes.length, scale,
    omitted: [...new Set([...result.omitted, ...written.omitted])].sort(),
    adjustments: written.adjustments ?? [],
  };
  if (!forward && Object.keys(written.design.images).length > 0) {
    report.images = written.design.images;
    report.profile = 'ugui-static/sprites';
    report.omitted = report.omitted.filter(item => item !== 'assets');
    report.omitted.push('unsupported assets, sprite tint, cropping and slices');
  }
  return { content: forward ? written.yaml : JSON.stringify(written.design, null, 2) + '\n', report };
}

// The editor supplies the saved prefab and only its known dependencies.
// This route returns the same serialized design as the file command. It has
// no write access to the Unity project or to an online design.
function savedPrefab({ source, guid, assetName, dependencies = {}, config = {}, reportUnused = false, omitWorldBranches = false }) {
  validate(config);
  if (typeof source !== 'string' || typeof reportUnused !== 'boolean') throw new Error('expected prefab text and override policy');
  if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies))
    throw new Error('expected prefab dependencies by GUID');
  const unused = [];
  const tree = readPrefab(source, {
    guid, assetName, fieldTypes: config.fieldTypes, omitWorldBranches,
    resolvePrefab: key => Object.hasOwn(dependencies, key) ? dependencies[key] : undefined,
    onUnusedOverride: reportUnused ? diagnostic => unused.push(diagnostic) : undefined,
  });
  return {tree, unused};
}

export function readCompanions(req) {
  const {tree} = savedPrefab(req);
  const scripts = new Map(req.scripts.map(s=>typeof s==='string'?[s,null]:[s.script,s.reference]));
  const components = new Map(tree.nodes.flatMap(n=>Object.values(n.parts).map(p=>[p.$fileID,p])));
  const inputs = [];
  for (const node of tree.nodes) {
    for (const part of Object.values(node.parts)) {
      const script = part.m_Script?.guid;
      if (!scripts.has(script)) continue;
      const ref = part[scripts.get(script)];
      const linked = ref && !ref.guid && components.get(ref.fileID);
      inputs.push({id:node.id, script, part:linked ? {...part,$reference:linked,$rect:node.parts.RectTransform} : part});
    }
  }
  return {inputs};
}

export function exportDesign(req) {
  const { assetName, config = {}, bundle = false, designFile = 'design.json', sprites, companionValues } = req;
  const {tree, unused} = savedPrefab(req);
  if (companionValues) {
    const pending = new Set(Object.keys(companionValues));
    for (const n of tree.nodes)
      if (pending.delete(n.id)) n.designFields = companionValues[n.id];
    if (pending.size) throw new Error('stale companion target');
  }
  const { content, report } = translateArtifact('unity-to-figma', tree, config, bundle ? sprites : undefined);
  if (unused.length) report.unusedOverrides = unused;
  if (bundle) {
    const manifest = buildRestoreBundleManifest(JSON.parse(content), {
      name: assetName,
      pageName: config.figma?.pageName,
      designFile,
    });
    return { content, report, manifest };
  }
  return { content, report };
}

export function planExportDesign(req) {
  const { content, report, manifest } = exportDesign(req);
  if (req?.includeContent === true) return { content, report, ...(manifest ? { manifest } : {}) };
  return { report, ...(manifest ? { manifest } : {}) };
}

export function translateFile(direction, input, output, options = {}) {
  allowed(options, ['config', 'node', 'prefabs', 'reportUnused', 'bundle'], 'options');
  const { config = {}, node, prefabs, reportUnused = false, bundle = false } = options;
  validate(config);
  const forward = direction === 'figma-to-unity';
  if (!forward && direction !== 'unity-to-figma') throw new Error('choose one translation direction');
  if (typeof reportUnused !== 'boolean') throw new Error('invalid reportUnused');
  if (typeof bundle !== 'boolean') throw new Error('invalid bundle');
  if (forward && (prefabs !== undefined || reportUnused || bundle)) throw new Error('Prefab read options require to-figma');
  if (!forward && node !== undefined) throw new Error('--node requires a design input');
  const expected = forward ? '.prefab' : '.json';
  if (extname(output).toLowerCase() !== expected) throw new Error('expected a new ' + expected + ' output path');
  if (existsSync(output) || existsSync(output + '.meta')) throw new Error('refusing to replace an asset: ' + output);
  const manifestPath = bundle ? join(dirname(resolve(output)), 'manifest.json') : null;
  if (manifestPath && existsSync(manifestPath)) throw new Error('refusing to replace manifest: ' + manifestPath);

  let source;
  const diagnostics = {};
  if (forward) {
    const design = readDesign(input);
    source = designLayer(design, node);
    diagnostics.source = describeLayer(source);
    diagnostics.export = {
      unsupported: design.unsupported?.length ?? 0, unresolved: design._resolve?.unresolved?.length ?? 0,
    };
    const importedName = basename(output, extname(output));
    if (importedName !== (source.name ?? source.id)) diagnostics.importedRootName = importedName;
  } else {
    if (extname(input).toLowerCase() !== '.prefab') throw new Error('expected a .prefab input');
    const meta = input + '.meta';
    const guid = existsSync(meta) ? /^guid:[ \t]*([a-f0-9]{32})[ \t]*\r?$/im.exec(read(meta))?.[1] : undefined;
    const unused = [];
    source = readPrefab(read(input), {
      assetName: basename(input, extname(input)), guid, fieldTypes: config.fieldTypes,
      resolvePrefab: prefabs === undefined ? undefined : createPrefabResolver(prefabs),
      onUnusedOverride: reportUnused ? diagnostic => unused.push(diagnostic) : undefined,
    });
    if (unused.length) diagnostics.unusedOverrides = unused;
  }
  const { content, report } = translateArtifact(direction, source, config);
  writeFileSync(output, content, { encoding: 'utf8', flag: 'wx' });
  if (manifestPath) {
    const manifest = buildRestoreBundleManifest(JSON.parse(content), {
      name: basename(input, extname(input)),
      pageName: config.figma?.pageName,
      designFile: basename(output),
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    diagnostics.manifest = manifestPath;
  }
  return { ...report, ...diagnostics, output: resolve(output) };
}

function run(args) {
  const string = { type: 'string' }, bool = { type: 'boolean' };
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    node: string, config: string, viewport: string, prefabs: { ...string, multiple: true }, 'report-unused': bool, bundle: bool, help: bool,
  } });
  if (values.help) return usage;
  const [command, input, output] = positionals;
  if (command === 'list' && positionals.length === 2) {
    allowed(values, ['node'], 'list');
    return listDesignLayers(readDesign(input), values.node);
  }
  if (!Object.hasOwn(dirOf, command) || positionals.length !== 3) throw new Error(usage);
  const config = values.config === undefined ? {} : JSON.parse(read(values.config));
  if (values.viewport !== undefined) {
    const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i.exec(values.viewport);
    if (!m || command !== 'to-figma') throw new Error('use --viewport WIDTHxHEIGHT for to-figma');
    config.viewport = { x: Number(m[1]), y: Number(m[2]) };
  }
  return translateFile(dirOf[command], input, output, {
    config, node: values.node, prefabs: values.prefabs, reportUnused: values['report-unused'], bundle: values.bundle,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = run(process.argv.slice(2));
    console.log(typeof result === 'string' ? result : JSON.stringify({ ok: true, ...result }));
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message, needs: e.needs, faults: e.faults }));
    process.exitCode = 1;
  }
}

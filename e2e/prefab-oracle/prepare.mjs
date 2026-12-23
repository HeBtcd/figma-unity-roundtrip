// node e2e/prefab-oracle/prepare.mjs --source <prefab-dir> --project <NEW-dir>
// Invoke Unity separately: <editor> -batchmode -nographics -quit -projectPath <dir> -executeMethod Oracle.Run
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { createPrefabResolver } from '../../shell/recipes/read-prefab.mjs';

const { values } = parseArgs({ options: {
  source: { type: 'string' }, project: { type: 'string' },
  editor: { type: 'string', default: '2022.3.54f1' },
} });
if (!values.source || !values.project || !/^\d+\.\d+\.\d+[a-z]\d+$/.test(values.editor))
  throw new Error('Expected --source <prefab-dir> --project <new-dir> [--editor 2022.3.54f1]');

const source = realpathSync(values.source);
const destination = resolve(values.project);
const project = join(realpathSync(dirname(destination)), basename(destination));
const rel = relative(source, project);
if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
  throw new Error('Create the isolated project outside the source directory');

const files = [];
function collect(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) collect(path);
    if (!entry.isFile() || !entry.name.endsWith('.prefab')) continue;
    const name = relative(source, path).split(sep).join('/');
    if (/[\r\n\\:]/.test(name)) throw new Error('Invalid asset path ' + name);
    readFileSync(path + '.meta');
    files.push(name);
  }
}
collect(source);
if (!files.length) throw new Error('No prefabs in ' + source);
createPrefabResolver(source); // Reject invalid or duplicate GUIDs before writing.
mkdirSync(project); // Exclusive. Never modify an existing project.
for (const dir of ['Assets/Editor', 'Packages', 'ProjectSettings']) mkdirSync(join(project, dir), { recursive: true });
const dependencies = {
  'com.unity.textmeshpro': '3.0.9', 'com.unity.ugui': '1.0.0',
  ...Object.fromEntries(['imageconversion', 'imgui', 'jsonserialize', 'screencapture', 'ui', 'uielements']
    .map(k => ['com.unity.modules.' + k, '1.0.0'])),
};
writeFileSync(join(project, 'Packages/manifest.json'), JSON.stringify({ dependencies }, null, 2) + '\n');
writeFileSync(join(project, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: ' + values.editor + '\n');
copyFileSync(new URL('./Oracle.cs', import.meta.url), join(project, 'Assets/Editor/Oracle.cs'));
const paths = files.sort().map(name => {
  const path = 'Assets/QATest/' + name;
  mkdirSync(dirname(join(project, path)), { recursive: true });
  for (const ext of ['', '.meta']) copyFileSync(join(source, name + ext), join(project, path + ext));
  return path;
});
writeFileSync(join(project, 'list.txt'), paths.join('\n') + '\n');
console.log(JSON.stringify({ project, assets: paths.length, executeMethod: 'Oracle.Run' }));

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { NODE_BUILDER_BROWSER_PATH } from 'figma-adapter/restore';

// Run the installed adapter's browser builder. The small recording port models
// only writes made by the builder, not Figma layout, font loading or rendering.
export async function build(plan) {
  const sandbox = {};
  runInNewContext(readFileSync(NODE_BUILDER_BROWSER_PATH, 'utf8'), sandbox);
  const notes = [], problems = [], fonts = [];
  const node = type => ({
    type, fills: [], opacity: 1,
    resizeWithoutConstraints(x, y) { this.size = { x, y }; },
  });
  const port = {
    createText: () => node('TEXT'),
    createFrame: () => ({ ...node('FRAME'), children: [], clipsContent: true,
      appendChild(child) { this.children.push(child); } }),
    loadFontAsync: async font => { fonts.push({ ...font }); },
  };
  const builder = sandbox.__figmaCodecBuild(port, { notes, problems });
  const stage = port.createFrame();
  for (const src of plan.sources) {
    const ctx = builder.registerImages(src.imagesB64);
    for (const root of src.roots) await builder.buildNode(root, stage, ctx);
  }
  assert.deepEqual(notes, []);
  assert.deepEqual(problems, []);
  return { nodes: stage.children, fonts };
}

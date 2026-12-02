# render/

`render/figma-render.mjs` deterministically lowers an exported/resolved Figma JSON document into normalized render IR independently of pairing rule tables, Unity assets, and editor state.

## Usage

- Convert a resolved JSON document to normalized IR on stdout:
  ```bash
  node render/figma-render.mjs <resolved.json>
  ```
- Run deterministic normalization selftest:
  ```bash
  node render/figma-render.mjs --selftest
  ```

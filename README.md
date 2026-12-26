# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

Keep a Unity prefab editable after the first Figma import. Map a component to a project prefab, generate the screen once, then sync later design changes into the same objects. A label can inherit its text from Figma while a developer keeps control of its script references.

[Watch the synthetic walkthrough](media/closed-loop/roundtrip-closed-loop.mp4) or [open the GIF](media/closed-loop/roundtrip-closed-loop.gif). It demonstrates editing, binding and repeated sync. The frames come from a test fixture.

## Generate a screen and sync a change

Use Node.js 22.15 or later and Unity 2022.3 or later. Keep the entire checkout together. The [Unity package](unity/package.json) depends on uGUI and TextMesh Pro and calls the Node.js code in the parent directory.

```sh
npm ci --ignore-scripts
npm run check:adapter
node -e "console.log(JSON.stringify({command:'capabilities'}))" | node shell/cli.mjs
```

The last command should report `ok: true`, both translation directions and `halfDuplex: true`. Each request chooses one direction. Exporting a prefab back to a design can lose properties that have no equivalent. Use `plan-export` to inspect loss before exporting.

1. In a test project, add `unity/package.json` as a local package. Make sure Unity can launch Node.js. Import `node_modules/figma-adapter/plugin/manifest.json` as a Figma development plugin.
2. Export the screen frames as a Roundtrip ZIP. Include the component definitions, images and previews referenced by the frames. Open **Window → Figma Unity Roundtrip** and select the ZIP.
3. Enable **Built-in Default** or load the project mapping table. Select a frame and click **Generate Prefab**. Keep the generated assets, their `.meta` files and the document’s Records together. Opening a ZIP alone does not create a prefab.
4. Edit a mapped label in Figma, export the same frame again and run **Sync All**. Verify the label changed and unrelated Unity references remain intact. Repeat with unchanged input and check that no new edits are planned.

## Control which changes land

[Reconciliation](core/reconcile.mjs) uses recorded pairings and field ownership. An explicit project prefab takes priority over automatic generation. With stable component keys and definitions in the ZIP, missing dependencies become shared prefabs under `Components`. Instance changes are recorded as overrides. Returning to the component default can restore inheritance. If a structural edit would leave an ambiguous object reference, the editor stops.

An earlier rule table outranks a later table. Different values at equal priority produce a conflict on that field. A field claimed by the user is neither overwritten nor cleared. [Rule examples](CORE.md) cover document-specific exceptions, nested placement and field mappings. [Tests](core/reconcile.laws.test.mjs) show how conflicts, retractions and repeated sync are handled.

For older exports that omit inserted slot children, see the [slot recovery script](scripts/restore-export-slots.mjs). Use a local Figma copy from the same file and revision.

## Test without a live Figma session

The first command exercises the sync rules without Unity. The editor contract check uses .NET 8. The full suite also needs a pinned [simulator](https://github.com/HeBtcd/unity-editor-simulator) checkout. The fetch command manages `.work/tools/unity-editor-simulator` and can reset that directory. Run it only in a fresh test checkout with `F2U_SIMULATOR_DIR` unset.

```sh
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
npm run check:editor
node e2e/tool-pins.mjs --fetch unity-editor-simulator
npm test
```

The [CLI](shell/cli.mjs) accepts one JSON request on standard input, or newline-delimited requests with `--serve`. `--adapter` or `F2U_ADAPTER` selects a translator. [Tool pins](e2e/tool-pins.mjs) and the [closed-loop test](e2e/closed-loop.test.mjs) describe the headless fixtures. For optional Unity features, install [figma-graph](https://github.com/HeBtcd/figma-graph) for vector graphics or the simulator package for editor gestures. Use [okdiff](https://github.com/HeBtcd/okdiff) separately to compare captured frames.

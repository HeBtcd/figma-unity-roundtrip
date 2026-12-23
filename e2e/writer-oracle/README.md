# Independent writer checks

Run these commands from the repository root with Node.js 22.15 or later and
the repository dependencies installed. Give each run a fresh JSON report path.
The scripts read the input files, work in unique temporary directories and
remove those directories in a `finally` block. Reports may include input
identities, relative paths and error messages. Keep them local.

## Import generated prefabs in Unity

Use an activated Unity Editor 2022.3.54f1, `tar`, and PowerShell 7 (`pwsh`)
on Windows. Unity Package Manager must be able to resolve uGUI 1.0.0 and
TextMesh Pro 3.0.9, including its TMP Essential Resources package. The probe
uses that package's LiberationSans SDF and material, and creates a small Sprite
fixture. No existing Unity project or project assets are required.

```sh
node e2e/writer-oracle/unity.mjs --editor "<Unity executable>" --out probe.json
node e2e/writer-oracle/unity.mjs --editor "<Unity executable>" --design "<export.zip>" --all-frames --out frames.json
```

The first run checks two built-in fixtures. The second adds every FRAME after
resolving the design, including nested frames. Counts include overlapping
subtrees. Supply `--node <id>` repeatedly to select additional layers or use
it alone to restrict the sample. For a control with no instance expansion,
use `--design "<design.json>" --raw`. The default is `--appearance solid`.
Use `--appearance none` to check the geometry and text profile.

The script launches two headless batch Editor processes, prepares the
resources and loads the generated prefabs through AssetDatabase. It compares
file bytes, hierarchy, sibling order, names, active state, RectTransforms,
component owners and references, text, color, alignment, font, material and
Sprite bindings. Unity derives the imported root name from the filename.
The harness checks this separately from the name stored in YAML. Dedicated
cases include a missing Sprite subasset, an unassigned TMP font, disabled
graphics, default white, empty fills and layered alpha multiplication.
No Play mode, font coverage or visual rendering is tested.

## Restore generated designs locally

```sh
node e2e/writer-oracle/design.mjs --source "<prefab directory>" --viewport 1920x1080 --out strict.json
node e2e/writer-oracle/design.mjs --source "<prefab directory>" --viewport 1920x1080 --field-types "<types.json>" --report-unused --adjust --out adjusted.json
```

Choose the parent viewport used for stretched anchors. Nested prefab
references are resolved under the source directory using adjacent metadata.
The optional type map uses the reader's shape, for example
`{"<script-guid>":{"<packed-field>":"int[]"}}`. Supply actual project metadata.
`--report-unused` counts unmatched overrides per file and lets the reader
continue. `--adjust` retries strict writer rejections with minimum dimensions
and text wrapping. The report counts both changes explicitly.

This check serializes each document and uses the installed figma-adapter
resolver, restore CLI and browser node builder. A recording API captures the
builder's writes locally. The script compares them with the original Unity
facts, including an independent anchor calculation, RGBA, visibility, text
and alignment. It never connects to a Figma document. Font availability,
actual layout and host placement of imported top-level frames remain outside
the check.

Both commands fail on mismatches and writer rejections. The design check
also fails if nothing matched. Inspect `readFailed` separately for input
coverage. An unsupported input never counts as a writer match.

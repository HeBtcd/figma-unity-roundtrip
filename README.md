# figma-unity-roundtrip

Node.js ESM reconciliation engine and Unity Editor package (`F2U.Editor`) for deterministic, non-destructive Figma-to-Unity UI and prefab roundtrip synchronization: `apply ∘ μ ∘ κ ∘ (λ × ρ)`.

The repository name describes the source and target. The Unity package and C# namespace use the shorter historical prefix `F2U` (“Figma to Unity”); the roundtrip is still bidirectional because Unity-side edits are represented as target facts and ownership records rather than overwritten blindly.

## Quickstart

```bash
git clone --recursive https://github.com/HeBtcd/figma-unity-roundtrip.git
cd figma-unity-roundtrip
npm --prefix figma-adapter ci
npm test
```

Requirements: Node.js `>=22.15` and .NET 8 SDK for the root tests; Unity 2022.3 or newer for the real Editor host. Rust and ffmpeg/ffprobe are optional and are needed only to regenerate the committed demo video. The C# compile check is engine-free and runs outside Unity; full Unity `AssetDatabase`/UI closed-loop execution is host-gated and is not claimed as CI coverage.

## Input and command surface

Shell documents are normalized Figma JSON files or `.zip` exports produced through `figma-adapter`. A bare `.fig` file is not a shell document; use the adapter translator/plugin first. `unity/Templates/default.zip` is a small deterministic example document, and `unity/Templates/default.json` is its starter rule table.

`shell/cli.mjs` is the single process surface. It reads one JSON request on stdin and writes one JSON answer on stdout. Commands are `status`, `tree`, `fields`, `sync`, `add`, and `preview`.

Example request shape:

```json
{
  "project": "/path/to/UnityProject",
  "work": "/path/to/UnityProject/Library/Roundtrip",
  "docs": ["/path/to/design.zip"],
  "pairs": [[]],
  "records": [],
  "command": "status"
}
```

Pipe it to the CLI and inspect the single JSON answer:

```bash
node shell/cli.mjs --adapter figma-adapter/translator/translator.bundle.mjs < request.json
# {"ok":true,"docs":[{"source":"...design.zip","nodes":17,...}],"kinds":{...}}
```

`sync` returns planned writes (`leaves`), target questions (`needs`), facts, pairs, and faults. `add` returns generated objects and ownership records. `preview` returns the `add` plan plus the writes planned on those new objects. Exact wire shapes are specified in `spec/SPEC.md`.

## Architecture

| Stage | Purpose | Location |
|---|---|---|
| λ frontend lowering | Figma export normalization into `SourceIR` | `frontend/figma/`, `figma-adapter/` |
| ρ target adapter | Unity YAML, scene indexes and object facts into `TargetIR` | `backend/unity/`, parts of `unity/Editor/` |
| κ reconciliation kernel | Domain-free pairing, ownership, precedence, and fault planning | `core/reconcile.mjs`, `core/rows.mjs` |
| μ backend lowering | Value codecs, coordinate transforms, canonical comparison, Inspector field metadata | `shell/mu.mjs`, `backend/unity/value.mjs`, `unity/Editor/` |
| apply | Perform target edits in the Unity host | `unity/Editor/` |
| shell composition | One-shot JSON CLI and stage wiring | `shell/` |
| render utility | Standalone document-to-IR normalizer | `render/` |

Figma strokes on rectangle-like nodes bind to `F2U.FigmaStroke` (`unity/Runtime/Stroke`), a mirror component whose fields carry the Figma field names. It compiles only when the separate [live-graph](https://github.com/HeBtcd/live-graph) package (`com.roundtrip.live-graph`) is installed in the Unity project.

The repository keeps one runtime submodule: `figma-adapter`. `unity-editor-simulator` is pinned test-only infrastructure and `stylus` is pinned media-only infrastructure; the test and demo scripts clone those exact tool revisions into the ignored `.work/tools/` cache on demand, so they are not repository submodules. Root tests do not require Rust.

## Headless closed-loop evidence

![Headless file-backed roundtrip closed loop](media/closed-loop/roundtrip-closed-loop.gif) ([MP4](media/closed-loop/roundtrip-closed-loop.mp4))

`e2e/closed-loop.test.mjs` is a truthful headless substitute for the host-gated Unity UI loop, not a claim that Unity itself ran. It compiles the pinned `unity-editor-simulator` core kernel into `e2e/simulator-driver/`, sends real find/click/release requests through that kernel, and uses only admitted clicks to drive the roundtrip CLI against real Unity YAML in a temporary project. The file-backed editor materializes the `add` plan into a real prefab, applies `sync` leaves to that YAML, performs a Unity-side text edit, creates and binds an unowned rectangle, reapplies sync, and parses the resulting prefab with the repository's own Unity YAML adapter. The gate requires the second and third sync answers to be identical, the post-apply structural digest to remain fixed, the generated and user-bound objects to converge, and one disabled control to be refused by the simulator kernel.

This loop does not execute `AssetDatabase`, a Unity `EditorWindow`, rendering, or a Unity license. It is a regression floor for the portable reconciliation plane; the real Unity host remains a separate host-gated validation target.

The committed walk, frames, pointer projection, media, and manifest live in `media/closed-loop/`. To regenerate them exactly from the current sources, run the reproduction script. It clones the pinned `stylus` revision into `.work/tools/stylus` and builds it with Cargo when needed:

```bash
node e2e/render-demo.mjs
```

The walk and structural digest are deterministic. MP4/GIF bytes can depend on the host ffmpeg codec build, so `media/closed-loop/manifest.json` records the hashes of the committed artifacts rather than treating codec bytes as a cross-platform invariant.

## Verification

```bash
npm test                    # core, SPEC, black-box CLI, simulator closed-loop, adapter, and render tests
npm run test:e2e            # black-box shell CLI and simulator closed-loop tests
npm run check:editor        # compile engine-free C# 9 and replay a wire transcript
npm run check:adapter       # prove the committed adapter bundle matches its sources
npm run check:guards -- origin/main
```

Run `npm --prefix figma-adapter ci` before `npm test` or `npm run check:adapter`; CI uses the adapter lockfile rather than an ad-hoc esbuild install. The simulator closed-loop test also requires the .NET 8 SDK and network access the first time it populates `.work/tools/unity-editor-simulator`.

## Contracts

- [AGENTS.md](AGENTS.md): the five-map architecture, axioms Ax1–Ax10, hard constraints, and guard-boundary rules.
- [spec/SPEC.md](spec/SPEC.md): row semantics, request/response wire shapes, pairing, ownership, and synchronization behavior.
- [figma-adapter/README.md](figma-adapter/README.md): adapter plugin, translator, restore commands, and live-host requirements.

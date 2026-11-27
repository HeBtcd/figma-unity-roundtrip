# render IR reference

`render/` is a deterministic document-to-IR-to-UIToolkit pipeline. It is independent of the pairing kernel: it does not read rule tables, Unity assets, or live editor state. `render/figma-render.mjs` reads a resolved/exported JSON document and emits normalized IR; `render/ir-to-uitk.mjs` reads that IR and emits C# source for a static UIToolkit builder.

## Deterministic reproduction contract

`figma-render.mjs` exports `renderDocument`, `fixture`, `stable`, `stringify`, and `fix`. `stable` recursively sorts object keys and drops undefined properties; arrays keep order. `fix` rounds every finite IR number to 1e-6 and normalizes negative zero. `stringify` serializes the stabilized object with two-space JSON plus a trailing newline. The `--selftest` mode renders the embedded fixture twice, requires byte-identical output, checks representative node and unsupported-feature coverage, and prints a sha256 prefix. The module contains no clock or random input; output ordering comes from document traversal, explicit sorts, or input order.

`ir-to-uitk.mjs` has a second numeric contract: `f4` rounds emitted C# numeric literals to 1e-4, appends `f`, and normalizes negative zero. Its selftest transpiles two independently stringified fixture IRs and requires byte-identical C#.

## Input shape and traversal

`renderDocument(docJson,nodeId)` accepts three shapes: an object with `pages`, a REST-like object with `document.children`, or one bare node. If `nodeId` is supplied the index is built across pages/document/root and that single node becomes the only root. Otherwise internal pages (`internalOnly` or id `0:dependencies`) are skipped and each top-level page child becomes a root in document order.

Traversal is preorder. Every entry receives `id`, `type`, `name`, `parent`, `depth`, preorder `order`, sibling index, local visibility/opacity, effective visibility/opacity, local transform, composed world transform, a rect derived from local translation plus size, four corner radii, and an `ops` array. The IR header is `ir:"figma-render/1"`; `order` is the literal string `document-preorder (figma z-order: earlier entry paints first)`. `nodeTypeCounts` counts entries by type. Ancestor visibility multiplies into `effectiveVisible` and opacity multiplies into `effectiveOpacity`; the entry retains its own local values too.

Figma affine transforms use the six matrix members `m00,m01,m02,m10,m11,m12`; missing/nonfinite members default to identity. Root transforms are used as supplied when present, while child transforms are normalized and composed by matrix multiplication. Rect x/y are the local translation components, not recomputed world coordinates.

## Normalized paint, shape, text, and instance model

Visible fill paints are emitted in input order, followed by visible strokes. Solid paints become `{kind:"solid",color}`; image paints become `{kind:"image",hash,scaleMode,transform}`; linear/radial/angular gradients become `gradient-*` with stops sorted by position then color hex. Blend modes outside `NORMAL` and `PASS_THROUGH`, unknown paint types, malformed paints, and missing image hashes become explicit `{op:"unsupported",reason}` entries and per-node `unsupported` warnings. There is no nearest-color approximation.

Shapes are deliberately small: ellipse, line, text, vector path, or rect by default. Vector paths come from `fillGeometry` and keep winding strings. Strokes carry weight, align, join, and optional dash data in the IR even when a later consumer cannot render them. Frame-like container types clip by default unless `clipsContent` is false or `frameMaskDisabled` is true; clipping is represented as `{clip:{shape:"rect"}}`. Effects are copied onto the entry, with unknown effect types additionally warned. Mask nodes produce warnings rather than compositing semantics.

Text entries contain characters, font family/style/postscript, size, horizontal/vertical alignment, autoresize, optional letter/line metrics, case/decoration, and normalized style runs. Runs come either from `styledTextSegments` or from `textData.characterStyleIDs` plus `styleOverrideTable`, coalescing adjacent equal style ids and sorting by start/end. Text escaping or TMP conversion is not done here; this IR preserves render information.

Instance expansion is bounded at depth 16 and cycle-guarded. An instance's `componentId` resolves through the document-wide node index; a component set currently selects its first component/symbol child and records an `instance-variant` warning. Master children are cloned beneath pseudo ids of the form `<instanceId>;<sourceId>`, and entries expose the source member id as `instanceMember`. `symbolData.symbolOverrides` are matched by member name and object-merged; unmatched overrides become `#override` pseudo nodes and warnings. Unresolved masters, cycles, empty variants, and excessive depth are all explicit warnings.

## `figma-render.mjs` CLI

`node render/figma-render.mjs <doc.json> [nodeId]` reads UTF-8 JSON, strips one BOM if present, renders the whole document or selected node, and writes stabilized IR to stdout. `node render/figma-render.mjs --selftest` runs the deterministic fixture check. The Unity editor calls this script through `Kernel.RenderIr` for `SketchView` previews, but that process integration is outside this directory.

## IR-to-UIToolkit mapping

`transpile(ir)` emits `namespace F2U.Render` containing `public static class FigmaRender` and `public static VisualElement Build()`. Every IR entry becomes one absolutely positioned `VisualElement`, except text entries which become `Label`s. Parentage is reconstructed from IR parent ids; the first root variable is returned. Rect fields map directly to `left`, `top`, `width`, and `height`; local opacity maps to `style.opacity`; local invisible nodes map to `display=None`; clip maps to `overflow=Hidden`.

Rigid transforms are decomposed only when the matrix has the supported symmetry (`m01 + m10` and `m00 - m11` within 1e-6); scale and rotation are then emitted with origin at the top-left. Non-rigid/shear transforms are not approximated: the generated element receives a `PaintStub` callback containing the transform payload.

The first solid fill on a rect/ellipse becomes `backgroundColor`; a solid fill on text becomes foreground `color`. The first solid rect/ellipse stroke becomes uniform border width/color, with non-inside alignment and dash patterns marked unsupported. Ellipses use 50% corner radii; otherwise the four IR radii map to border radii. Image fills call `BindImage(element,hash)`; fonts call `BindFont`; styled runs call `BindTextRuns`. Gradients, extra paint layers, non-rect shapes, image strokes, effects, masks, unsupported IR ops, rich text details, letter/line spacing, case/decoration, and unexpanded instances are emitted as `// UNSUPPORTED:` comments and/or `PaintStub` callbacks. The generated stub methods are intentional empty hooks to replace or implement in a partial class.

`node render/ir-to-uitk.mjs <ir.json>` writes this C# to stdout; `--selftest` checks deterministic output and required builder/stub markers. The transpiler does not execute the generated UIToolkit code or validate that referenced image hashes/fonts exist.

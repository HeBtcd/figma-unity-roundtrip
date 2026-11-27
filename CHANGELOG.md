# Changelog

All notable changes to this project will be documented in this file.

## [0.2.0] - 2026-11-27

Initial open-source umbrella release of **figma-unity-roundtrip**.

### Added
- **Table-driven Node ESM kernel (`core/`)**: Ingests plugin-exported Figma `.zip` archives, resolves Unity YAML and nested Prefab `GlobalObjectId`s, evaluates layered JSON rule tables, and plans deterministic generation and multi-pass sync operations.
- **Field-domain encapsulation (`placement` / `content` / `structure`)**: Keeps source-owned Unity Prefab internals protected during type-level fallback while allowing outer placement and content slots (such as `textData.characters`) to sync cleanly.
- **Unity Editor UPM package (`unity/`, `com.roundtrip`)**: Four-column Roundtrip window (**Window → Roundtrip**) with Figma tree/sketch preview, property binding, Unity inspector, prefab preview, Undo-safe rule editing, deterministic prefab generation, and `PropertyModification`-based in-place sync for Unity 2022.3+ (uGUI & TextMeshPro).
- **Bundled demo & templates (`unity/Templates/`)**: Ready-to-run `default.zip` sample and `default.json` rule table seeded automatically on first launch.
- **Figma Desktop export plugin & translator (`figma-adapter/`, submodule)**: Offline **Roundtrip Export** plugin (`plugin/manifest.json`) and unified `.fig`/design JSON translator bundle (`translator/translator.bundle.mjs`).
- **Deterministic render pipeline (`render/`)**: Byte-deterministic Figma-to-IR renderer (`figma-render.mjs`) and IR-to-UIToolkit C# transpiler (`ir-to-uitk.mjs`).
- **Technical specification (`spec/SPEC.md`)**: Public architecture, invariant, and data-contract reference.
- **Companion submodules (`.gitmodules`)**: Pins `figma-headless/`, `figma-layers-uitk/`, `live-graph/`, `okdiff/`, `pantograph/`, `simulator/`, and `tsx2y/` in the umbrella repository.

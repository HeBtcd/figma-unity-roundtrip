# Contributing

Thanks for your interest in **figma-unity-roundtrip**!

## Prerequisites

- **Node.js 22+** (for `core/`, `figma-adapter/`, `render/`, and the test suite)
- **Unity 2022.3+** with `com.unity.ugui` and `com.unity.textmeshpro` (for changes under `unity/`)

## Running Tests

```bash
npm test
```

All Node kernel, translator, and deterministic render self-tests must pass before opening a pull request. If you modify C# files under `unity/`, verify clean compilation in Unity 2022.3+ as well.

## Guidelines

- **Keep `core/` project-agnostic**: Do not hardcode project component GUIDs or property whitelists in `core/`; mappings belong in JSON rule tables.
- **Preserve determinism in `render/`**: Identical input JSON must produce byte-identical IR and C# output (no clocks, randomness, or filesystem-order dependence).
- **Update contracts with code**: If a change alters rule-table format, identity rules, or kernel/editor RPC contracts, update [spec/SPEC.md](spec/SPEC.md) in the same PR.
- **Keep PRs focused**: One logical fix or feature per pull request, with regression tests covering bug fixes.

## Reporting Issues

Use the [bug report](.github/ISSUE_TEMPLATE/bug_report.md) or [feature request](.github/ISSUE_TEMPLATE/feature_request.md) templates and include your Unity version, Node.js version, OS, and minimal reproduction steps.

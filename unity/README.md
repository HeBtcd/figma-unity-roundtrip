# unity/

Unity package `com.roundtrip` (Unity 2022.3, dependencies `com.unity.ugui` and `com.unity.textmeshpro`).

## Contents

- `Editor/`: `F2U.Editor` assembly — `Workspace.cs`, `Model.cs`, `Kernel.cs`, `Land.cs`, `Apply.cs`, `Saving.cs`, `SketchView.cs`, `RoundtripActions.cs`, `RoundtripWindow.cs`, `RoundtripCompanion.cs`, `StandardCompanions.cs`, `RoundtripSettings.cs`, `EditorFold.cs`, `EditorState.cs`, `Journal.cs`, `TextCache.cs`, `Gids.cs`, `Json.cs`, and `UI/` panels.
- `Templates/`: default mapping rule table (`default.json`) and prefab seed (`Box.prefab`).
- `Check~/`: engine-free C# 9.0 project (`F2UCheck.csproj`, `Program.cs`) replaying kernel wire transcripts through `Json.cs` and `Kernel.cs`.

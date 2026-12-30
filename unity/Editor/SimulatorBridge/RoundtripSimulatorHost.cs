using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using HeBtcd.EditorSimulator;
using HeBtcd.EditorSimulator.Core;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U.SimulatorBridge
{
    [InitializeOnLoad]
    public static class RoundtripSimulatorHost
    {
        sealed class RootFactToken
        {
            public RoundtripWindow Window { get; }
            public RootFactToken(RoundtripWindow window) { Window = window; }
        }

        sealed class RoundtripDataReader : IElementDataReader
        {
            readonly RoundtripWindow _window;

            public RoundtripDataReader(RoundtripWindow window)
            {
                _window = window;
            }

            public JsonValue ReadUserData(object userData)
            {
                if (userData is RootFactToken rootToken && rootToken.Window != null)
                {
                    var w = rootToken.Window;
                    var tp = w.TreePane;
                    return new JsonObjectBuilder()
                        .Set("busy", w.state.AnyBusy)
                        .Set("blockingBusy", w.state.BlockingBusy)
                        .Set("validationPending", w.ValidationPending)
                        .Set("validationQueued", w.ValidationQueued)
                        .Set("undone", _undone)
                        .Set("validationGate", _waiting == null ? 0 : _step)
                        .Set("excludedCount", w.ExcludedCount)
                        .Set("writeTarget", w.WriteTarget ?? string.Empty)
                        .Set("previewBusy", w.state.IsBusy(BusyDomain.Preview))
                        .Set("busyLabel", w.state.BusyLabel ?? string.Empty)
                        .Set("doc", w.CurrentDocPath ?? string.Empty)
                        .Set("totalCount", tp != null ? tp.TotalCount : 0)
                        .Set("shownCount", tp != null ? tp.ShownCount : 0)
                        .Set("selectedCount", tp != null ? tp.SelectedCount : 0)
                        .Set("error", w.CurrentError ?? string.Empty)
                        .Set("previewError", w.PreviewError ?? string.Empty)
                        .Set("lastCompletedDetail", w.LastCompletedDetail ?? string.Empty)
                        .Set("pendingRuleFiles", EditorState.PendingRuleFileCount())
                        .Build();
                }

                var treePane = _window?.TreePane;
                if (treePane != null && treePane.TryGetRowNode(userData, out var node))
                {
                    var b = new JsonObjectBuilder()
                        .Set("id", node.id ?? string.Empty)
                        .Set("name", node.name ?? string.Empty)
                        .Set("type", node.type ?? string.Empty)
                        .Set("state", node.state ?? string.Empty)
                        .Set("parent", node.parent ?? string.Empty)
                        .Set("correspondence", node.corrKind ?? string.Empty)
                        .Set("validationPending", node.validationPending)
                        .Set("unity", node.unity != null ? JsonValue.FromString(node.unity) : JsonValue.Null)
                        .Set("skip", node.skip != null ? JsonValue.FromString(node.skip) : JsonValue.Null)
                        .Set("pass", node.pass != null ? JsonValue.FromString(node.pass) : JsonValue.Null)
                        .Set("faultCount", node.faultCount)
                        .Set("canGenerate", FigmaTreePane.CanGenerateNode(node))
                        .Set("writablePair", node.pair != null && treePane.IsWritableRow(node.pair))
                        .Set("depth", node.depth)
                        .Set("selected", treePane.IsSelected(node.id));
                    return b.Build();
                }

                return null;
            }

            public IReadOnlyList<string> ReadCarried(VisualElement element)
            {
                if (element == null) return null;
                return RoundtripWindow.dragPayloads.TryGetValue(element, out var fn) ? fn?.Invoke() : null;
            }
        }

        static RoundtripWindow _attachedWindow;
        static EditorSimulatorSession _session;
        static FileChannel _channel;
        static string _channelDir;
        static bool _lifecycleHooked;
        static TaskCompletionSource<bool> _waiting;
        static int _step;
        static bool _undone;
        static void ObserveHistory(in UndoRedoInfo info) => _undone = !info.isRedo;

        static Task PauseValidation()
        {
            if (_waiting != null) throw new InvalidOperationException("Validation step already pending");
            _step++;
            _waiting = new TaskCompletionSource<bool>();
            return _waiting.Task;
        }

        static RoundtripSimulatorHost()
        {
            HookLifecycle();
            var envChannel = Environment.GetEnvironmentVariable("F2U_SIMULATOR_CHANNEL_DIR");
            var cliChannel = ReadCliArg("-f2uSimChannel");
            var dir = !string.IsNullOrWhiteSpace(cliChannel) ? cliChannel : envChannel;
            if (!string.IsNullOrWhiteSpace(dir))
            {
                EditorApplication.delayCall += () => StartWithConfig(dir);
            }
        }

        public static void StartFromCommandLine()
        {
            var dir = ReadCliArg("-f2uSimChannel") ?? Environment.GetEnvironmentVariable("F2U_SIMULATOR_CHANNEL_DIR");
            StartWithConfig(string.IsNullOrWhiteSpace(dir) ? null : dir);
        }

        static void StartWithConfig(string channelDir)
        {
            HookLifecycle();
            var rulesArg = ReadCliArg("-f2uSimRules") ?? Environment.GetEnvironmentVariable("F2U_SIMULATOR_RULES");
            if (!string.IsNullOrWhiteSpace(rulesArg))
            {
                var rules = rulesArg
                    .Split(new[] { ';', '|' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(s => s.Trim())
                    .Where(s => s.Length > 0)
                    .ToList();
                if (rules.Count > 0) RoundtripSettings.SetTables(rules);
            }

            var window = Resources.FindObjectsOfTypeAll<RoundtripWindow>().FirstOrDefault()
                ?? EditorWindow.GetWindow<RoundtripWindow>();
            window.titleContent = new GUIContent("Figma Unity Roundtrip");

            var rectArg = ReadCliArg("-f2uSimRect") ?? Environment.GetEnvironmentVariable("F2U_SIMULATOR_WINDOW_RECT");
            if (TryParseRect(rectArg, out var rect))
                window.position = rect;

            window.Show();
            window.Focus();
            Attach(window, channelDir);

            var docArg = ReadCliArg("-f2uSimDoc") ?? Environment.GetEnvironmentVariable("F2U_SIMULATOR_DOC");
            if (!string.IsNullOrWhiteSpace(docArg))
            {
                var resolvedDoc = Path.IsPathRooted(docArg)
                    ? Path.GetFullPath(docArg)
                    : Path.GetFullPath(Path.Combine(Kernel.ProjectRoot, docArg));
                EditorApplication.delayCall += () =>
                {
                    if (window == null) return;
                    EnsureRootToken();
                    if (!RoundtripSettings.SamePath(window.CurrentDocPath, resolvedDoc))
                        window.OpenDocFromOp(resolvedDoc);
                };
            }
        }

        static void Attach(RoundtripWindow window, string channelDir)
        {
            var fullDir = string.IsNullOrWhiteSpace(channelDir)
                ? FileChannel.ProjectDirectory("roundtrip")
                : Path.GetFullPath(channelDir);
            if (_attachedWindow == window && _channel != null && string.Equals(_channelDir, fullDir, StringComparison.OrdinalIgnoreCase))
            {
                EnsureRootToken();
                return;
            }

            DisposeChannel();
            _attachedWindow = window;
            if (Application.isBatchMode && ReadCliArg("-f2uVerify") == "step")
            {
                _undone = false;
                Undo.undoRedoEvent += ObserveHistory;
                window.BeforeValidationCommit = PauseValidation;
            }
            _channelDir = fullDir;
            _session = new EditorSimulatorSession(window, new RoundtripDataReader(window));
            EnsureRootToken();
            _channel = string.IsNullOrWhiteSpace(channelDir)
                ? FileChannel.ForProject(_session, "roundtrip")
                : new FileChannel(_session, fullDir);
            _channel.Start();
        }

        static void HookLifecycle()
        {
            if (_lifecycleHooked) return;
            _lifecycleHooked = true;
            EditorApplication.update += EnsureRootToken;
            AssemblyReloadEvents.beforeAssemblyReload += DisposeChannel;
            EditorApplication.quitting += DisposeChannel;
        }

        static void EnsureRootToken()
        {
            if (_attachedWindow == null) return;
            if (_attachedWindow.BeforeValidationCommit != null && File.Exists(Path.Combine(_channelDir, "stop-verification")))
            {
                DisposeChannel();
                EditorApplication.Exit(0);
                return;
            }
            if (_waiting != null && File.Exists(Path.Combine(_channelDir, "release-" + _step)))
            {
                var ready = _waiting;
                _waiting = null;
                ready.TrySetResult(true);
            }
            var root = _attachedWindow.rootVisualElement;
            if (root != null && !(root.userData is RootFactToken))
                root.userData = new RootFactToken(_attachedWindow);
        }

        static void DisposeChannel()
        {
            Undo.undoRedoEvent -= ObserveHistory;
            if (_attachedWindow != null) _attachedWindow.BeforeValidationCommit = null;
            _waiting?.TrySetCanceled();
            _waiting = null;
            if (_channel != null)
            {
                _channel.Dispose();
                _channel = null;
            }
            _session = null;
            _attachedWindow = null;
            _channelDir = null;
        }

        static string ReadCliArg(string flag)
        {
            var args = Environment.GetCommandLineArgs();
            for (var i = 0; i + 1 < args.Length; i++)
            {
                if (string.Equals(args[i], flag, StringComparison.Ordinal))
                    return args[i + 1];
            }
            return null;
        }

        static bool TryParseRect(string raw, out Rect rect)
        {
            rect = default;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            var parts = raw.Split(',');
            if (parts.Length != 4) return false;
            if (!float.TryParse(parts[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var x)
                || !float.TryParse(parts[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var y)
                || !float.TryParse(parts[2].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var w)
                || !float.TryParse(parts[3].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var h))
                return false;
            if (w <= 0f || h <= 0f) return false;
            rect = new Rect(x, y, w, h);
            return true;
        }
    }
}

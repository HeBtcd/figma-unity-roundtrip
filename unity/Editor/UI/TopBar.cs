using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    sealed class TopBar
    {
        public readonly Toolbar Root;
        readonly ToolbarMenu docMenu;
        readonly ToolbarButton closeDocBtn;
        readonly ToolbarButton chainBox;
        readonly Image busySpin;
        readonly Label busyLabel;
        readonly ToolbarButton errorBtn;
        readonly ToolbarButton saveBtn;
        readonly ToolbarButton discardBtn;
        readonly ToolbarButton generateBtn;
        readonly ToolbarButton syncBtn;
        readonly ToolbarToggle rightPaneToggle;
        readonly ToolbarButton pathsBtn;

        public event Action OpenDocRequested;
        public event Action OpenDefaultDocRequested;
        public event Action<string> OpenRecentRequested;
        public event Action ClearRecentRequested;
        public event Action CloseDocRequested;
        public event Action<Vector2> RulesRequested;
        public event Action SaveRequested;
        public event Action DiscardRequested;
        public event Action GenerateRequested;
        public event Action SyncRequested;
        public event Action<bool> RightPaneToggled;
        public event Action<Vector2> PathsRequested;

        IVisualElementScheduledItem spinSchedule;
        int spinFrame;
        string lastDocMenuKey;
        string lastChainKey;
        string currentError;

        public TopBar()
        {
            Root = new Toolbar { name = "f2u-topbar" };
            Root.AddToClassList("f2u-topbar");

            docMenu = new ToolbarMenu { name = "f2u-top-doc", tooltip = "Open" };
            docMenu.Add(NativeUi.Icon("FolderOpened Icon"));
            Root.Add(docMenu);

            closeDocBtn = new ToolbarButton(() => CloseDocRequested?.Invoke()) { name = "f2u-top-close", tooltip = "Close" };
            closeDocBtn.Add(EditorIcons.Create(EditorIconKind.Remove, NativeUi.IconSize));
            closeDocBtn.style.display = DisplayStyle.None;
            Root.Add(closeDocBtn);

            chainBox = new ToolbarButton(() =>
                RulesRequested?.Invoke(new Vector2(chainBox.worldBound.xMin, chainBox.worldBound.yMax)))
            {
                name = "f2u-top-rules",
                tooltip = "Rules",
            };
            chainBox.AddToClassList("f2u-topbar-chain");
            chainBox.style.flexGrow = 0f;
            Root.Add(chainBox);

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.AddToClassList("f2u-topbar-spacer");
            Root.Add(spacer);

            busySpin = NativeUi.Icon("WaitSpin00");
            busySpin.name = "f2u-top-busy-spin";
            busySpin.style.display = DisplayStyle.None;
            Root.Add(busySpin);

            busyLabel = new Label { name = "f2u-top-busy-label", pickingMode = PickingMode.Ignore };
            busyLabel.AddToClassList("f2u-muted");
            busyLabel.style.display = DisplayStyle.None;
            Root.Add(busyLabel);

            Root.RegisterCallback<DetachFromPanelEvent>(_ => spinSchedule?.Pause());

            errorBtn = new ToolbarButton(() =>
            {
                if (!string.IsNullOrEmpty(currentError))
                    EditorGUIUtility.systemCopyBuffer = currentError;
            })
            {
                name = "f2u-top-error",
            };
            errorBtn.Add(NativeUi.Icon("console.erroricon.sml"));
            errorBtn.style.display = DisplayStyle.None;
            Root.Add(errorBtn);

            var mod = NativeUi.ModKey;

            saveBtn = new ToolbarButton(() => SaveRequested?.Invoke())
            {
                name = "f2u-top-save",
                tooltip = NativeUi.Tip("Save", $"{mod}+S"),
            };
            saveBtn.Add(NativeUi.Icon("SaveAs"));
            Root.Add(saveBtn);

            discardBtn = new ToolbarButton(() => DiscardRequested?.Invoke()) { name = "f2u-top-discard", tooltip = "Discard" };
            discardBtn.Add(EditorIcons.Create(EditorIconKind.Discard, NativeUi.IconSize));
            discardBtn.style.display = DisplayStyle.None;
            Root.Add(discardBtn);

            generateBtn = new ToolbarButton(() => GenerateRequested?.Invoke())
            {
                name = "f2u-top-generate",
                tooltip = NativeUi.Tip("Generate Prefab", $"{mod}+G"),
            };
            generateBtn.Add(EditorIcons.Create(EditorIconKind.Generate, NativeUi.IconSize));
            Root.Add(generateBtn);

            syncBtn = new ToolbarButton(() => SyncRequested?.Invoke())
            {
                name = "f2u-top-sync",
                tooltip = NativeUi.Tip("Sync", $"{mod}+R"),
            };
            syncBtn.Add(NativeUi.Icon("Refresh"));
            Root.Add(syncBtn);

            rightPaneToggle = new ToolbarToggle
            {
                name = "f2u-top-right-toggle",
                value = true,
                tooltip = NativeUi.Tip("Target & Preview", $"{mod}+\\"),
            };
            rightPaneToggle.Add(EditorIcons.Create(EditorIconKind.RightPane, NativeUi.IconSize));
            rightPaneToggle.RegisterValueChangedCallback(e => RightPaneToggled?.Invoke(e.newValue));
            Root.Add(rightPaneToggle);

            pathsBtn = new ToolbarButton(() =>
                PathsRequested?.Invoke(new Vector2(pathsBtn.worldBound.xMax, pathsBtn.worldBound.yMax)))
            {
                name = "f2u-top-paths",
                tooltip = "Paths",
            };
            pathsBtn.Add(NativeUi.Icon("_Popup"));
            Root.Add(pathsBtn);
        }

        public void SetRightPaneVisible(bool visible) => rightPaneToggle.SetValueWithoutNotify(visible);

        public void Refresh(Workspace w, Doc activeDoc, bool canGenerate, bool busy, string busyText = null)
        {
            var curPath = w?.CurrentDoc;
            var hasDoc = !string.IsNullOrEmpty(curPath);

            docMenu.text = hasDoc ? (activeDoc != null && !string.IsNullOrEmpty(activeDoc.name) ? activeDoc.name : Path.GetFileNameWithoutExtension(curPath)) : "";
            docMenu.tooltip = hasDoc ? curPath : "Open";

            var defPath = RoundtripSettings.DefaultDocPath;
            var hasDefaultFile = !string.IsNullOrEmpty(defPath) && File.Exists(defPath);
            var isDefaultCurrent = hasDoc && RoundtripSettings.SamePath(curPath, defPath);
            var validRecents = new List<string>();
            if (w != null && w.recentDocs.Count > 0)
            {
                foreach (var rp in w.recentDocs)
                {
                    if (string.IsNullOrEmpty(rp) || RoundtripSettings.SamePath(rp, defPath)) continue;
                    var abs = Path.IsPathRooted(rp) ? rp : Path.GetFullPath(rp);
                    if (!File.Exists(abs)) continue;
                    validRecents.Add(rp);
                }
            }
            var recentSig = validRecents.Count > 0 ? string.Join("|", validRecents) : "";
            var docMenuKey = (curPath ?? "") + "\v" + (defPath ?? "") + "\v" + hasDefaultFile + "\v" + recentSig;
            if (!string.Equals(docMenuKey, lastDocMenuKey, StringComparison.Ordinal))
            {
                lastDocMenuKey = docMenuKey;
                var items = docMenu.menu.MenuItems();
                items.Clear();
                items.Insert(0, new DropdownMenuAction("Open...", _ => OpenDocRequested?.Invoke(), _ => DropdownMenuAction.Status.Normal));
                items.Insert(items.Count, new DropdownMenuAction(
                    "Default",
                    _ => OpenDefaultDocRequested?.Invoke(),
                    _ => !hasDefaultFile ? DropdownMenuAction.Status.Disabled
                        : isDefaultCurrent ? DropdownMenuAction.Status.Checked
                        : DropdownMenuAction.Status.Normal));
                if (validRecents.Count > 0)
                {
                    items.Insert(items.Count, new DropdownMenuSeparator(""));
                    foreach (var captured in validRecents)
                    {
                        var isCurrent = hasDoc && RoundtripSettings.SamePath(curPath, captured);
                        items.Insert(items.Count, new DropdownMenuAction(
                            Path.GetFileNameWithoutExtension(captured),
                            _ => OpenRecentRequested?.Invoke(captured),
                            _ => isCurrent ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
                    }
                    items.Insert(items.Count, new DropdownMenuSeparator(""));
                    items.Insert(items.Count, new DropdownMenuAction(
                        "Clear Recent",
                        _ => ClearRecentRequested?.Invoke(),
                        _ => DropdownMenuAction.Status.Normal));
                }
                if (hasDoc)
                {
                    items.Insert(items.Count, new DropdownMenuSeparator(""));
                    items.Insert(items.Count, new DropdownMenuAction("Close", _ => CloseDocRequested?.Invoke(), _ => DropdownMenuAction.Status.Normal));
                }
            }

            closeDocBtn.style.display = hasDoc ? DisplayStyle.Flex : DisplayStyle.None;
            closeDocBtn.SetEnabled(hasDoc && !busy);

            var crumbs = new List<(string path, bool isWrite, bool dirty)>();
            var chainSb = new System.Text.StringBuilder(hasDoc && w != null ? "D|" : "N|");
            if (hasDoc && w != null)
            {
                foreach (var path in w.RuleChainDisplay())
                {
                    var isWrite = w.IsWriteTarget(path);
                    var dirty = w.ContentOf(path) != null;
                    crumbs.Add((path, isWrite, dirty));
                    chainSb.Append(path).Append(isWrite ? ":W" : ":R").Append(dirty ? "*|" : "|");
                }
            }
            else
            {
                if (RoundtripSettings.On(RoundtripSettings.BuiltinDefaultId))
                {
                    crumbs.Add((RoundtripSettings.BuiltinDefaultId, false, false));
                    chainSb.Append(RoundtripSettings.BuiltinDefaultId).Append('|');
                }
                foreach (var path in RoundtripSettings.Rules)
                    if (!RoundtripSettings.IsBuiltinDefault(path) && RoundtripSettings.On(path))
                    {
                        crumbs.Add((path, false, false));
                        chainSb.Append(path).Append('|');
                    }
            }
            var chainKey = chainSb.ToString();
            if (!string.Equals(chainKey, lastChainKey, StringComparison.Ordinal))
            {
                lastChainKey = chainKey;
                chainBox.Clear();
                var chainIcon = NativeUi.Icon("FilterByType", 0.85f);
                chainIcon.style.marginRight = 3f;
                chainBox.Add(chainIcon);

                var tipLines = new List<string>(crumbs.Count + 1) { "Rules" };
                for (var i = 0; i < crumbs.Count; i++)
                {
                    if (i > 0)
                    {
                        var sep = new Label("›") { pickingMode = PickingMode.Ignore };
                        sep.AddToClassList("f2u-crumb-sep");
                        chainBox.Add(sep);
                    }
                    var (path, isWrite, dirty) = crumbs[i];
                    var isBuiltin = RoundtripSettings.IsBuiltinDefault(path);
                    var displayName = isBuiltin ? RoundtripSettings.BuiltinDefaultLabel : Path.GetFileNameWithoutExtension(path);
                    var rawPath = isBuiltin ? RoundtripSettings.BuiltinDefaultPath : path;
                    var crumb = new Label(displayName + (dirty ? "*" : "")) { pickingMode = PickingMode.Ignore };
                    crumb.AddToClassList("f2u-crumb");
                    crumb.AddToClassList(isWrite ? "f2u-crumb--write" : "f2u-crumb--ro");
                    if (isBuiltin || !isWrite) crumb.style.flexShrink = 0f;
                    chainBox.Add(crumb);
                    var tag = isWrite ? "writable" : "read-only";
                    tipLines.Add($"{i + 1}. {displayName}{(dirty ? " *" : "")} ({tag})  {rawPath}");
                }
                chainBox.tooltip = string.Join("\n", tipLines);
            }

            var pendingCount = EditorState.PendingRuleFileCount();
            var hasPending = pendingCount > 0;
            docMenu.SetEnabled(!busy);
            chainBox.SetEnabled(!busy);
            pathsBtn.SetEnabled(!busy);
            saveBtn.SetEnabled(hasPending && !busy);
            saveBtn.EnableInClassList("f2u-tool-btn--dirty", hasPending);
            saveBtn.tooltip = hasPending
                ? NativeUi.Tip($"Save ({pendingCount})", $"{NativeUi.ModKey}+S")
                : NativeUi.Tip("Save", $"{NativeUi.ModKey}+S");
            discardBtn.style.display = hasPending ? DisplayStyle.Flex : DisplayStyle.None;
            discardBtn.SetEnabled(hasPending && !busy);
            generateBtn.SetEnabled(hasDoc && canGenerate && !busy);
            syncBtn.SetEnabled(hasDoc && !busy);

            SetBusy(busy, busyText);
        }

        public void SetError(string rawError)
        {
            currentError = rawError;
            var has = !string.IsNullOrEmpty(rawError);
            errorBtn.style.display = has ? DisplayStyle.Flex : DisplayStyle.None;
            errorBtn.tooltip = has ? "Error (click to copy):\n" + rawError : null;
        }

        void SetBusy(bool busy, string busyText)
        {
            busySpin.style.display = busy ? DisplayStyle.Flex : DisplayStyle.None;
            var showLabel = busy && !string.IsNullOrEmpty(busyText);
            busyLabel.text = showLabel ? busyText : null;
            busyLabel.style.display = showLabel ? DisplayStyle.Flex : DisplayStyle.None;
            if (busy)
            {
                spinSchedule ??= Root.schedule.Execute(() =>
                {
                    busySpin.image = EditorGUIUtility.IconContent($"WaitSpin{spinFrame++ % 12:00}").image;
                }).Every(80);
                spinSchedule.Resume();
            }
            else
            {
                spinSchedule?.Pause();
            }
        }
    }
}

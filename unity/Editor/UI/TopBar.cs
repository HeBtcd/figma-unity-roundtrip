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
        public readonly Toolbar Status;
        readonly Label context;
        readonly ToolbarButton result;
        readonly ToolbarButton closeResult;
        readonly Label saveLabel;
        readonly Label generateLabel;
        readonly Label syncLabel;
        readonly Label exportLabel;
        readonly ToolbarToggle dirF2uToggle;
        readonly ToolbarToggle dirU2fToggle;
        readonly ToolbarButton exportBtn;
        bool reverseMode;
        UnityEngine.Object resultObject;
        string resultText, resultDetail;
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
        public event Action<Vector2> DiscardRequested;
        public event Action GenerateRequested;
        public event Action SyncRequested;
        public event Action<Vector2> ExportRequested;
        public event Action<bool> DirectionChanged;
        public event Action<bool> RightPaneToggled;

        public bool IsReverseMode => reverseMode;

        public void SetDirection(bool reverse, bool notify = false)
        {
            if (reverseMode == reverse)
            {
                dirF2uToggle?.SetValueWithoutNotify(!reverse);
                dirU2fToggle?.SetValueWithoutNotify(reverse);
                return;
            }
            reverseMode = reverse;
            dirF2uToggle?.SetValueWithoutNotify(!reverse);
            dirU2fToggle?.SetValueWithoutNotify(reverse);
            if (notify) DirectionChanged?.Invoke(reverse);
        }
        public event Action<Vector2> PathsRequested;
        public event Action<Vector2, string, string, UnityEngine.Object> ResultRequested;

        IVisualElementScheduledItem spinSchedule;
        int spinFrame;
        string lastDocMenuKey;
        string lastChainKey;
        string writeHint;
        string currentError;

        public TopBar()
        {
            Root = new Toolbar { name = "f2u-topbar" };
            Root.AddToClassList("f2u-topbar");

            docMenu = new ToolbarMenu { name = "f2u-top-doc", tooltip = "Open" };
            docMenu.AddToClassList("f2u-doc-menu");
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

            var dirSeg = new VisualElement { name = "f2u-dir-seg" };
            dirSeg.AddToClassList("f2u-dir-seg");
            dirF2uToggle = new ToolbarToggle
            {
                name = "f2u-dir-f2u",
                text = "Figma → Unity",
                tooltip = "Translate Figma layers into Unity uGUI Prefabs",
                value = true,
            };
            dirF2uToggle.AddToClassList("f2u-mode-seg");
            dirF2uToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetDirection(false, notify: true);
                else if (!reverseMode) dirF2uToggle.SetValueWithoutNotify(true);
            });
            dirSeg.Add(dirF2uToggle);

            dirU2fToggle = new ToolbarToggle
            {
                name = "f2u-dir-u2f",
                text = "Unity → Figma",
                tooltip = "Export a saved Unity Prefab to a new Figma design.json (half-duplex)",
                value = false,
            };
            dirU2fToggle.AddToClassList("f2u-mode-seg");
            dirU2fToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetDirection(true, notify: true);
                else if (reverseMode) dirU2fToggle.SetValueWithoutNotify(true);
            });
            dirSeg.Add(dirU2fToggle);
            Root.Add(dirSeg);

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
            saveLabel = AddCaption(saveBtn, "Save Rules");
            Root.Add(saveBtn);

            discardBtn = new ToolbarButton(() =>
                DiscardRequested?.Invoke(new Vector2(discardBtn.worldBound.xMax, discardBtn.worldBound.yMax)))
                { name = "f2u-top-discard", tooltip = "Review changes to discard" };
            discardBtn.Add(EditorIcons.Create(EditorIconKind.Discard, NativeUi.IconSize));
            discardBtn.style.display = DisplayStyle.None;
            Root.Add(discardBtn);

            generateBtn = new ToolbarButton(() => GenerateRequested?.Invoke())
            {
                name = "f2u-top-generate",
                tooltip = NativeUi.Tip("Generate Prefab", $"{mod}+G"),
            };
            generateBtn.Add(EditorIcons.Create(EditorIconKind.Generate, NativeUi.IconSize));
            generateLabel = AddCaption(generateBtn, "Generate Prefab");
            Root.Add(generateBtn);

            syncBtn = new ToolbarButton(() => SyncRequested?.Invoke())
            {
                name = "f2u-top-sync",
                tooltip = NativeUi.Tip("Sync all linked Unity targets in this document", $"{mod}+R"),
            };
            syncBtn.Add(NativeUi.Icon("Refresh"));
            syncLabel = AddCaption(syncBtn, "Sync All");
            Root.Add(syncBtn);

            exportBtn = new ToolbarButton(() =>
                ExportRequested?.Invoke(new Vector2(exportBtn.worldBound.xMax, exportBtn.worldBound.yMax)))
            {
                name = "f2u-top-export",
                tooltip = "Export active or paired saved Prefab to a new Figma design.json",
            };
            exportBtn.Add(EditorIcons.Create(EditorIconKind.Swap, NativeUi.IconSize));
            exportLabel = AddCaption(exportBtn, "Export Figma…");
            exportBtn.style.display = DisplayStyle.None;
            Root.Add(exportBtn);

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

            Status = new Toolbar { name = "f2u-status" };
            Status.AddToClassList("f2u-status");
            context = new Label { name = "f2u-context" };
            context.AddToClassList("f2u-bar-label");
            Status.Add(context);
            result = new ToolbarButton(() => ResultRequested?.Invoke(
                new Vector2(result.worldBound.xMax, result.worldBound.yMin),
                currentError, resultDetail, resultObject)) { name = "f2u-result" };
            result.AddToClassList("f2u-result");
            Status.Add(result);
            closeResult = new ToolbarButton(() =>
            {
                if (!string.IsNullOrEmpty(currentError)) ErrorDismissed?.Invoke();
                else ClearResult();
            }) { name = "f2u-dismiss", tooltip = "Dismiss" };
            closeResult.Add(EditorIcons.Create(EditorIconKind.Remove, NativeUi.IconSize));
            Status.Add(closeResult);
            ClearResult();
            Root.RegisterCallback<GeometryChangedEvent>(e =>
            {
                var width = e.newRect.width;
                saveLabel.style.display = syncLabel.style.display = width < 780 ? DisplayStyle.None : DisplayStyle.Flex;
                generateLabel.style.display = exportLabel.style.display = width < 620 ? DisplayStyle.None : DisplayStyle.Flex;
            });
        }

        public event Action ErrorDismissed;

        static Label AddCaption(ToolbarButton button, string caption)
        {
            var label = new Label(caption) { pickingMode = PickingMode.Ignore };
            label.AddToClassList("f2u-caption");
            button.AddToClassList("f2u-action");
            button.Add(label);
            return label;
        }

        public void ShowResult(string message, string detail, UnityEngine.Object output)
        {
            resultObject = output;
            resultText = message;
            resultDetail = detail;
            RefreshResult();
        }

        public void ClearResult() => ShowResult(null, null, null);

        void RefreshResult()
        {
            var hasError = !string.IsNullOrEmpty(currentError);
            var text = hasError ? currentError : resultText;
            result.style.display = closeResult.style.display = string.IsNullOrEmpty(text) ? DisplayStyle.None : DisplayStyle.Flex;
            result.EnableInClassList("f2u-result--issue", hasError);
            result.text = text?.Split('\n')[0]?.TrimEnd() ?? "";
            result.tooltip = hasError ? "Review issues" : "Show result and details";
        }

        public void SetRightPaneVisible(bool visible) => rightPaneToggle.SetValueWithoutNotify(visible);

        public void Refresh(Workspace w, Doc activeDoc, FigmaTreePane tree, List<string> pending, bool busy, string busyText = null,
            bool canExport = false, string reverseStatus = null)
        {
            var curPath = w?.CurrentDoc;
            var hasDoc = !string.IsNullOrEmpty(curPath);

            docMenu.text = hasDoc ? (activeDoc != null && !string.IsNullOrEmpty(activeDoc.name) ? activeDoc.name : Path.GetFileNameWithoutExtension(curPath)) : "Open Figma…";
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
                    var dirty = pending.Exists(p => RoundtripSettings.SamePath(path, p));
                    crumbs.Add((path, isWrite, dirty));
                    chainSb.Append(path).Append(isWrite ? ":W" : ":R").Append(dirty ? "*|" : "|");
                }
            }
            else
            {
                foreach (var path in RoundtripSettings.Tables)
                {
                    var dirty = pending.Exists(p => RoundtripSettings.SamePath(path, p));
                    crumbs.Add((path, false, dirty));
                    chainSb.Append(path).Append(dirty ? "*|" : "|");
                }
            }
            var chainKey = chainSb.ToString();
            if (!string.Equals(chainKey, lastChainKey, StringComparison.Ordinal))
            {
                lastChainKey = chainKey;
                writeHint = null;
                chainBox.Clear();
                var chainIcon = NativeUi.Icon("FilterByType", 0.85f);
                chainIcon.style.marginRight = 3f;
                chainBox.Add(chainIcon);

                var heading = new Label("Rules") { pickingMode = PickingMode.Ignore };
                heading.AddToClassList("f2u-caption");
                chainBox.Add(heading);
                var tipLines = new List<string>(crumbs.Count + 1)
                {
                    "First match wins, from left to right. The write target takes priority."
                };
                for (var i = 0; i < crumbs.Count; i++)
                {
                    if (i > 0)
                    {
                        var sep = new Label("› ") { pickingMode = PickingMode.Ignore };
                        sep.AddToClassList("f2u-crumb-sep");
                        chainBox.Add(sep);
                    }
                    var (path, isWrite, dirty) = crumbs[i];
                    var isBuiltin = RoundtripSettings.IsBuiltinDefault(path);
                    var displayName = RoundtripSettings.SamePath(path, RoundtripSettings.DocumentRule(curPath))
                        ? "Document" : isBuiltin ? "Built-in" : Path.GetFileNameWithoutExtension(path);
                    var rawPath = isBuiltin ? RoundtripSettings.BuiltinDefaultPath : path;
                    var blocked = isWrite ? EditorState.Unwritable(path) : null;
                    var marker = !isWrite ? "" : blocked != null ? "Blocked " : "Write to ";
                    if (isWrite) writeHint = blocked == null ? $"New rules go to {displayName} (highest priority)." : $"Cannot write to {displayName}\n{blocked}";
                    var crumb = new Label(marker + displayName + (dirty ? "*" : "")) { pickingMode = PickingMode.Ignore };
                    crumb.AddToClassList("f2u-crumb");
                    crumb.AddToClassList(isWrite ? "f2u-crumb--write" : "f2u-crumb--ro");
                    if (isWrite) crumb.style.flexShrink = 0.35f;
                    chainBox.Add(crumb);
                    var tag = isWrite ? blocked ?? "write target" : "inherited";
                    tipLines.Add($"{i + 1}. {displayName}{(dirty ? " *" : "")} ({tag})  {rawPath}");
                }
                chainBox.tooltip = string.Join("\n", tipLines);
            }

            var pendingCount = pending.Count;
            var pendingList = string.Join("\n", pending);
            saveLabel.text = pendingCount == 0 ? "Save Rules" : $"Save Rules ({pendingCount})";
            discardBtn.tooltip = "Review rule edits to discard\n" + pendingList;
            var count = tree?.SelectedCount ?? 0;
            var n = tree?.FocusedNode;
            var canGenerate = tree != null && tree.GeneratableCount > 0;
            var parent = n == null ? null : tree.FindNode(n.parent);
            var linkedParent = !string.IsNullOrEmpty(parent?.unity);
            generateLabel.text = count > 1 ? $"Generate ({tree.GeneratableCount})"
                : linkedParent && canGenerate ? "Add to Parent" : "Generate Prefab";
            if (canGenerate) generateLabel.text = (count == 1 && !linkedParent ? "Generate" : generateLabel.text) + " & Sync All";
            const string open = "Open a Figma .zip or design.json to begin";
            generateBtn.tooltip = !hasDoc ? open : busy ? "Wait for the current operation to finish."
                : tree?.GenerateTooltip ?? "Select a Figma layer to generate.";
            // Put the action or reason first. A long name or result can truncate the right side.
            context.text = !hasDoc ? open : tree?.SelectionSummary ?? "Select a Figma layer";
            context.tooltip = !hasDoc ? open : context.text + "\n" + generateBtn.tooltip + (writeHint == null ? "" : "\n" + writeHint);
            if (count > 1 && hasDoc && !busy) generateBtn.tooltip = context.tooltip;
            var hasPending = pendingCount > 0;
            var draft = hasPending ? "\nUses unsaved rule edits. Save Rules writes them to disk." : "";
            syncBtn.tooltip = !hasDoc ? open : NativeUi.Tip("Update all linked targets in this document, including unselected layers", $"{NativeUi.ModKey}+R") + draft;
            if (canGenerate && !busy) generateBtn.tooltip += draft;
            docMenu.SetEnabled(!busy);
            chainBox.SetEnabled(!busy);
            pathsBtn.SetEnabled(!busy);
            saveBtn.SetEnabled(hasPending && !busy);
            saveBtn.EnableInClassList("f2u-tool-btn--dirty", hasPending);
            saveBtn.tooltip = hasPending
                ? NativeUi.Tip($"Save {pendingCount} rule table(s) without updating prefabs", $"{NativeUi.ModKey}+S") + "\n" + pendingList
                : "No unsaved rule edits";
            discardBtn.style.display = hasPending ? DisplayStyle.Flex : DisplayStyle.None;
            discardBtn.SetEnabled(hasPending && !busy);
            generateBtn.style.display = reverseMode ? DisplayStyle.None : DisplayStyle.Flex;
            syncBtn.style.display = reverseMode ? DisplayStyle.None : DisplayStyle.Flex;
            exportBtn.style.display = reverseMode ? DisplayStyle.Flex : DisplayStyle.None;
            exportBtn.SetEnabled(canExport && !busy);
            if (reverseMode)
            {
                exportBtn.tooltip = canExport
                    ? "Preview losses and export saved Prefab to a new Figma design.json"
                    : "Select a Prefab in Hierarchy or a paired Figma node to export";
                context.text = !string.IsNullOrEmpty(reverseStatus)
                    ? reverseStatus
                    : canExport ? "Ready to export"
                    : "Select a prefab to export";
                context.tooltip = context.text;
            }
            generateBtn.SetEnabled(hasDoc && canGenerate && !busy);
            syncBtn.SetEnabled(hasDoc && !busy);

            SetBusy(busy, busyText);
        }

        public void SetError(string rawError)
        {
            if (currentError == rawError) return;
            currentError = rawError;
            if (!string.IsNullOrEmpty(currentError)) ClearResult();
            else RefreshResult();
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

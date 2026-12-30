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
        OperationResult current;
        readonly ToolbarMenu docMenu;
        readonly ToolbarButton closeDocBtn;
        readonly ToolbarButton chainBox;
        readonly Image busySpin;
        readonly Label busyLabel;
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
        public event Action<bool> RightPaneToggled;

        public event Action<Vector2> PathsRequested;
        public event Action<Vector2, OperationResult> ResultRequested;

        IVisualElementScheduledItem spinSchedule;
        int spinFrame;
        string lastDocMenuKey;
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
            chainBox.Add(NativeUi.Icon("FilterByType", 0.85f));
            AddCaption(chainBox, "Rules");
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
                tooltip = "Prefab output folder",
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
                current)) { name = "f2u-result" };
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
            var actionStrip = new VisualElement { name = "f2u-actions" };
            actionStrip.style.flexDirection = FlexDirection.Row;
            actionStrip.style.alignItems = Align.Center;
            actionStrip.style.flexShrink = 0;
            foreach (var item in new VisualElement[] { busySpin, busyLabel, saveBtn, discardBtn, generateBtn, syncBtn, rightPaneToggle, pathsBtn })
                actionStrip.Add(item);
            Root.Add(actionStrip);
            Root.RegisterCallback<GeometryChangedEvent>(e =>
            {
                var width = e.newRect.width;
                var dock = width < 520;
                Root.style.height = dock ? new StyleLength(44) : StyleKeyword.Null;
                Root.style.maxHeight = dock ? new StyleLength(44) : StyleKeyword.Null;
                Root.style.paddingBottom = dock ? new StyleLength(22) : StyleKeyword.Null;
                actionStrip.style.position = dock ? Position.Absolute : Position.Relative;
                actionStrip.style.top = dock ? new StyleLength(22) : StyleKeyword.Null;
                actionStrip.style.right = dock ? new StyleLength(2) : StyleKeyword.Null;
                actionStrip.style.left = dock ? new StyleLength(2) : StyleKeyword.Null;
                actionStrip.style.justifyContent = Justify.FlexEnd;
                chainBox.style.minWidth = 55;
                busyLabel.style.maxWidth = Mathf.Max(0f, width - (dock ? 205f : 480f));
                busyLabel.style.overflow = Overflow.Hidden;
                saveLabel.style.display = syncLabel.style.display = width < 780 ? DisplayStyle.None : DisplayStyle.Flex;
                generateLabel.style.display = width < 620 ? DisplayStyle.None : DisplayStyle.Flex;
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

        public void ShowResult(OperationResult value)
        {
            if (string.IsNullOrEmpty(currentError)) DisplayResult(value);
        }

        public void ClearResult() => ShowResult(null);

        void DisplayResult(OperationResult value)
        {
            current = value;
            var problem = !string.IsNullOrEmpty(currentError);
            result.style.display = closeResult.style.display = value == null ? DisplayStyle.None : DisplayStyle.Flex;
            result.EnableInClassList("f2u-result--issue", problem);
            result.text = value?.title ?? "";
            result.pickingMode = value?.CanReview == true ? PickingMode.Position : PickingMode.Ignore;
            result.focusable = value?.CanReview == true;
            result.tooltip = value?.CanReview == true ? "Review result" : null;
        }

        public void SetRightPaneVisible(bool visible) => rightPaneToggle.SetValueWithoutNotify(visible);

        public void Refresh(Workspace w, Doc activeDoc, FigmaTreePane tree, List<string> pending, bool busy, string busyText = null,
            bool validationPending = false)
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

            var destination = hasDoc ? RoundtripSettings.WriteTargetOf(curPath) : null;
            var document = hasDoc && RoundtripSettings.SamePath(destination, RoundtripSettings.DocumentRule(curPath));
            var caption = document ? "this document" : Path.GetFileNameWithoutExtension(destination);
            chainBox.tooltip = !hasDoc ? "Manage rules" : "New rules go to " + caption + ". Choose destination and priority.";

            var pendingCount = pending.Count;
            var pendingList = string.Join("\n", pending.ConvertAll(path => Path.GetFileNameWithoutExtension(path)));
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
            context.tooltip = !hasDoc ? open : context.text + "\n" + generateBtn.tooltip;
            if (count > 1 && hasDoc && !busy) generateBtn.tooltip = context.tooltip;
            var hasPending = pendingCount > 0;
            var draft = hasPending ? "\nUses unsaved rule edits. Save Rules writes them to disk." : "";
            syncBtn.tooltip = !hasDoc ? open : validationPending ? "Checking bindings" : NativeUi.Tip("Update all linked targets in this document, including unselected layers", $"{NativeUi.ModKey}+R") + draft;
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
            generateBtn.SetEnabled(hasDoc && canGenerate && !busy);
            syncBtn.SetEnabled(hasDoc && !busy && !validationPending);

            SetBusy(busy, busyText);
        }

        public void SetError(string rawError, RoundtripActions actions)
        {
            if (ReferenceEquals(currentError, rawError)) return;
            currentError = rawError;
            DisplayResult(OperationResult.Problem(rawError, actions));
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

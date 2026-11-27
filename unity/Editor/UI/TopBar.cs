using System;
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
        readonly VisualElement chainBox;
        readonly Image busySpin;
        readonly Label busyLabel;
        readonly Image errorIcon;
        readonly ToolbarButton saveBtn;
        readonly ToolbarButton discardBtn;
        readonly ToolbarButton generateBtn;
        readonly ToolbarButton syncBtn;
        readonly ToolbarButton pathsBtn;

        public event Action OpenDocRequested;
        public event Action OpenDefaultDocRequested;
        public event Action<string> OpenRecentRequested;
        public event Action CloseDocRequested;
        public event Action<Vector2> RulesRequested;
        public event Action SaveRequested;
        public event Action DiscardRequested;
        public event Action GenerateRequested;
        public event Action SyncRequested;
        public event Action<Vector2> PathsRequested;

        IVisualElementScheduledItem spinSchedule;
        int spinFrame;

        public TopBar()
        {
            Root = new Toolbar();
            Root.AddToClassList("f2u-topbar");

            docMenu = new ToolbarMenu();
            docMenu.Add(NativeUi.Icon("FolderOpened Icon"));
            Root.Add(docMenu);

            closeDocBtn = new ToolbarButton(() => CloseDocRequested?.Invoke()) { tooltip = "Close" };
            closeDocBtn.Add(NativeUi.Icon("winbtn_win_close"));
            Root.Add(closeDocBtn);

            chainBox = new VisualElement { tooltip = "Rules" };
            chainBox.AddToClassList("f2u-topbar-chain");
            chainBox.RegisterCallback<ClickEvent>(_ =>
                RulesRequested?.Invoke(new Vector2(chainBox.worldBound.xMin, chainBox.worldBound.yMax)));
            Root.Add(chainBox);

            busySpin = NativeUi.Icon("WaitSpin00");
            busySpin.style.display = DisplayStyle.None;
            Root.Add(busySpin);

            busyLabel = new Label { pickingMode = PickingMode.Ignore };
            busyLabel.AddToClassList("f2u-muted");
            busyLabel.style.display = DisplayStyle.None;
            Root.Add(busyLabel);

            Root.RegisterCallback<DetachFromPanelEvent>(_ => spinSchedule?.Pause());

            errorIcon = NativeUi.Icon("console.erroricon.sml");
            errorIcon.style.display = DisplayStyle.None;
            Root.Add(errorIcon);

            saveBtn = new ToolbarButton(() => SaveRequested?.Invoke()) { tooltip = "Save" };
            saveBtn.Add(NativeUi.Icon("SaveAs"));
            Root.Add(saveBtn);

            discardBtn = new ToolbarButton(() => DiscardRequested?.Invoke()) { tooltip = "Discard" };
            discardBtn.Add(NativeUi.Icon("d_TreeEditor.Trash"));
            Root.Add(discardBtn);

            generateBtn = new ToolbarButton(() => GenerateRequested?.Invoke()) { tooltip = "Generate Prefab" };
            generateBtn.Add(NativeUi.Icon("Prefab Icon"));
            Root.Add(generateBtn);

            syncBtn = new ToolbarButton(() => SyncRequested?.Invoke()) { tooltip = "Sync" };
            syncBtn.Add(NativeUi.Icon("Refresh"));
            Root.Add(syncBtn);

            pathsBtn = new ToolbarButton(() =>
                PathsRequested?.Invoke(new Vector2(pathsBtn.worldBound.xMax, pathsBtn.worldBound.yMax)))
            { tooltip = "Paths" };
            pathsBtn.Add(NativeUi.Icon("_Popup"));
            Root.Add(pathsBtn);
        }

        public void Refresh(Workspace w, Doc activeDoc, bool canGenerate, bool busy, string busyText = null)
        {
            var curPath = w?.CurrentDoc;
            var hasDoc = !string.IsNullOrEmpty(curPath);

            docMenu.text = hasDoc ? (activeDoc != null && !string.IsNullOrEmpty(activeDoc.name) ? activeDoc.name : Path.GetFileNameWithoutExtension(curPath)) : "";
            docMenu.tooltip = hasDoc ? curPath : "Open";

            var items = docMenu.menu.MenuItems();
            items.Clear();
            items.Insert(0, new DropdownMenuAction("Open...", _ => OpenDocRequested?.Invoke(), _ => DropdownMenuAction.Status.Normal));
            var defPath = RoundtripSettings.DefaultDocPath;
            var hasDefaultFile = !string.IsNullOrEmpty(defPath) && File.Exists(defPath);
            var isDefaultCurrent = hasDoc && RoundtripSettings.SamePath(curPath, defPath);
            items.Insert(items.Count, new DropdownMenuAction(
                "Default",
                _ => OpenDefaultDocRequested?.Invoke(),
                _ => !hasDefaultFile ? DropdownMenuAction.Status.Disabled
                    : isDefaultCurrent ? DropdownMenuAction.Status.Checked
                    : DropdownMenuAction.Status.Normal));
            if (w != null && w.recentDocs.Count > 0)
            {
                var addedRecentSep = false;
                foreach (var rp in w.recentDocs)
                {
                    if (string.IsNullOrEmpty(rp) || RoundtripSettings.SamePath(rp, defPath)) continue;
                    if (!addedRecentSep)
                    {
                        items.Insert(items.Count, new DropdownMenuSeparator(""));
                        addedRecentSep = true;
                    }
                    var captured = rp;
                    var isCurrent = hasDoc && RoundtripSettings.SamePath(curPath, captured);
                    items.Insert(items.Count, new DropdownMenuAction(
                        Path.GetFileNameWithoutExtension(captured),
                        _ => OpenRecentRequested?.Invoke(captured),
                        _ => isCurrent ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
                }
            }
            if (hasDoc)
            {
                items.Insert(items.Count, new DropdownMenuSeparator(""));
                items.Insert(items.Count, new DropdownMenuAction("Close", _ => CloseDocRequested?.Invoke(), _ => DropdownMenuAction.Status.Normal));
            }

            closeDocBtn.SetEnabled(hasDoc && !busy);

            chainBox.Clear();
            if (hasDoc && w != null)
            {
                var chain = w.RuleChainDisplay();
                for (var i = 0; i < chain.Count; i++)
                {
                    if (i > 0)
                    {
                        var sep = new Label("›");
                        sep.AddToClassList("f2u-crumb-sep");
                        chainBox.Add(sep);
                    }
                    var path = chain[i];
                    var isWrite = w.IsWriteTarget(path);
                    var dirty = w.ContentOf(path) != null;
                    var crumb = new Label(Path.GetFileNameWithoutExtension(path) + (dirty ? "*" : ""))
                    {
                        tooltip = path,
                    };
                    crumb.AddToClassList("f2u-crumb");
                    crumb.AddToClassList(isWrite ? "f2u-crumb--write" : "f2u-crumb--ro");
                    chainBox.Add(crumb);
                }
            }
            else
            {
                var idx = 0;
                foreach (var path in RoundtripSettings.Rules)
                {
                    if (!RoundtripSettings.On(path)) continue;
                    if (idx++ > 0)
                    {
                        var sep = new Label("›");
                        sep.AddToClassList("f2u-crumb-sep");
                        chainBox.Add(sep);
                    }
                    var crumb = new Label(Path.GetFileNameWithoutExtension(path)) { tooltip = path };
                    crumb.AddToClassList("f2u-crumb");
                    crumb.AddToClassList("f2u-crumb--ro");
                    chainBox.Add(crumb);
                }
            }

            var pendingCount = EditorState.PendingRuleFileCount();
            var hasPending = pendingCount > 0;
            docMenu.SetEnabled(!busy);
            chainBox.SetEnabled(!busy);
            pathsBtn.SetEnabled(!busy);
            saveBtn.SetEnabled(hasPending && !busy);
            saveBtn.EnableInClassList("f2u-tool-btn--dirty", hasPending);
            discardBtn.SetEnabled(hasPending && !busy);
            generateBtn.SetEnabled(hasDoc && canGenerate && !busy);
            syncBtn.SetEnabled(hasDoc && !busy);

            SetBusy(busy, busyText);
        }

        public void SetError(string rawError)
        {
            var has = !string.IsNullOrEmpty(rawError);
            errorIcon.style.display = has ? DisplayStyle.Flex : DisplayStyle.None;
            errorIcon.tooltip = has ? rawError : null;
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

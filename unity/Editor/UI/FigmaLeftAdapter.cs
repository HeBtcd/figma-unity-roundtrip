using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    static class FigmaDragHelper
    {
        public const string NodeDrag = "f2u.node";
        public const string LeafDrag = "f2u.leaf";

        public static void AttachDrag(VisualElement el, ConditionalWeakTable<VisualElement, Func<string[]>> table,
            Func<string[]> payloadFactory, Action onClick) =>
            AttachDrag(el, table, payloadFactory, _ => onClick?.Invoke());

        public static void AttachDrag(VisualElement el, ConditionalWeakTable<VisualElement, Func<string[]>> table,
            Func<string[]> payloadFactory, Action<PointerUpEvent> onClick)
        {
            table.AddOrUpdate(el, payloadFactory);
            var pressed = false;
            var dragged = false;
            var origin = Vector2.zero;

            el.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.button != 0) { pressed = false; return; }
                pressed = true;
                dragged = false;
                origin = e.position;
            });
            el.RegisterCallback<PointerMoveEvent>(e =>
            {
                if (!pressed || (e.pressedButtons & 1) == 0) return;
                if (e.ctrlKey || e.commandKey || e.shiftKey) return;
                if (((Vector2)e.position - origin).sqrMagnitude < 36f) return;
                pressed = false;
                dragged = true;
                var data = payloadFactory?.Invoke();
                if (data == null || data.Length == 0) return;
                DragAndDrop.PrepareStartDrag();
                DragAndDrop.SetGenericData(data[0], data);
                DragAndDrop.objectReferences = Array.Empty<Object>();
                DragAndDrop.StartDrag(data[data.Length - 1]);
            });
            el.RegisterCallback<PointerUpEvent>(e =>
            {
                if (e.button != 0) return;
                var fire = pressed && !dragged;
                pressed = false;
                dragged = false;
                if (fire) onClick?.Invoke(e);
            });
            el.RegisterCallback<DragExitedEvent>(_ => { pressed = false; dragged = false; });
        }
    }

    internal enum SelectionOp
    {
        All,
        None,
        Invert,
    }

    sealed class FigmaTreePane
    {
        public VisualElement Root { get; }
        public SketchView Sketch { get; }

        readonly Toggle masterToggle;
        readonly ToolbarSearchField searchField;
        readonly ToolbarMenu filterMenu;
        readonly VisualElement filterDot;
        readonly Label countLabel;
        readonly VisualElement batchBar;
        readonly Label batchCountLabel;
        readonly Button batchInvertBtn;
        readonly Button batchPassBtn;
        readonly Button batchExcludeBtn;
        readonly Button batchGenBtn;
        readonly Button batchUnpairBtn;
        readonly Button batchClearBtn;
        readonly ListView listView;

        readonly List<TreeNode> allNodes = new List<TreeNode>();
        readonly List<TreeNode> shownNodes = new List<TreeNode>();
        readonly Dictionary<string, TreeNode> byId = new Dictionary<string, TreeNode>();
        readonly HashSet<string> collapsed = new HashSet<string>();
        readonly HashSet<string> selectedIds = new HashSet<string>(StringComparer.Ordinal);
        readonly HashSet<string> matchedIds = new HashSet<string>(StringComparer.Ordinal);
        readonly List<string> visibleMatchedIds = new List<string>();
        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;

        IReadOnlyDictionary<string, LeafFault> keyStates = new Dictionary<string, LeafFault>();
        IReadOnlyDictionary<string, List<string>> keyFaultDetails = new Dictionary<string, List<string>>();
        Func<TreeNode, string, bool> isOwnRule = (_, __) => false;
        Func<List<object>, bool> isRowWritable = _ => false;

        bool facetPaired;
        bool facetUnpaired;
        bool facetPass;
        bool facetExcluded;
        bool facetFaults;
        bool hidePassThrough;
        string focusId;
        string anchorId;
        string litKey;

        public int SelectedCount => selectedIds.Count;
        public TreeNode FocusedNode => !string.IsNullOrEmpty(focusId) && byId.TryGetValue(focusId, out var n) ? n : null;
        internal int TotalCount => allNodes.Count;
        internal int ShownCount => shownNodes.Count;
        internal bool IsSelected(string id) => !string.IsNullOrEmpty(id) && selectedIds.Contains(id);
        internal bool TryGetRowNode(object userData, out TreeNode node)
        {
            node = (userData as TreeRowRefs)?.Node;
            return node != null;
        }
        internal bool IsWritableRow(List<object> row) => row != null && isRowWritable(row);

        public event Action<TreeNode> NodeSelected;
        public event Action<int, TreeNode> SelectionChanged;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<TreeNode, bool> PassThroughRequested;
        public event Action<TreeNode, bool> ExcludeRequested;
        public event Action<TreeNode> GenerateNodeRequested;
        public event Action<TreeNode, SwapInfo> SwapConfirmRequested;
        public event Action<IReadOnlyList<TreeNode>, bool> BulkPassThroughRequested;
        public event Action<IReadOnlyList<TreeNode>, bool> BulkExcludeRequested;
        public event Action<IReadOnlyList<TreeNode>> BulkGenerateRequested;
        public event Action<IReadOnlyList<TreeNode>> BulkUnpairRequested;

        public FigmaTreePane(ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads, Func<List<object>, bool> isRowWritable)
        {
            this.dragPayloads = dragPayloads;
            this.isRowWritable = isRowWritable ?? (_ => false);

            var topContainer = new VisualElement { name = "f2u-tree-pane" };
            topContainer.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");

            masterToggle = new Toggle { name = "f2u-tree-select-all", tooltip = NativeUi.Tip("Select All", $"{NativeUi.ModKey}+A") };
            masterToggle.style.marginLeft = 2f;
            masterToggle.style.marginRight = 2f;
            masterToggle.style.flexShrink = 0f;
            masterToggle.RegisterValueChangedCallback(_ =>
            {
                var wasAll = IsAllVisibleSelected();
                ApplySelection(wasAll ? SelectionOp.None : SelectionOp.All);
            });
            bar.Add(masterToggle);

            searchField = new ToolbarSearchField
            {
                name = "f2u-tree-search",
                tooltip = NativeUi.Tip("Search", $"{NativeUi.ModKey}+F"),
            };
            searchField.AddToClassList("f2u-search");
            searchField.RegisterValueChangedCallback(_ => RebuildShown());
            bar.Add(searchField);

            filterMenu = new ToolbarMenu { name = "f2u-tree-filter" };
            filterMenu.AddToClassList("f2u-filter-menu");
            filterMenu.Add(NativeUi.Icon("FilterByType"));
            filterDot = new VisualElement { pickingMode = PickingMode.Ignore };
            filterDot.AddToClassList("f2u-dot");
            filterDot.style.display = DisplayStyle.None;
            filterMenu.Add(filterDot);
            var filterItems = filterMenu.menu.MenuItems();
            filterItems.Add(new DropdownMenuAction("Paired", _ => { facetPaired = !facetPaired; UpdateFilterMenu(); RebuildShown(); },
                _ => facetPaired ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Unpaired", _ => { facetUnpaired = !facetUnpaired; UpdateFilterMenu(); RebuildShown(); },
                _ => facetUnpaired ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Pass-through", _ => { facetPass = !facetPass; UpdateFilterMenu(); RebuildShown(); },
                _ => facetPass ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Excluded", _ => { facetExcluded = !facetExcluded; UpdateFilterMenu(); RebuildShown(); },
                _ => facetExcluded ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Faults", _ => { facetFaults = !facetFaults; UpdateFilterMenu(); RebuildShown(); },
                _ => facetFaults ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuSeparator(""));
            filterItems.Add(new DropdownMenuAction("Hide Pass-through", _ => { hidePassThrough = !hidePassThrough; UpdateFilterMenu(); RebuildShown(); },
                _ => hidePassThrough ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuSeparator(""));
            filterItems.Add(new DropdownMenuAction("Reset Filters", _ =>
            {
                facetPaired = facetUnpaired = facetPass = facetExcluded = facetFaults = hidePassThrough = false;
                UpdateFilterMenu();
                RebuildShown();
            }, _ => (facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults || hidePassThrough) ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled));
            UpdateFilterMenu();
            bar.Add(filterMenu);

            countLabel = new Label { name = "f2u-tree-count" };
            countLabel.AddToClassList("f2u-muted");
            countLabel.style.display = DisplayStyle.None;
            bar.Add(countLabel);

            topContainer.Add(bar);

            batchBar = new VisualElement { name = "f2u-batch-bar" };
            batchBar.AddToClassList("f2u-batch-bar");
            batchBar.style.display = DisplayStyle.None;

            batchCountLabel = new Label { name = "f2u-batch-count" };
            batchCountLabel.AddToClassList("f2u-batch-count");
            batchBar.Add(batchCountLabel);

            batchInvertBtn = new Button(() => ApplySelection(SelectionOp.Invert))
            {
                name = "f2u-batch-invert",
                text = "⇄",
                tooltip = NativeUi.Tip("Invert Selection", $"{NativeUi.ModKey}+Shift+I"),
            };
            batchInvertBtn.AddToClassList("f2u-icon-btn");
            batchBar.Add(batchInvertBtn);

            var batchSpacer = new VisualElement { pickingMode = PickingMode.Ignore };
            batchSpacer.style.flexGrow = 1f;
            batchSpacer.style.flexShrink = 1f;
            batchBar.Add(batchSpacer);

            batchPassBtn = MakeHoverActionBtn("d_FilterByLabel", NativeUi.Tip("Pass-through", "P"), () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) BulkPassThroughRequested?.Invoke(list, !AreAllSelectedPassThrough(list));
            });
            batchPassBtn.name = "f2u-batch-pass";
            batchExcludeBtn = MakeHoverActionBtn("TestIgnored", NativeUi.Tip("Exclude", "X"), () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) BulkExcludeRequested?.Invoke(list, !AreAllSelectedExcluded(list));
            });
            batchExcludeBtn.name = "f2u-batch-exclude";
            batchGenBtn = MakeHoverActionBtn("Prefab Icon", NativeUi.Tip("Generate Prefab", $"{NativeUi.ModKey}+G"), () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) BulkGenerateRequested?.Invoke(list);
            });
            batchGenBtn.name = "f2u-batch-generate";
            batchUnpairBtn = MakeHoverActionBtn("Unlinked", "Unpair", () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) BulkUnpairRequested?.Invoke(list);
            });
            batchUnpairBtn.name = "f2u-batch-unpair";
            batchClearBtn = MakeHoverActionBtn("winbtn_win_close", NativeUi.Tip("Deselect All", "Esc"), () => ApplySelection(SelectionOp.None));
            batchClearBtn.name = "f2u-batch-clear";

            batchBar.Add(batchPassBtn);
            batchBar.Add(batchExcludeBtn);
            batchBar.Add(batchGenBtn);
            batchBar.Add(batchUnpairBtn);
            batchBar.Add(batchClearBtn);
            topContainer.Add(batchBar);

            listView = new ListView
            {
                name = "f2u-tree-list",
                focusable = true,
                selectionType = SelectionType.None,
                fixedItemHeight = NativeUi.RowHeight,
                itemsSource = shownNodes,
                makeItem = MakeRow,
                bindItem = BindRow,
            };
            listView.AddToClassList("f2u-scroll");
            topContainer.Add(listView);

            Sketch = new SketchView();
            Sketch.picked = id =>
            {
                if (byId.TryGetValue(id, out var n))
                {
                    Reveal(n);
                    SelectNode(id, true);
                }
            };

            Root = new SplitLayout(false, new VisualElement[] { topContainer, Sketch }, new[] { 0.62f, 0.38f });
            Root.AddToClassList("f2u-col");
        }

        public void SetNodes(IReadOnlyList<TreeNode> nodes, IReadOnlyDictionary<string, LeafFault> keyStates, Func<TreeNode, string, bool> isOwnRule, bool pruneSelection = true)
        {
            allNodes.Clear();
            byId.Clear();
            if (nodes != null)
            {
                allNodes.AddRange(nodes);
                foreach (var n in allNodes) byId[n.id] = n;
            }
            this.keyStates = keyStates ?? new Dictionary<string, LeafFault>();
            this.isOwnRule = isOwnRule ?? ((_, __) => false);
            RebuildShown(pruneSelection);
        }

        public void RefreshAfterLocalMutation()
        {
            var hasQuery = !string.IsNullOrEmpty(searchField.value?.Trim());
            var hasFacet = facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults || hidePassThrough;
            if (hasQuery || hasFacet)
                RebuildShown(pruneSelection: false);
            else
            {
                UpdateSelectionUi();
                listView.RefreshItems();
            }
        }

        public void SetNodeFaults(IReadOnlyDictionary<string, List<string>> details)
        {
            keyFaultDetails = details ?? new Dictionary<string, List<string>>();
            listView.RefreshItems();
        }

        public void SelectNode(string nodeId, bool notify)
        {
            focusId = nodeId;
            anchorId = nodeId;
            selectedIds.Clear();
            if (!string.IsNullOrEmpty(nodeId) && byId.TryGetValue(nodeId, out var n))
            {
                selectedIds.Add(nodeId);
                Reveal(n);
                var idx = shownNodes.IndexOf(n);
                if (idx >= 0) listView.ScrollToItem(idx);
                UpdateSelectionUi();
                listView.RefreshItems();
                if (notify) NodeSelected?.Invoke(n);
                SelectionChanged?.Invoke(selectedIds.Count, n);
            }
            else
            {
                UpdateSelectionUi();
                listView.RefreshItems();
                if (notify) NodeSelected?.Invoke(null);
                SelectionChanged?.Invoke(selectedIds.Count, null);
            }
        }

        public List<TreeNode> GetSelectedNodes()
        {
            var outList = new List<TreeNode>(selectedIds.Count);
            foreach (var n in shownNodes)
                if (selectedIds.Contains(n.id)) outList.Add(n);
            foreach (var id in selectedIds)
                if (byId.TryGetValue(id, out var n) && !outList.Contains(n)) outList.Add(n);
            return outList;
        }

        public static bool AreAllSelectedPassThrough(IReadOnlyList<TreeNode> nodes) =>
            nodes != null && nodes.Count > 0 && nodes.All(IsPassThrough);

        public static bool AreAllSelectedExcluded(IReadOnlyList<TreeNode> nodes) =>
            nodes != null && nodes.Count > 0 && nodes.All(IsExcluded);

        public void ApplySelection(SelectionOp op)
        {
            switch (op)
            {
                case SelectionOp.All:
                    selectedIds.Clear();
                    foreach (var id in visibleMatchedIds) selectedIds.Add(id);
                    if (selectedIds.Count > 0 && (string.IsNullOrEmpty(focusId) || !selectedIds.Contains(focusId)))
                    {
                        focusId = visibleMatchedIds[0];
                        anchorId = focusId;
                        if (byId.TryGetValue(focusId, out var fn)) NodeSelected?.Invoke(fn);
                    }
                    break;
                case SelectionOp.None:
                    selectedIds.Clear();
                    break;
                case SelectionOp.Invert:
                {
                    var next = new HashSet<string>(StringComparer.Ordinal);
                    foreach (var id in visibleMatchedIds)
                        if (!selectedIds.Contains(id)) next.Add(id);
                    selectedIds.Clear();
                    foreach (var id in next) selectedIds.Add(id);
                    if (selectedIds.Count > 0 && (string.IsNullOrEmpty(focusId) || !selectedIds.Contains(focusId)))
                    {
                        var firstId = visibleMatchedIds.FirstOrDefault(id => selectedIds.Contains(id));
                        focusId = firstId;
                        anchorId = firstId;
                        if (!string.IsNullOrEmpty(firstId) && byId.TryGetValue(firstId, out var fn)) NodeSelected?.Invoke(fn);
                    }
                    break;
                }
            }
            UpdateSelectionUi();
            listView.RefreshItems();
            SelectionChanged?.Invoke(selectedIds.Count, FocusedNode);
        }

        void HandleRowClick(TreeNode n, PointerUpEvent e)
        {
            if (n == null) return;
            var mod = e != null && (e.ctrlKey || e.commandKey);
            var shift = e != null && e.shiftKey;

            if (shift)
            {
                var startId = !string.IsNullOrEmpty(anchorId) ? anchorId : focusId;
                var startIdx = !string.IsNullOrEmpty(startId) ? shownNodes.FindIndex(x => x.id == startId) : -1;
                var endIdx = shownNodes.FindIndex(x => x.id == n.id);
                if (!mod) selectedIds.Clear();
                if (startIdx >= 0 && endIdx >= 0)
                {
                    var lo = Math.Min(startIdx, endIdx);
                    var hi = Math.Max(startIdx, endIdx);
                    for (var i = lo; i <= hi; i++)
                    {
                        var m = shownNodes[i];
                        if (matchedIds.Count == 0 || matchedIds.Contains(m.id)) selectedIds.Add(m.id);
                    }
                }
                else
                {
                    selectedIds.Add(n.id);
                    anchorId = n.id;
                }
                focusId = n.id;
            }
            else if (mod)
            {
                if (matchedIds.Count == 0 || matchedIds.Contains(n.id))
                {
                    if (!selectedIds.Remove(n.id)) selectedIds.Add(n.id);
                    anchorId = n.id;
                }
                focusId = n.id;
            }
            else
            {
                selectedIds.Clear();
                selectedIds.Add(n.id);
                focusId = n.id;
                anchorId = n.id;
            }

            listView.Focus();
            UpdateSelectionUi();
            listView.RefreshItems();
            NodeSelected?.Invoke(n);
            SelectionChanged?.Invoke(selectedIds.Count, n);
        }

        void UpdateFilterMenu()
        {
            var any = facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults || hidePassThrough;
            filterDot.style.display = any ? DisplayStyle.Flex : DisplayStyle.None;
            filterMenu.EnableInClassList("f2u-filter-menu--active", any);
            if (Sketch != null) { Sketch.showUnpaired = facetUnpaired; Sketch.Relight(); }
            var active = new List<string>(6);
            if (facetPaired) active.Add("Paired");
            if (facetUnpaired) active.Add("Unpaired");
            if (facetPass) active.Add("Pass-through");
            if (facetExcluded) active.Add("Excluded");
            if (facetFaults) active.Add("Faults");
            if (hidePassThrough) active.Add("Hide Pass");
            filterMenu.tooltip = active.Count > 0 ? "Filter: " + string.Join(", ", active) : "Filter";
        }

        bool IsAllVisibleSelected()
        {
            if (visibleMatchedIds.Count == 0) return false;
            for (var i = 0; i < visibleMatchedIds.Count; i++)
                if (!selectedIds.Contains(visibleMatchedIds[i])) return false;
            return true;
        }

        void UpdateSelectionUi()
        {
            var total = visibleMatchedIds.Count;
            var hitCount = 0;
            for (var i = 0; i < total; i++)
                if (selectedIds.Contains(visibleMatchedIds[i])) hitCount++;

            masterToggle.SetEnabled(total > 0);
            masterToggle.showMixedValue = hitCount > 0 && hitCount < total;
            var allSel = total > 0 && hitCount == total;
            masterToggle.SetValueWithoutNotify(allSel);
            masterToggle.tooltip = allSel
                ? NativeUi.Tip("Deselect All", "Esc")
                : NativeUi.Tip("Select All", $"{NativeUi.ModKey}+A");

            var multi = selectedIds.Count > 1;
            batchBar.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            if (!multi) return;

            var selNodes = GetSelectedNodes();
            batchCountLabel.text = $"{selNodes.Count}";
            var passCount = selNodes.Count(IsPassThrough);
            var exclCount = selNodes.Count(IsExcluded);
            var canGenCount = selNodes.Count(CanGenerateNode);
            var writablePairCount = selNodes.Count(CanUnpairNode);

            batchPassBtn.EnableInClassList("f2u-icon-btn--active", passCount == selNodes.Count);
            batchPassBtn.EnableInClassList("f2u-icon-btn--mixed", passCount > 0 && passCount < selNodes.Count);
            batchExcludeBtn.EnableInClassList("f2u-icon-btn--active", exclCount == selNodes.Count);
            batchExcludeBtn.EnableInClassList("f2u-icon-btn--mixed", exclCount > 0 && exclCount < selNodes.Count);
            batchGenBtn.SetEnabled(canGenCount > 0);
            batchUnpairBtn.SetEnabled(writablePairCount > 0);
        }

        public void SetLitKey(string key)
        {
            if (litKey == key) return;
            litKey = key;
            listView.RefreshItems();
        }

        public void RefreshItems() => listView.RefreshItems();

        public void FocusSearch() => (searchField.Q("unity-text-input") ?? (VisualElement)searchField).Focus();

        public static bool IsExcluded(TreeNode n) =>
            n != null && (!string.IsNullOrEmpty(n.skip)
                || (n.pair != null && n.pair.Count >= 3 && string.Equals(n.pair[2] as string, "none", StringComparison.Ordinal)));

        public static string ResolveExcludeKey(TreeNode n)
        {
            if (n == null) return null;
            if (!string.IsNullOrEmpty(n.skip)) return n.skip;
            if (n.pair != null && n.pair.Count >= 3 && string.Equals(n.pair[2] as string, "none", StringComparison.Ordinal) && n.pair[0] is string pk && !string.IsNullOrEmpty(pk))
                return pk;
            return n.names != null && n.names.Count > 0 ? n.names[0] : null;
        }

        public static bool IsPassThrough(TreeNode n) =>
            n != null && (!string.IsNullOrEmpty(n.pass) || (n.pair != null && n.pair.Count >= 3 && string.Equals(n.pair[2] as string, "pass", StringComparison.Ordinal)));

        public static string ResolvePassKey(TreeNode n)
        {
            if (n == null) return null;
            if (!string.IsNullOrEmpty(n.pass)) return n.pass;
            if (n.pair != null && n.pair.Count >= 3 && string.Equals(n.pair[2] as string, "pass", StringComparison.Ordinal) && n.pair[0] is string pk && !string.IsNullOrEmpty(pk))
                return pk;
            return n.names != null && n.names.Count > 0 ? n.names[0] : null;
        }

        public static bool CanGenerateNode(TreeNode n) =>
            n != null && string.IsNullOrEmpty(n.unity) && n.state != "paired" && string.IsNullOrEmpty(n.skip) && !IsPassThrough(n);

        bool CanUnpairNode(TreeNode n) =>
            n != null && n.pair != null && isRowWritable(n.pair);

        bool HasNodeFault(TreeNode n)
        {
            if (n == null) return false;
            if (n.faultCount > 0) return true;
            foreach (var k in n.names)
            {
                if (keyStates.TryGetValue(k, out var st) && st != LeafFault.None) return true;
                if (keyFaultDetails.TryGetValue(k, out var details) && details != null && details.Count > 0) return true;
            }
            return false;
        }

        void Reveal(TreeNode n)
        {
            var changed = false;
            for (var a = n; a?.parent != null && byId.TryGetValue(a.parent, out var p); a = p)
                changed |= collapsed.Remove(p.id);
            if (changed) RebuildShown(pruneSelection: false);
        }

        bool MatchesFacets(TreeNode n) =>
            (facetPaired && n.state == "paired")
            || (facetUnpaired && n.state == "unpaired" && !n.inPairedComponent && !IsExcluded(n) && !IsPassThrough(n))
            || (facetPass && IsPassThrough(n))
            || (facetExcluded && IsExcluded(n))
            || (facetFaults && HasNodeFault(n));

        void RebuildShown(bool pruneSelection = true)
        {
            shownNodes.Clear();
            matchedIds.Clear();
            visibleMatchedIds.Clear();

            var q = searchField.value?.Trim();
            var hasFacet = facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults;
            var hasQuery = !string.IsNullOrEmpty(q);
            var filtering = hasQuery || hasFacet || hidePassThrough;

            if (hasQuery || hasFacet)
            {
                var treeVisible = new HashSet<string>(StringComparer.Ordinal);
                foreach (var n in allNodes)
                {
                    if (hasFacet && !MatchesFacets(n)) continue;
                    if (hasQuery && n.name.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    matchedIds.Add(n.id);
                    for (var a = n; a != null; a = a.parent != null && byId.TryGetValue(a.parent, out var p) ? p : null)
                        if (!treeVisible.Add(a.id)) break;
                }
                var hiddenBelow = int.MaxValue;
                foreach (var n in allNodes)
                {
                    if (n.depth > hiddenBelow) continue;
                    hiddenBelow = int.MaxValue;
                    if (treeVisible.Contains(n.id) && !(hidePassThrough && IsPassThrough(n)))
                    {
                        shownNodes.Add(n);
                        if (matchedIds.Contains(n.id)) visibleMatchedIds.Add(n.id);
                    }
                    if (collapsed.Contains(n.id)) hiddenBelow = n.depth;
                }
            }
            else
            {
                var hiddenBelow = int.MaxValue;
                foreach (var n in allNodes)
                {
                    if (n.depth > hiddenBelow) continue;
                    hiddenBelow = int.MaxValue;
                    if (!(hidePassThrough && IsPassThrough(n)))
                    {
                        shownNodes.Add(n);
                        matchedIds.Add(n.id);
                        visibleMatchedIds.Add(n.id);
                    }
                    if (collapsed.Contains(n.id)) hiddenBelow = n.depth;
                }
            }

            if (pruneSelection && selectedIds.Count > 0)
            {
                var visibleSet = new HashSet<string>(shownNodes.Select(x => x.id), StringComparer.Ordinal);
                selectedIds.RemoveWhere(id => !visibleSet.Contains(id));
                if (!string.IsNullOrEmpty(focusId) && !visibleSet.Contains(focusId))
                    focusId = selectedIds.FirstOrDefault();
            }

            if (filtering && allNodes.Count > 0)
            {
                countLabel.text = $"{visibleMatchedIds.Count}/{allNodes.Count}";
                countLabel.style.display = DisplayStyle.Flex;
            }
            else
            {
                countLabel.style.display = DisplayStyle.None;
            }

            UpdateSelectionUi();
            listView.style.display = shownNodes.Count > 0 ? DisplayStyle.Flex : DisplayStyle.None;
            listView.RefreshItems();
            SelectionChanged?.Invoke(selectedIds.Count, FocusedNode);
        }

        sealed class TreeRowRefs
        {
            public TreeNode Node;
            public bool IsPass;
            public bool IsExcluded;
            public bool HasStatusTail;
            public bool IsHovered;
            public Toggle Fold;
            public VisualElement TypeIcon;
            public Label Name;
            public Image StatusIcon;
            public Button SwapBadge;
            public VisualElement StatusTail;
            public Label FaultCount;
            public VisualElement HoverActions;
            public Button GenBtn;
            public Button UnpairBtn;
            public Button PassBtn;
            public Button ExcludeBtn;
            public VisualElement BindSlot;
        }

        static Button MakeHoverActionBtn(string iconName, string tooltip, Action onClick)
        {
            var btn = new Button(onClick) { tooltip = tooltip };
            btn.AddToClassList("f2u-icon-btn");
            btn.Add(NativeUi.Icon(iconName, 0.85f));
            btn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            btn.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            return btn;
        }

        VisualElement MakeRow()
        {
            var row = new VisualElement { name = "f2u-tree-row" };
            row.AddToClassList("f2u-row");
            var refs = new TreeRowRefs();
            row.userData = refs;

            var fold = new Toggle { name = "f2u-row-fold" };
            fold.AddToClassList(Foldout.toggleUssClassName);
            fold.AddToClassList("f2u-fold-btn");
            var foldSize = NativeUi.IconSize;
            fold.style.width = foldSize;
            fold.style.height = foldSize;
            fold.RegisterValueChangedCallback(e =>
            {
                if (refs.Node == null || refs.Node.children.Count == 0) return;
                if (e.newValue) collapsed.Remove(refs.Node.id);
                else collapsed.Add(refs.Node.id);
                RebuildShown(pruneSelection: false);
            });
            fold.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            fold.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            row.Add(fold);
            refs.Fold = fold;

            var typeIcon = FigmaIcons.CreateIcon(null, NativeUi.IconSize);
            typeIcon.name = "f2u-type-icon";
            typeIcon.AddToClassList("f2u-type-icon");
            typeIcon.style.marginRight = 3f;
            row.Add(typeIcon);
            refs.TypeIcon = typeIcon;

            var name = new Label { name = "f2u-node-name", pickingMode = PickingMode.Ignore };
            name.AddToClassList("f2u-name");
            row.Add(name);
            refs.Name = name;

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.style.flexGrow = 1f;
            spacer.style.flexShrink = 1f;
            spacer.style.minWidth = 4f;
            row.Add(spacer);

            var swapBadge = new Button { name = "f2u-swap-badge" };
            swapBadge.AddToClassList("f2u-icon-btn");
            swapBadge.style.marginLeft = 4f;
            swapBadge.style.marginRight = 2f;
            swapBadge.style.backgroundColor = new Color(0.85f, 0.55f, 0.12f, 0.25f);
            NativeUi.SetBorder(swapBadge, 1f, new Color(0.95f, 0.7f, 0.25f, 0.65f));
            swapBadge.Add(NativeUi.Icon("Refresh", 0.8f));
            swapBadge.style.display = DisplayStyle.None;
            swapBadge.clicked += () =>
            {
                if (refs.Node != null && refs.Node.swap != null)
                {
                    SelectNode(refs.Node.id, true);
                    if (refs.Node.swap.owned) SwapConfirmRequested?.Invoke(refs.Node, refs.Node.swap);
                }
            };
            swapBadge.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            row.Add(swapBadge);
            refs.SwapBadge = swapBadge;

            var statusTail = new VisualElement { name = "f2u-row-status-tail", pickingMode = PickingMode.Ignore };
            statusTail.style.flexDirection = FlexDirection.Row;
            statusTail.style.alignItems = Align.Center;
            statusTail.style.flexShrink = 0f;
            statusTail.style.marginLeft = 2f;
            row.Add(statusTail);
            refs.StatusTail = statusTail;

            var statusIcon = NativeUi.Icon(null, 0.8f);
            statusIcon.name = "f2u-status-icon";
            statusIcon.style.marginLeft = 2f;
            statusIcon.style.marginRight = 2f;
            statusIcon.style.opacity = 0.7f;
            statusIcon.style.display = DisplayStyle.None;
            statusTail.Add(statusIcon);
            refs.StatusIcon = statusIcon;

            var faultCount = new Label { name = "f2u-fault-count", pickingMode = PickingMode.Ignore };
            faultCount.style.fontSize = 9f;
            faultCount.style.color = new Color(0.95f, 0.35f, 0.35f, 1f);
            faultCount.style.marginLeft = 2f;
            faultCount.style.marginRight = 2f;
            faultCount.style.display = DisplayStyle.None;
            statusTail.Add(faultCount);
            refs.FaultCount = faultCount;

            var bindSlot = NativeUi.CreateBindSlot();
            bindSlot.name = "f2u-row-bind";
            bindSlot.pickingMode = PickingMode.Ignore;
            bindSlot.style.marginLeft = 2f;
            statusTail.Add(bindSlot);
            refs.BindSlot = bindSlot;

            var hoverActions = new VisualElement { name = "f2u-row-hover-actions" };
            hoverActions.AddToClassList("f2u-hover-actions");
            hoverActions.style.display = DisplayStyle.None;
            refs.GenBtn = MakeHoverActionBtn("Prefab Icon",
                NativeUi.Tip("Generate Prefab", $"{NativeUi.ModKey}+G"),
                () => { if (refs.Node != null) GenerateNodeRequested?.Invoke(refs.Node); });
            refs.GenBtn.name = "f2u-row-generate";
            refs.UnpairBtn = MakeHoverActionBtn("Unlinked", "Unpair",
                () => { if (refs.Node != null && CanUnpairNode(refs.Node)) UnpairRequested?.Invoke(refs.Node, refs.Node.pair); });
            refs.UnpairBtn.name = "f2u-row-unpair";
            refs.PassBtn = MakeHoverActionBtn("d_FilterByLabel",
                NativeUi.Tip("Pass-through", "P"),
                () => { if (refs.Node != null) PassThroughRequested?.Invoke(refs.Node, !refs.IsPass); });
            refs.PassBtn.name = "f2u-row-pass";
            refs.ExcludeBtn = MakeHoverActionBtn("TestIgnored",
                NativeUi.Tip("Exclude", "X"),
                () => { if (refs.Node != null) ExcludeRequested?.Invoke(refs.Node, !refs.IsExcluded); });
            refs.ExcludeBtn.name = "f2u-row-exclude";
            hoverActions.Add(refs.GenBtn);
            hoverActions.Add(refs.UnpairBtn);
            hoverActions.Add(refs.PassBtn);
            hoverActions.Add(refs.ExcludeBtn);
            row.Add(hoverActions);
            refs.HoverActions = hoverActions;

            row.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (refs.Node != null)
                {
                    refs.IsHovered = true;
                    refs.StatusTail.style.display = DisplayStyle.None;
                    refs.HoverActions.style.display = DisplayStyle.Flex;
                }
            });
            row.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                refs.IsHovered = false;
                refs.HoverActions.style.display = DisplayStyle.None;
                refs.StatusTail.style.display = refs.HasStatusTail ? DisplayStyle.Flex : DisplayStyle.None;
            });

            row.AddManipulator(new ContextualMenuManipulator(evt =>
            {
                var n = refs.Node;
                if (n == null) return;
                if (selectedIds.Count > 1 && selectedIds.Contains(n.id))
                {
                    var sel = GetSelectedNodes();
                    var allPass = AreAllSelectedPassThrough(sel);
                    var allExcl = AreAllSelectedExcluded(sel);
                    var anyGen = sel.Any(CanGenerateNode);
                    var anyUnpair = sel.Any(CanUnpairNode);

                    if (anyGen)
                    {
                        evt.menu.AppendAction($"Generate Prefabs ({sel.Count(CanGenerateNode)}) ({NativeUi.ModKey}+G)", _ => BulkGenerateRequested?.Invoke(sel));
                        evt.menu.AppendSeparator();
                    }
                    evt.menu.AppendAction($"Pass-through ({sel.Count}) (P)", _ => BulkPassThroughRequested?.Invoke(sel, !allPass),
                        allPass ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal);
                    evt.menu.AppendAction($"Exclude ({sel.Count}) (X)", _ => BulkExcludeRequested?.Invoke(sel, !allExcl),
                        allExcl ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal);
                    if (anyUnpair)
                        evt.menu.AppendAction($"Unpair ({sel.Count(CanUnpairNode)})", _ => BulkUnpairRequested?.Invoke(sel));
                    evt.menu.AppendSeparator();
                    evt.menu.AppendAction($"Invert Selection ({NativeUi.ModKey}+Shift+I)", _ => ApplySelection(SelectionOp.Invert));
                    evt.menu.AppendAction("Deselect All (Esc)", _ => ApplySelection(SelectionOp.None));
                    return;
                }

                var isPass = IsPassThrough(n);
                var isExcluded = IsExcluded(n);
                if (CanGenerateNode(n))
                {
                    evt.menu.AppendAction($"Generate Prefab ({NativeUi.ModKey}+G)", _ => GenerateNodeRequested?.Invoke(n));
                    evt.menu.AppendSeparator();
                }
                evt.menu.AppendAction("Pass-through (P)", _ => PassThroughRequested?.Invoke(n, !isPass),
                    isPass ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal);
                evt.menu.AppendAction("Exclude (X)", _ => ExcludeRequested?.Invoke(n, !isExcluded),
                    isExcluded ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal);
                if (CanUnpairNode(n))
                    evt.menu.AppendAction("Unpair", _ => UnpairRequested?.Invoke(n, n.pair));
                if (n.swap != null)
                {
                    evt.menu.AppendSeparator();
                    evt.menu.AppendAction("Confirm Swap Prefab", _ => SwapConfirmRequested?.Invoke(n, n.swap),
                        n.swap.owned ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled);
                }
            }));

            FigmaDragHelper.AttachDrag(row, dragPayloads,
                () => refs.Node != null ? new[] { FigmaDragHelper.NodeDrag, refs.Node.id, refs.Node.name } : null,
                e => HandleRowClick(refs.Node, e));

            return row;
        }

        void BindRow(VisualElement row, int idx)
        {
            var n = shownNodes[idx];
            var refs = (TreeRowRefs)row.userData;
            if (refs.Node == null || !string.Equals(refs.Node.id, n.id, StringComparison.Ordinal))
                refs.IsHovered = false;
            refs.Node = n;
            var indentUnit = Mathf.Max(10f, Mathf.Round(EditorGUIUtility.singleLineHeight * 0.7f));
            row.style.paddingLeft = 4f + n.depth * indentUnit;

            refs.Fold.style.visibility = n.children.Count > 0 ? Visibility.Visible : Visibility.Hidden;
            refs.Fold.SetValueWithoutNotify(!collapsed.Contains(n.id));

            FigmaIcons.SetIconType(refs.TypeIcon, n.type);
            refs.Name.text = n.name ?? "";

            var isPass = IsPassThrough(n);
            var isExcluded = IsExcluded(n);
            refs.IsPass = isPass;
            refs.IsExcluded = isExcluded;

            if (isExcluded)
            {
                refs.StatusIcon.image = EditorGUIUtility.IconContent("TestIgnored").image;
                refs.StatusIcon.style.display = DisplayStyle.Flex;
            }
            else if (isPass)
            {
                refs.StatusIcon.image = EditorGUIUtility.IconContent("d_FilterByLabel").image;
                refs.StatusIcon.style.display = DisplayStyle.Flex;
            }
            else
            {
                refs.StatusIcon.style.display = DisplayStyle.None;
            }

            refs.HoverActions.style.display = DisplayStyle.None;
            refs.GenBtn.style.display = CanGenerateNode(n) ? DisplayStyle.Flex : DisplayStyle.None;
            refs.UnpairBtn.style.display = CanUnpairNode(n) ? DisplayStyle.Flex : DisplayStyle.None;
            refs.PassBtn.EnableInClassList("f2u-icon-btn--active", isPass);
            refs.ExcludeBtn.EnableInClassList("f2u-icon-btn--active", isExcluded);

            var isMultiFocused = selectedIds.Count > 1 && n.id == focusId;
            row.EnableInClassList("f2u-row--selected", selectedIds.Contains(n.id));
            row.EnableInClassList("f2u-row--focused", isMultiFocused);
            row.EnableInClassList("f2u-row--lit", litKey != null && n.names.Contains(litKey));
            row.EnableInClassList("f2u-row--dim", !n.visible || n.skip != null || isPass);
            row.EnableInClassList("f2u-row--component", n.inComponent);
            if (isPass && !isMultiFocused)
            {
                row.style.borderLeftWidth = 1f;
                row.style.borderLeftColor = new Color(0.55f, 0.55f, 0.55f, 0.55f);
            }
            else
            {
                row.style.borderLeftWidth = StyleKeyword.Null;
                row.style.borderLeftColor = StyleKeyword.Null;
            }

            if (n.swap != null)
            {
                refs.SwapBadge.style.display = DisplayStyle.Flex;
                refs.SwapBadge.tooltip = $"Swap Prefab: {n.swap.from ?? "?"} → {n.swap.to ?? "?"}" + (n.swap.owned ? " (click to confirm)" : " (not owned)");
            }
            else
            {
                refs.SwapBadge.style.display = DisplayStyle.None;
            }

            List<string> faultList = null;
            var firstFault = LeafFault.None;
            foreach (var k in n.names)
            {
                if (keyStates.TryGetValue(k, out var st) && st != LeafFault.None && firstFault == LeafFault.None)
                    firstFault = st;
                if (keyFaultDetails.TryGetValue(k, out var details) && details != null && details.Count > 0)
                {
                    faultList ??= new List<string>();
                    faultList.AddRange(details);
                }
            }
            var faultCount = faultList?.Count ?? 0;
            var totalFaults = Math.Max(faultCount, n.faultCount);
            if (totalFaults == 0 && firstFault != LeafFault.None) totalFaults = 1;

            if (totalFaults > 1)
            {
                refs.FaultCount.text = $"×{totalFaults}";
                refs.FaultCount.style.display = DisplayStyle.Flex;
            }
            else
            {
                refs.FaultCount.style.display = DisplayStyle.None;
            }

            if (totalFaults > 0)
            {
                var errTip = faultCount > 0 ? string.Join("\n", faultList) : (firstFault != LeafFault.None ? firstFault.ToString() : $"{totalFaults} fault(s)");
                refs.BindSlot.style.display = DisplayStyle.Flex;
                NativeUi.SetBindSlot(refs.BindSlot, "error", errTip, onClick: null, hoverUnlink: false);
            }
            else if (n.unity != null)
            {
                var uName = NativeUi.UnityTargetLabel(n.unity);
                var direct = n.pair != null;
                refs.BindSlot.style.display = DisplayStyle.Flex;
                NativeUi.SetBindSlot(refs.BindSlot, direct ? "direct" : "inherited", uName, onClick: null, hoverUnlink: false);
            }
            else
            {
                NativeUi.SetBindSlot(refs.BindSlot, null, null);
                refs.BindSlot.style.display = DisplayStyle.None;
            }

            refs.HasStatusTail = isExcluded || isPass || totalFaults > 0 || n.unity != null;
            var showHover = refs.IsHovered;
            refs.HoverActions.style.display = showHover ? DisplayStyle.Flex : DisplayStyle.None;
            refs.StatusTail.style.display = (!showHover && refs.HasStatusTail) ? DisplayStyle.Flex : DisplayStyle.None;

            var tipParts = new List<string>(6);
            if (!string.IsNullOrEmpty(n.name) || !string.IsNullOrEmpty(n.type))
                tipParts.Add(string.IsNullOrEmpty(n.type) ? n.name : $"{n.name} ({n.type})");
            if (isPass) tipParts.Add("Pass-through");
            if (n.skip != null) tipParts.Add("Skipped: " + n.skip);
            if (n.overrideCount > 0) tipParts.Add($"Overrides: {n.overrideCount}");
            if (n.suppressedCount > 0) tipParts.Add($"Suppressed: {n.suppressedCount}");
            if (faultCount > 0) tipParts.Add("Faults:\n" + string.Join("\n", faultList));
            row.tooltip = string.Join("\n", tipParts);
        }
    }

    sealed class FigmaPropsPane
    {
        enum PropsRowKind
        {
            ComponentSummary,
            ComponentsHeader,
            ComponentItem,
            SectionHeader,
            FieldItem,
            FaultItem,
            SuppressedItem,
            RefItem,
            ComponentPropItem,
        }

        sealed class PropsRow
        {
            public PropsRowKind kind;
            public string text;
            public string subtext;
            public string sectionName;
            public bool sectionOpen;
            public Field field;
            public Leaf leaf;
            public SuppressedEntry suppressed;
            public List<object> compRow;
            public List<List<object>> allCompRows;
            public string compKey;
            public string compKind;
            public string compUnity;
            public string refKey;
            public string refLabel;
            public List<object> refRow;
        }

        public VisualElement Root { get; }
        readonly Label headerIconLabel;
        readonly VisualElement headerIcon;
        readonly ToolbarMenu filterMenu;
        readonly VisualElement filterDot;
        readonly VisualElement swapBanner;
        readonly Label multiBanner;
        readonly Label swapLabel;
        readonly Button swapConfirmBtn;
        readonly ListView listView;

        bool overridesOnly;
        bool showSkipped;
        bool showRaw;

        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;
        readonly HashSet<string> collapsedSections = new HashSet<string>();
        readonly List<PropsRow> displayRows = new List<PropsRow>();

        string selectedFieldPath;
        TreeNode currentNode;
        IReadOnlyList<Field> currentFields;
        object currentComponentsInfo;
        IReadOnlyList<SuppressedEntry> currentNodeSuppressed;
        SwapInfo currentSwapInfo;
        object currentComponentProps;
        Func<TreeNode, string, bool> currentIsOwnRule;
        Func<List<object>, bool> currentIsWritableRow;

        public event Action<TreeNode, Field> FieldSelected;
        public event Action<TreeNode, Field, int> FieldBindingSelected;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<TreeNode, string, Vector2> AddComponentRequested;
        public event Action<TreeNode, List<object>, List<List<object>>> RemoveComponentRequested;
        public event Action<TreeNode, string, string, VisualElement> PickRefAssetRequested;
        public event Action<TreeNode, SwapInfo> SwapConfirmRequested;

        public FigmaPropsPane(ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads)
        {
            this.dragPayloads = dragPayloads;

            Root = new VisualElement { name = "f2u-props-pane" };
            Root.AddToClassList("f2u-col");
            Root.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");
            headerIcon = FigmaIcons.CreateIcon(null, NativeUi.IconSize);
            headerIcon.style.display = DisplayStyle.None;
            bar.Add(headerIcon);
            headerIconLabel = new Label();
            headerIconLabel.AddToClassList("f2u-bar-label");
            bar.Add(headerIconLabel);

            filterMenu = new ToolbarMenu { name = "f2u-props-filter" };
            filterMenu.AddToClassList("f2u-filter-menu");
            filterMenu.Add(NativeUi.Icon("FilterByType"));
            filterDot = new VisualElement { pickingMode = PickingMode.Ignore };
            filterDot.AddToClassList("f2u-dot");
            filterDot.style.display = DisplayStyle.None;
            filterMenu.Add(filterDot);
            var filterItems = filterMenu.menu.MenuItems();
            filterItems.Add(new DropdownMenuAction("Overrides Only (O)", _ =>
            {
                overridesOnly = !overridesOnly;
                UpdateFilterMenu();
                RebuildDisplayRows();
            }, _ => overridesOnly ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Show Skipped & Claims", _ =>
            {
                showSkipped = !showSkipped;
                UpdateFilterMenu();
                RebuildDisplayRows();
            }, _ => showSkipped ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Show Raw & Debug", _ =>
            {
                showRaw = !showRaw;
                UpdateFilterMenu();
                RebuildDisplayRows();
            }, _ => showRaw ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuSeparator(""));
            filterItems.Add(new DropdownMenuAction("Reset Filters", _ =>
            {
                overridesOnly = showSkipped = showRaw = false;
                UpdateFilterMenu();
                RebuildDisplayRows();
            }, _ => (overridesOnly || showSkipped || showRaw) ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled));
            UpdateFilterMenu();
            bar.Add(filterMenu);

            Root.Add(bar);

            multiBanner = new Label { pickingMode = PickingMode.Ignore };
            multiBanner.AddToClassList("f2u-multi-banner");
            multiBanner.style.display = DisplayStyle.None;
            Root.Add(multiBanner);

            swapBanner = new VisualElement();
            swapBanner.style.flexDirection = FlexDirection.Row;
            swapBanner.style.alignItems = Align.Center;
            swapBanner.style.paddingLeft = 6f;
            swapBanner.style.paddingRight = 4f;
            swapBanner.style.paddingTop = 3f;
            swapBanner.style.paddingBottom = 3f;
            swapBanner.style.backgroundColor = new Color(0.85f, 0.55f, 0.12f, 0.18f);
            swapBanner.style.borderBottomWidth = 1f;
            swapBanner.style.borderBottomColor = new Color(0.95f, 0.7f, 0.25f, 0.45f);
            swapBanner.style.display = DisplayStyle.None;

            swapLabel = new Label { pickingMode = PickingMode.Ignore };
            swapLabel.style.flexGrow = 1f;
            swapLabel.style.flexShrink = 1f;
            swapLabel.style.overflow = Overflow.Hidden;
            swapLabel.style.textOverflow = TextOverflow.Ellipsis;
            swapLabel.style.whiteSpace = WhiteSpace.NoWrap;
            swapBanner.Add(swapLabel);

            swapConfirmBtn = new Button(() =>
            {
                if (currentNode != null && currentSwapInfo != null && currentSwapInfo.owned)
                    SwapConfirmRequested?.Invoke(currentNode, currentSwapInfo);
            }) { name = "f2u-props-swap-confirm" };
            swapConfirmBtn.AddToClassList("f2u-icon-btn");
            swapConfirmBtn.Add(NativeUi.Icon("Refresh", 0.9f));
            swapConfirmBtn.style.flexShrink = 0f;
            swapBanner.Add(swapConfirmBtn);
            Root.Add(swapBanner);

            listView = new ListView
            {
                name = "f2u-props-list",
                selectionType = SelectionType.None,
                fixedItemHeight = NativeUi.RowHeight,
                itemsSource = displayRows,
                makeItem = MakePropsRow,
                bindItem = BindPropsRow,
            };
            listView.AddToClassList("f2u-scroll");
            Root.Add(listView);
        }

        public void SetMultiSelection(int count, TreeNode focusNode)
        {
            if (count > 1)
            {
                multiBanner.text = focusNode != null ? $"{count} selected · {focusNode.name}" : $"{count} selected";
                multiBanner.style.display = DisplayStyle.Flex;
            }
            else
            {
                multiBanner.style.display = DisplayStyle.None;
            }
        }

        public void Clear()
        {
            currentNode = null;
            currentFields = null;
            currentComponentsInfo = null;
            currentNodeSuppressed = null;
            currentSwapInfo = null;
            currentComponentProps = null;
            selectedFieldPath = null;
            FigmaIcons.SetIconType(headerIcon, null);
            headerIcon.style.display = DisplayStyle.None;
            headerIconLabel.text = "";
            swapBanner.style.display = DisplayStyle.None;
            displayRows.Clear();
            listView.RefreshItems();
        }

        public void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo,
            Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow) =>
            ShowFields(node, fields, componentsInfo, isOwnRule, isWritableRow, null, node?.swap, null);

        public void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo,
            Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow,
            IReadOnlyList<SuppressedEntry> nodeSuppressed, SwapInfo swapInfo, object componentProps)
        {
            var sameNode = currentNode?.id == node?.id;
            if (!sameNode) selectedFieldPath = null;
            currentNode = node;
            currentFields = fields;
            currentComponentsInfo = componentsInfo;
            currentNodeSuppressed = nodeSuppressed;
            currentSwapInfo = swapInfo ?? node?.swap;
            currentComponentProps = componentProps;
            currentIsOwnRule = isOwnRule;
            currentIsWritableRow = isWritableRow;

            if (node == null)
            {
                Clear();
                return;
            }

            FigmaIcons.SetIconType(headerIcon, node.type);
            headerIcon.style.display = DisplayStyle.Flex;
            headerIconLabel.text = node.name ?? "";

            if (currentSwapInfo != null)
            {
                var fromLabel = !string.IsNullOrEmpty(currentSwapInfo.from) ? NativeUi.UnityTargetLabel(currentSwapInfo.from) : "Old Prefab";
                var toLabel = !string.IsNullOrEmpty(currentSwapInfo.to) ? NativeUi.UnityTargetLabel(currentSwapInfo.to) : "New Prefab";
                swapLabel.text = $"Swap: {fromLabel} → {toLabel} (keep {currentSwapInfo.keepCount}, drop {currentSwapInfo.dropCount})";
                swapLabel.tooltip = swapLabel.text;
                swapConfirmBtn.SetEnabled(currentSwapInfo.owned);
                swapConfirmBtn.tooltip = currentSwapInfo.owned ? "Replace prefab instance and migrate overrides" : "Target object is not owned by Roundtrip";
                swapBanner.style.display = DisplayStyle.Flex;
            }
            else
            {
                swapBanner.style.display = DisplayStyle.None;
            }

            RebuildDisplayRows();
        }

        static bool IsIdentityMatrixField(Field f) =>
            f != null
            && f.path != null
            && f.path.StartsWith("transform.m", StringComparison.Ordinal)
            && f.path != "transform.m02"
            && f.path != "transform.m12"
            && (f.pairs == null || f.pairs.Count == 0)
            && f.value is double m
            && m == (f.path == "transform.m00" || f.path == "transform.m11" ? 1 : 0);

        static bool IsOverriddenField(Field f)
        {
            if (f == null || string.IsNullOrEmpty(f.overrideSource)) return false;
            return f.overrideSource == "overridden"
                || f.overrideSource == "derived-layout"
                || f.overrideSource == "component-prop"
                || f.overrideSource == "swapped";
        }

        static bool IsTemplateDomainFault(Leaf l) =>
            l?.resolution != null && l.resolution.fault == LeafFault.Domain && Land.IsTemplateRow(l);

        public void ToggleOverridesOnly()
        {
            overridesOnly = !overridesOnly;
            UpdateFilterMenu();
            RebuildDisplayRows();
        }

        void UpdateFilterMenu()
        {
            var any = overridesOnly || showSkipped || showRaw;
            filterDot.style.display = any ? DisplayStyle.Flex : DisplayStyle.None;
            filterMenu.EnableInClassList("f2u-filter-menu--active", any);
            var active = new List<string>(3);
            if (overridesOnly) active.Add("Overrides");
            if (showSkipped) active.Add("Skipped");
            if (showRaw) active.Add("Raw");
            filterMenu.tooltip = active.Count > 0
                ? $"Filters: {string.Join(", ", active)} (O)"
                : NativeUi.Tip("Filters", "O");
        }

        void RebuildDisplayRows()
        {
            displayRows.Clear();
            if (currentNode == null)
            {
                listView.RefreshItems();
                return;
            }

            // 1. Components block
            if (currentComponentsInfo != null)
            {
                var key = currentComponentsInfo.At("key").Str();
                var kind = currentComponentsInfo.At("kind").Str();
                if (kind == "none" || kind == "pass" || kind == "object")
                {
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.ComponentSummary,
                        compKey = key,
                        compKind = kind,
                        compUnity = currentComponentsInfo.At("unity").Str(),
                    });
                }
                else
                {
                    var rows = currentComponentsInfo.At("rows").Arr().Select(r => r.Arr()).ToList();
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.ComponentsHeader,
                        compKey = key,
                        text = $"Components ({rows.Count})",
                    });
                    foreach (var r in rows)
                    {
                        displayRows.Add(new PropsRow
                        {
                            kind = PropsRowKind.ComponentItem,
                            compRow = r,
                            allCompRows = rows,
                        });
                    }
                }
            }

            // 2. Fields grouped by section (downstream filters applied here — zero silent upstream drops!)
            if (currentFields != null)
            {
                var bySection = new Dictionary<string, List<Field>>();
                foreach (var f in currentFields)
                {
                    if (!showRaw && IsIdentityMatrixField(f)) continue;
                    if (!showRaw && string.Equals(f.overrideSource, "synthetic", StringComparison.Ordinal) && (f.pairs == null || f.pairs.Count == 0)) continue;
                    if (overridesOnly && !IsOverriddenField(f)) continue;

                    var sec = f.section ?? "Other";
                    if (!bySection.TryGetValue(sec, out var list))
                    {
                        list = new List<Field>();
                        bySection[sec] = list;
                    }
                    list.Add(f);
                }

                var orderedSections = bySection
                    .OrderBy(kv => kv.Value.Count > 0 ? kv.Value[0].sectionOrder : 99)
                    .ThenBy(kv => kv.Key, StringComparer.Ordinal);

                foreach (var kv in orderedSections)
                {
                    var secName = kv.Key;
                    var isOpen = !collapsedSections.Contains(secName);
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.SectionHeader,
                        sectionName = secName,
                        sectionOpen = isOpen,
                        text = $"{secName} ({kv.Value.Count})",
                    });
                    if (!isOpen) continue;

                    foreach (var f in kv.Value)
                    {
                        displayRows.Add(new PropsRow
                        {
                            kind = PropsRowKind.FieldItem,
                            field = f,
                        });

                        if (f.pairs != null)
                        {
                            foreach (var l in f.pairs)
                            {
                                if (IsTemplateDomainFault(l))
                                {
                                    if (showSkipped)
                                    {
                                        displayRows.Add(new PropsRow
                                        {
                                            kind = PropsRowKind.SuppressedItem,
                                            field = f,
                                            leaf = l,
                                            text = $"[template-domain] {NativeUi.UnityTargetLabel(l.Unity)}.{l.Property}",
                                            subtext = l.resolution?.detail ?? "template row domain mismatch",
                                        });
                                    }
                                    continue;
                                }
                                if (l.resolution != null && l.resolution.driven)
                                {
                                    if (showSkipped)
                                    {
                                        displayRows.Add(new PropsRow
                                        {
                                            kind = PropsRowKind.SuppressedItem,
                                            field = f,
                                            leaf = l,
                                            text = $"[claimed] {NativeUi.UnityTargetLabel(l.Unity)}.{l.Property}",
                                            subtext = l.resolution.drivenReason ?? "driven by Unity component",
                                        });
                                    }
                                    continue;
                                }
                                if (!Land.VisibleFault(l)) continue;
                                displayRows.Add(new PropsRow
                                {
                                    kind = PropsRowKind.FaultItem,
                                    field = f,
                                    leaf = l,
                                    text = $"{NativeUi.UnityTargetLabel(l.Unity)}.{l.Property} — {l.resolution.detail}",
                                });
                            }
                        }

                        if (showSkipped && f.suppressed != null && f.suppressed.Count > 0)
                        {
                            foreach (var sup in f.suppressed)
                            {
                                var target = !string.IsNullOrEmpty(sup.target) ? NativeUi.UnityTargetLabel(sup.target) : "";
                                var prop = !string.IsNullOrEmpty(sup.tattr) ? "." + sup.tattr : "";
                                var why = !string.IsNullOrEmpty(sup.reason) ? sup.reason : (!string.IsNullOrEmpty(sup.by) ? "by " + sup.by : "");
                                displayRows.Add(new PropsRow
                                {
                                    kind = PropsRowKind.SuppressedItem,
                                    field = f,
                                    suppressed = sup,
                                    text = $"[{sup.kind ?? "suppressed"}] {target}{prop}",
                                    subtext = why,
                                });
                            }
                        }

                        if (f.refs != null)
                        {
                            foreach (var r in f.refs)
                            {
                                if (r.rows.Count == 0)
                                {
                                    displayRows.Add(new PropsRow
                                    {
                                        kind = PropsRowKind.RefItem,
                                        field = f,
                                        refKey = r.key,
                                        refLabel = r.label,
                                        refRow = null,
                                    });
                                }
                                else
                                {
                                    foreach (var rr in r.rows)
                                    {
                                        displayRows.Add(new PropsRow
                                        {
                                            kind = PropsRowKind.RefItem,
                                            field = f,
                                            refKey = r.key,
                                            refLabel = r.label,
                                            refRow = rr,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 3. Top-level node suppressed items (when Show Skipped & Claims is ON)
            if (showSkipped && currentNodeSuppressed != null && currentNodeSuppressed.Count > 0)
            {
                var secName = "Skipped & Claims";
                var isOpen = !collapsedSections.Contains(secName);
                displayRows.Add(new PropsRow
                {
                    kind = PropsRowKind.SectionHeader,
                    sectionName = secName,
                    sectionOpen = isOpen,
                    text = $"{secName} ({currentNodeSuppressed.Count})",
                });
                if (isOpen)
                {
                    foreach (var sup in currentNodeSuppressed)
                    {
                        var attrPart = !string.IsNullOrEmpty(sup.attr) ? sup.attr : (sup.source ?? "");
                        var targetPart = !string.IsNullOrEmpty(sup.target) ? " → " + NativeUi.UnityTargetLabel(sup.target) + (!string.IsNullOrEmpty(sup.tattr) ? "." + sup.tattr : "") : "";
                        var why = !string.IsNullOrEmpty(sup.reason) ? sup.reason : (!string.IsNullOrEmpty(sup.by) ? "by " + sup.by : "");
                        displayRows.Add(new PropsRow
                        {
                            kind = PropsRowKind.SuppressedItem,
                            suppressed = sup,
                            text = $"[{sup.kind ?? "suppressed"}] {attrPart}{targetPart}",
                            subtext = why,
                        });
                    }
                }
            }

            // 4. ComponentProps (when Show Raw & Identity is ON)
            if (showRaw && currentComponentProps is Dictionary<string, object> cpDict && cpDict.Count > 0)
            {
                var secName = "Component Props";
                var isOpen = !collapsedSections.Contains(secName);
                displayRows.Add(new PropsRow
                {
                    kind = PropsRowKind.SectionHeader,
                    sectionName = secName,
                    sectionOpen = isOpen,
                    text = $"{secName} ({cpDict.Count})",
                });
                if (isOpen)
                {
                    foreach (var kv in cpDict)
                    {
                        displayRows.Add(new PropsRow
                        {
                            kind = PropsRowKind.ComponentPropItem,
                            text = kv.Key,
                            subtext = Json.Write(kv.Value),
                        });
                    }
                }
            }

            listView.RefreshItems();
        }

        sealed class PropsRowRefs
        {
            public PropsRow Item;
            public Label Arrow;
            public Image Icon;
            public Label Primary;
            public VisualElement ValueBox;
            public Toggle BoolVal;
            public ColorField ColorVal;
            public Label TextVal;
            public Image NullVal;
            public Button RefBtn;
            public Image RefIcon;
            public Label RefLabel;
            public ToolbarButton AddCompBtn;
            public VisualElement BindSlot;
            public Action OnAddComponent;
            public Action OnRefClick;
        }

        VisualElement MakePropsRow()
        {
            var host = new VisualElement();
            host.AddToClassList("f2u-row");
            host.style.minHeight = NativeUi.RowHeight;
            host.style.paddingLeft = 4f;
            host.style.paddingRight = 2f;

            var refs = new PropsRowRefs();
            host.userData = refs;

            var arrow = new Label { pickingMode = PickingMode.Ignore };
            arrow.style.width = 12f;
            arrow.style.unityTextAlign = TextAnchor.MiddleCenter;
            arrow.AddToClassList("f2u-muted");
            host.Add(arrow);
            refs.Arrow = arrow;

            var icon = NativeUi.TextureIcon(null);
            icon.style.marginRight = 4f;
            host.Add(icon);
            refs.Icon = icon;

            var primary = new Label { pickingMode = PickingMode.Ignore };
            host.Add(primary);
            refs.Primary = primary;

            var refBtn = new Button();
            refBtn.AddToClassList("f2u-ref-btn");
            var refIcon = NativeUi.Icon(null);
            refBtn.Add(refIcon);
            var refLabel = new Label { pickingMode = PickingMode.Ignore };
            refBtn.Add(refLabel);
            refBtn.clicked += () => refs.OnRefClick?.Invoke();
            refBtn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            host.Add(refBtn);
            refs.RefBtn = refBtn;
            refs.RefIcon = refIcon;
            refs.RefLabel = refLabel;

            var valBox = new VisualElement { pickingMode = PickingMode.Ignore };
            valBox.AddToClassList("f2u-field-val");
            var nullVal = NativeUi.Icon("TestIgnored");
            var boolVal = new Toggle { pickingMode = PickingMode.Ignore };
            boolVal.SetEnabled(false);
            var colorVal = MakeColorField(Color.clear);
            var textVal = new Label { pickingMode = PickingMode.Ignore };
            textVal.AddToClassList("f2u-muted");
            valBox.Add(nullVal);
            valBox.Add(boolVal);
            valBox.Add(colorVal);
            valBox.Add(textVal);
            host.Add(valBox);
            refs.ValueBox = valBox;
            refs.NullVal = nullVal;
            refs.BoolVal = boolVal;
            refs.ColorVal = colorVal;
            refs.TextVal = textVal;

            var addBtn = new ToolbarButton { tooltip = "Add Component" };
            addBtn.style.marginLeft = StyleKeyword.Auto;
            addBtn.Add(NativeUi.Icon("Toolbar Plus"));
            addBtn.clicked += () => refs.OnAddComponent?.Invoke();
            addBtn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            host.Add(addBtn);
            refs.AddCompBtn = addBtn;

            var bindSlot = NativeUi.CreateBindSlot();
            NativeUi.WireBindSlotClick(bindSlot);
            host.Add(bindSlot);
            refs.BindSlot = bindSlot;

            FigmaDragHelper.AttachDrag(host, dragPayloads,
                () => refs.Item != null && refs.Item.kind == PropsRowKind.FieldItem && refs.Item.field != null && currentNode != null
                    ? new[] { FigmaDragHelper.LeafDrag, currentNode.id, refs.Item.field.path }
                    : null,
                () =>
                {
                    var pr = refs.Item;
                    if (pr == null) return;
                    if (pr.kind == PropsRowKind.SectionHeader)
                    {
                        if (collapsedSections.Contains(pr.sectionName)) collapsedSections.Remove(pr.sectionName);
                        else collapsedSections.Add(pr.sectionName);
                        RebuildDisplayRows();
                    }
                    else if (pr.kind == PropsRowKind.FieldItem && pr.field != null && currentNode != null)
                    {
                        selectedFieldPath = pr.field.path;
                        listView.RefreshItems();
                        FieldSelected?.Invoke(currentNode, pr.field);
                    }
                });

            return host;
        }

        static void ResetPropsRow(VisualElement host, PropsRowRefs refs)
        {
            host.RemoveFromClassList("f2u-row--selected");
            host.RemoveFromClassList("f2u-row--dim");
            host.style.borderLeftWidth = 0f;
            host.style.paddingLeft = 4f;
            host.style.opacity = 1f;
            host.tooltip = null;

            refs.Arrow.style.display = DisplayStyle.None;
            refs.Icon.style.display = DisplayStyle.None;
            refs.Primary.style.display = DisplayStyle.None;
            refs.Primary.ClearClassList();
            refs.Primary.style.unityFontStyleAndWeight = FontStyle.Normal;
            refs.Primary.style.opacity = 1f;
            refs.Primary.style.color = StyleKeyword.Null;
            refs.Primary.tooltip = null;
            refs.RefBtn.style.display = DisplayStyle.None;
            refs.ValueBox.style.display = DisplayStyle.None;
            refs.AddCompBtn.style.display = DisplayStyle.None;
            refs.BindSlot.style.display = DisplayStyle.None;
            refs.OnAddComponent = null;
            refs.OnRefClick = null;
        }

        static void BindValueBox(PropsRowRefs refs, object v)
        {
            refs.ValueBox.style.display = DisplayStyle.Flex;
            refs.NullVal.style.display = DisplayStyle.None;
            refs.BoolVal.style.display = DisplayStyle.None;
            refs.ColorVal.style.display = DisplayStyle.None;
            refs.TextVal.style.display = DisplayStyle.None;

            switch (v)
            {
                case null:
                    refs.NullVal.style.display = DisplayStyle.Flex;
                    return;
                case bool b:
                    refs.BoolVal.SetValueWithoutNotify(b);
                    refs.BoolVal.style.display = DisplayStyle.Flex;
                    return;
                case string s:
                    refs.TextVal.text = s.Length > 48 ? s.Substring(0, 48) + "…" : s;
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    return;
                case Dictionary<string, object> o when o.ContainsKey("r") && o.ContainsKey("g"):
                    refs.ColorVal.SetValueWithoutNotify(Rgba(o));
                    refs.ColorVal.style.display = DisplayStyle.Flex;
                    return;
                case List<object> l:
                    var solid = l.LastOrDefault(p => p.At("type").Str() == "SOLID" && !(p.At("visible") is bool vis && !vis));
                    if (solid != null)
                    {
                        refs.ColorVal.SetValueWithoutNotify(Rgba(PaintColor(solid)));
                        refs.ColorVal.style.display = DisplayStyle.Flex;
                        return;
                    }
                    refs.TextVal.text = $"[{l.Count}]";
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    return;
                case double d:
                    refs.TextVal.text = d.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture);
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    return;
                default:
                    var j = Json.Write(v);
                    refs.TextVal.text = j.Length > 48 ? j.Substring(0, 48) + "…" : j;
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    return;
            }
        }

        void BindPropsRow(VisualElement host, int idx)
        {
            var item = displayRows[idx];
            var refs = (PropsRowRefs)host.userData;
            refs.Item = item;
            ResetPropsRow(host, refs);

            switch (item.kind)
            {
                case PropsRowKind.ComponentSummary:
                {
                    var iconName = item.compKind == "none" ? "TestIgnored" : item.compKind == "pass" ? "d_FilterByLabel" : "Prefab Icon";
                    refs.Icon.image = EditorGUIUtility.IconContent(iconName).image;
                    refs.Icon.style.display = DisplayStyle.Flex;
                    var compLabel = NativeUi.UnityTargetLabel(item.compUnity);
                    refs.Primary.text = item.compKind == "none" ? "Excluded"
                        : item.compKind == "pass" ? "Pass-through"
                        : !string.IsNullOrEmpty(compLabel) ? compLabel : "Prefab";
                    refs.Primary.tooltip = string.IsNullOrEmpty(item.compUnity)
                        ? item.compKey
                        : $"{compLabel}\n{item.compKey}\n{item.compUnity}";
                    refs.Primary.AddToClassList("f2u-muted");
                    refs.Primary.style.display = DisplayStyle.Flex;
                    break;
                }
                case PropsRowKind.ComponentsHeader:
                {
                    refs.Primary.text = item.text;
                    refs.Primary.AddToClassList("f2u-name");
                    refs.Primary.style.unityFontStyleAndWeight = FontStyle.Bold;
                    refs.Primary.style.display = DisplayStyle.Flex;

                    var capturedKey = item.compKey;
                    refs.OnAddComponent = () =>
                    {
                        if (currentNode != null)
                            AddComponentRequested?.Invoke(currentNode, capturedKey, refs.AddCompBtn.worldBound.position);
                    };
                    refs.AddCompBtn.style.display = DisplayStyle.Flex;
                    break;
                }
                case PropsRowKind.ComponentItem:
                {
                    host.style.paddingLeft = 10f;
                    var r = item.compRow;
                    var t = Apply.TypeOf(r[2] as string);
                    refs.Icon.image = t != null ? EditorGUIUtility.ObjectContent(null, t).image : null;
                    refs.Icon.style.display = DisplayStyle.Flex;

                    refs.Primary.text = Apply.TypeName(r[2] as string);
                    refs.Primary.AddToClassList("f2u-name");
                    refs.Primary.style.display = DisplayStyle.Flex;

                    var writable = currentIsWritableRow != null && currentIsWritableRow(r);
                    var captured = r;
                    var allRows = item.allCompRows;
                    refs.BindSlot.style.display = DisplayStyle.Flex;
                    NativeUi.SetBindSlot(refs.BindSlot, writable ? "direct" : "inherited", r[0] as string,
                        writable ? (Action)(() => RemoveComponentRequested?.Invoke(currentNode, captured, allRows)) : null, hoverUnlink: writable);
                    break;
                }
                case PropsRowKind.SectionHeader:
                {
                    refs.Arrow.text = item.sectionOpen ? "▾" : "▸";
                    refs.Arrow.style.display = DisplayStyle.Flex;
                    refs.Primary.text = item.text;
                    refs.Primary.AddToClassList("f2u-name");
                    refs.Primary.style.unityFontStyleAndWeight = FontStyle.Bold;
                    refs.Primary.style.opacity = 0.85f;
                    refs.Primary.style.display = DisplayStyle.Flex;
                    break;
                }
                case PropsRowKind.FieldItem:
                {
                    var f = item.field;
                    host.EnableInClassList("f2u-row--selected", f.path == selectedFieldPath);

                    var isOverride = IsOverriddenField(f);
                    var isInherited = string.Equals(f.overrideSource, "inherited", StringComparison.Ordinal);
                    if (isOverride)
                    {
                        host.style.borderLeftWidth = 2f;
                        host.style.borderLeftColor = new Color(0.28f, 0.58f, 0.95f, 1f);
                        host.style.paddingLeft = 6f;
                    }
                    else
                    {
                        host.style.paddingLeft = 8f;
                    }
                    if (isInherited) host.style.opacity = 0.62f;

                    var tip = string.IsNullOrEmpty(f.overrideSource) ? f.path : $"{f.path} ({f.overrideSource})";
                    if (!string.IsNullOrEmpty(f.displayValue) && f.value != null)
                        tip = $"{tip}\nRaw: {f.value}";
                    refs.Primary.text = f.label ?? f.path;
                    refs.Primary.tooltip = tip;
                    refs.Primary.AddToClassList("f2u-field-key");
                    if (isOverride) refs.Primary.style.unityFontStyleAndWeight = FontStyle.Bold;
                    refs.Primary.style.display = DisplayStyle.Flex;

                    BindValueBox(refs, string.IsNullOrEmpty(f.displayValue) ? f.value : f.displayValue);

                    refs.BindSlot.style.display = DisplayStyle.Flex;
                    ApplyFieldBindSlot(currentNode, f, refs.BindSlot, currentIsWritableRow);
                    host.tooltip = tip;
                    break;
                }
                case PropsRowKind.FaultItem:
                {
                    host.style.paddingLeft = 14f;
                    refs.Primary.text = item.text;
                    refs.Primary.tooltip = item.text;
                    refs.Primary.AddToClassList("f2u-fault-line");
                    refs.Primary.style.display = DisplayStyle.Flex;
                    host.tooltip = item.text;
                    break;
                }
                case PropsRowKind.SuppressedItem:
                {
                    host.style.paddingLeft = 14f;
                    host.style.opacity = 0.72f;
                    refs.Primary.text = item.text;
                    refs.Primary.AddToClassList("f2u-name");
                    refs.Primary.style.color = new Color(0.85f, 0.68f, 0.35f, 1f);
                    refs.Primary.style.display = DisplayStyle.Flex;
                    if (!string.IsNullOrEmpty(item.subtext))
                    {
                        refs.ValueBox.style.display = DisplayStyle.Flex;
                        refs.NullVal.style.display = DisplayStyle.None;
                        refs.BoolVal.style.display = DisplayStyle.None;
                        refs.ColorVal.style.display = DisplayStyle.None;
                        refs.TextVal.text = "— " + item.subtext;
                        refs.TextVal.style.display = DisplayStyle.Flex;
                    }
                    host.tooltip = string.IsNullOrEmpty(item.subtext) ? item.text : item.text + "\n" + item.subtext;
                    break;
                }
                case PropsRowKind.RefItem:
                {
                    host.style.paddingLeft = 16f;
                    var f = item.field;
                    var refKey = item.refKey;
                    refs.RefBtn.style.display = DisplayStyle.Flex;
                    refs.OnRefClick = () => PickRefAssetRequested?.Invoke(currentNode, f.path, refKey, refs.RefBtn);
                    refs.RefLabel.ClearClassList();
                    if (item.refRow == null)
                    {
                        refs.RefBtn.tooltip = string.IsNullOrEmpty(item.refLabel) ? refKey : $"{item.refLabel}\n{refKey}";
                        refs.RefIcon.image = EditorGUIUtility.IconContent("Search Icon").image;
                        refs.RefLabel.text = string.IsNullOrEmpty(item.refLabel) ? "Pick Asset…" : $"Pick Asset: {item.refLabel}";
                        refs.RefLabel.AddToClassList("f2u-muted");
                    }
                    else
                    {
                        var rr = item.refRow;
                        var gid = rr[2] as string;
                        var assetName = NativeUi.UnityTargetLabel(gid);
                        var assetObj = Apply.Resolve(gid);
                        var assetPath = assetObj != null ? AssetDatabase.GetAssetPath(assetObj) : null;
                        var objIcon = (!string.IsNullOrEmpty(assetPath) ? AssetDatabase.GetCachedIcon(assetPath) : null)
                            ?? (assetObj != null ? EditorGUIUtility.ObjectContent(assetObj, assetObj.GetType()).image : null)
                            ?? EditorGUIUtility.IconContent("Prefab Icon").image;
                        refs.RefIcon.image = objIcon;
                        refs.RefLabel.text = assetObj != null ? $"{assetName} ({assetObj.GetType().Name})" : assetName;
                        refs.RefBtn.tooltip = string.IsNullOrEmpty(assetPath) ? $"{assetName}\n{refKey}" : $"{assetName}\n{assetPath}\n{refKey}";
                        refs.RefLabel.AddToClassList("f2u-name");

                        refs.BindSlot.style.display = DisplayStyle.Flex;
                        var writable = currentIsWritableRow != null && currentIsWritableRow(rr);
                        var declared = rr;
                        NativeUi.SetBindSlot(refs.BindSlot, writable ? "direct" : "inherited", refKey,
                            writable ? (Action)(() => UnpairRequested?.Invoke(currentNode, declared)) : null, hoverUnlink: writable);
                    }
                    break;
                }
                case PropsRowKind.ComponentPropItem:
                {
                    host.style.paddingLeft = 10f;
                    refs.Primary.text = item.text;
                    refs.Primary.AddToClassList("f2u-field-key");
                    refs.Primary.style.display = DisplayStyle.Flex;
                    refs.ValueBox.style.display = DisplayStyle.Flex;
                    refs.NullVal.style.display = DisplayStyle.None;
                    refs.BoolVal.style.display = DisplayStyle.None;
                    refs.ColorVal.style.display = DisplayStyle.None;
                    refs.TextVal.text = item.subtext;
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    host.tooltip = item.text + " = " + item.subtext;
                    break;
                }
            }
        }

        void ApplyFieldBindSlot(TreeNode n, Field f, VisualElement slot,
            Func<List<object>, bool> isWritableRow)
        {
            if (f.pairs == null || f.pairs.Count == 0)
            {
                NativeUi.SetBindSlot(slot, null, null);
                return;
            }
            var hasError = false;
            var entries = new List<(Leaf leaf, string label, bool writable)>();
            foreach (var l in f.pairs)
            {
                if (IsTemplateDomainFault(l) && !showSkipped) continue;
                if (Land.VisibleFault(l) && !IsTemplateDomainFault(l)) hasError = true;
                var declared = l.declared ?? l.pair;
                var writable = declared != null && isWritableRow != null && isWritableRow(declared);
                var targetName = NativeUi.UnityTargetLabel(l.Unity);
                var label = string.IsNullOrEmpty(l.Property) ? targetName : targetName + "." + l.Property;
                entries.Add((l, label, writable));
            }
            if (entries.Count == 0)
            {
                NativeUi.SetBindSlot(slot, null, null);
                return;
            }

            var writableEntries = entries.Where(x => x.writable).ToList();
            var tip = string.Join("\n", entries.Select(x => x.label));
            var visualState = hasError ? "error" : (writableEntries.Count > 0 ? "direct" : "inherited");

            if (entries.Count == 1 && entries[0].writable)
            {
                var decl = entries[0].leaf.declared ?? entries[0].leaf.pair;
                NativeUi.SetBindSlot(slot, visualState, tip, () => UnpairRequested?.Invoke(n, decl), hoverUnlink: true);
            }
            else if (entries.Count > 1)
            {
                NativeUi.SetBindSlot(slot, visualState, tip, () =>
                {
                    var menu = new GenericMenu();
                    for (var i = 0; i < entries.Count; i++)
                    {
                        var idx = i;
                        menu.AddItem(new GUIContent(NativeUi.SafeMenuText(entries[i].label)), false, () =>
                        {
                            selectedFieldPath = f.path;
                            listView.RefreshItems();
                            FieldBindingSelected?.Invoke(n, f, idx);
                        });
                    }
                    if (writableEntries.Count > 0)
                    {
                        menu.AddSeparator("");
                        foreach (var we in writableEntries)
                        {
                            var decl = we.leaf.declared ?? we.leaf.pair;
                            menu.AddItem(new GUIContent("Unbind " + NativeUi.SafeMenuText(we.label)), false,
                                () => UnpairRequested?.Invoke(n, decl));
                        }
                    }
                    menu.ShowAsContext();
                }, hoverUnlink: false);
            }
            else
            {
                NativeUi.SetBindSlot(slot, visualState, tip, () =>
                {
                    selectedFieldPath = f.path;
                    listView.RefreshItems();
                    FieldSelected?.Invoke(n, f);
                }, hoverUnlink: false);
            }
        }

        static ColorField MakeColorField(Color c)
        {
            var cf = new ColorField
            {
                value = c,
                showEyeDropper = false,
                showAlpha = true,
                pickingMode = PickingMode.Ignore,
            };
            cf.SetEnabled(false);
            cf.style.flexGrow = 1f;
            cf.style.maxWidth = EditorGUIUtility.singleLineHeight * 4f;
            return cf;
        }

        static Color Rgba(Dictionary<string, object> o) => new Color(
            (float)o.At("r").Num(),
            (float)o.At("g").Num(),
            (float)o.At("b").Num(),
            o.At("a") is double a ? (float)a : 1f);

        static Dictionary<string, object> PaintColor(object paint)
        {
            var c = new Dictionary<string, object>(paint.At("color").Obj() ?? new Dictionary<string, object>());
            var op = paint.At("opacity") is double o ? o : 1.0;
            c["a"] = (c.At("a") is double a ? a : 1.0) * op;
            return c;
        }
    }
}

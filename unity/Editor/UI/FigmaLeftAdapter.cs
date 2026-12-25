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
            Func<object> boundItem, Func<string[]> payloadFactory, Action<PointerUpEvent> onClick)
        {
            table.AddOrUpdate(el, payloadFactory);
            // A virtualized row can be rebound between pointer down and up.
            object pressedItem = null;
            var origin = Vector2.zero;

            el.RegisterCallback<PointerDownEvent>(e =>
            {
                pressedItem = e.button == 0 ? boundItem() : null;
                origin = e.position;
            });
            el.RegisterCallback<PointerMoveEvent>(e =>
            {
                if (pressedItem == null) return;
                if ((e.pressedButtons & 1) == 0 || !ReferenceEquals(pressedItem, boundItem()))
                {
                    pressedItem = null;
                    return;
                }
                if (e.ctrlKey || e.commandKey || e.shiftKey) return;
                if (((Vector2)e.position - origin).sqrMagnitude < 36f) return;
                pressedItem = null;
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
                var fire = pressedItem != null && ReferenceEquals(pressedItem, boundItem());
                pressedItem = null;
                if (fire) onClick?.Invoke(e);
            });
            el.RegisterCallback<PointerCancelEvent>(_ => pressedItem = null);
            el.RegisterCallback<DragExitedEvent>(_ => pressedItem = null);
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
        readonly ToolbarMenu pageMenu;
        readonly Dictionary<string, string> pageLabels = new Dictionary<string, string>();
        string pageId, pageSource;
        readonly Label countLabel;
        readonly VisualElement batchBar;
        readonly Label batchCountLabel;
        readonly Button batchInvertBtn;
        readonly Button batchSkipBtn;
        readonly Button batchGenBtn;
        readonly Button batchUnpairBtn;
        readonly Button batchClearBtn;
        readonly ListView listView;
        readonly VisualElement emptyFilterBox;
        readonly VisualElement emptyDocBox;

        readonly List<TreeNode> allNodes = new List<TreeNode>();
        readonly List<TreeNode> shownNodes = new List<TreeNode>();
        readonly Dictionary<string, TreeNode> byId = new Dictionary<string, TreeNode>();
        readonly HashSet<string> collapsed = new HashSet<string>();
        readonly HashSet<string> knownNodeIds = new HashSet<string>(StringComparer.Ordinal);
        readonly HashSet<string> selectedIds = new HashSet<string>(StringComparer.Ordinal);
        readonly HashSet<string> matchedIds = new HashSet<string>(StringComparer.Ordinal);
        readonly List<string> visibleMatchedIds = new List<string>();
        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;

        IReadOnlyDictionary<string, LeafFault> keyStates = new Dictionary<string, LeafFault>();
        IReadOnlyDictionary<string, List<string>> keyFaultDetails = new Dictionary<string, List<string>>();
        Func<TreeNode, string, bool> isOwnRule = (_, __) => false;
        Func<List<object>, bool> isRowWritable = _ => false;

        bool hasDocTree;
        bool hadDepth1;
        bool isFilteredView;
        bool facetPaired;
        bool facetUnpaired;
        bool facetPass;
        bool facetExcluded;
        bool facetFaults;
        bool hidePassThrough;
        string focusId;
        string anchorId;
        string litKey;
        string hoveredNodeId;
        VisualElement keyPanelRoot;
        IVisualElementScheduledItem pendingScroll;
        int writablePairCount;
        SkipDescriptor bulkSkip;

        public int SelectedCount => selectedIds.Count;
        public TreeNode FocusedNode => IsSelected(focusId) ? FindNode(focusId) : null;
        internal int GeneratableCount { get; private set; }
        internal string GenerateTooltip { get; private set; }
        internal string SelectionSummary { get; private set; }
        internal TreeNode FindNode(string id) => !string.IsNullOrEmpty(id) && byId.TryGetValue(id, out var n) ? n : null;
        internal int TotalCount => allNodes.Count;
        internal int ShownCount => shownNodes.Count;
        internal bool IsSelected(string id) => !string.IsNullOrEmpty(id) && selectedIds.Contains(id);
        internal bool TryGetRowNode(object userData, out TreeNode node)
        {
            node = (userData as TreeRowRefs)?.Node;
            return node != null;
        }
        internal bool IsWritableRow(List<object> row) => row != null && isRowWritable(row);

        // Conflicts come from the resolver. Match the complete source key, never a display name.
        readonly Dictionary<string, string[]> prefabChoices = new Dictionary<string, string[]>();
        public event Action<TreeNode, DropdownMenu> PrefabMenu;
        public event Action<TreeNode, string, string[], Vector2> ChoosePrefab;
        public void SetPrefabConflicts(IEnumerable<object> conflicts)
        {
            prefabChoices.Clear();
            foreach (var c in conflicts)
            {
                var key = c.At("key").Str();
                if (string.IsNullOrEmpty(key)) continue;
                var ids = c.At("targets").Arr().Select(v => v.Str())
                    .Where(id => id != null && id.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal))
                    .Distinct().ToArray();
                if (ids.Length > 1 && ids.All(id => Apply.Resolve(id) is GameObject go
                    && !go.transform.parent && PrefabUtility.IsPartOfPrefabAsset(go)))
                    prefabChoices[key] = ids;
            }
        }
        public string ConflictKey(TreeNode n) => prefabChoices.Count == 0 ? null : n?.names.Find(prefabChoices.ContainsKey);
        public void ConfirmPrefab(string key, string target)
        {
            if (prefabChoices.TryGetValue(key, out var choices) && choices.Contains(target))
                prefabChoices.Remove(key);
        }

        public event Action<TreeNode> NodeSelected;
        public event Action<int, TreeNode> SelectionChanged;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<TreeNode, bool> PassThroughRequested;
        public event Action<TreeNode, bool> ExcludeRequested;
        public event Action<TreeNode, string> ScopeTransitionRequested;
        public event Action<TreeNode> GenerateNodeRequested;
        public event Action<TreeNode> JumpToUnityRequested;
        public event Action<TreeNode, SwapInfo> SwapConfirmRequested;
        public event Action OpenDocRequested;
        public event Action<string> DocumentDropped;
        public event Action OpenDefaultDocRequested;
        public event Action<IReadOnlyList<TreeNode>, bool> BulkPassThroughRequested;
        public event Action<IReadOnlyList<TreeNode>, bool> BulkExcludeRequested;
        public event Action<IReadOnlyList<TreeNode>, string> BulkScopeTransitionRequested;
        public event Action<IReadOnlyList<TreeNode>> BulkGenerateRequested;
        public event Action<IReadOnlyList<TreeNode>> BulkUnpairRequested;

        public FigmaTreePane(ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads, Func<List<object>, bool> isRowWritable)
        {
            this.dragPayloads = dragPayloads;
            this.isRowWritable = isRowWritable ?? (_ => false);

            var topContainer = new VisualElement { name = "f2u-tree-pane" };
            topContainer.AddToClassList("f2u-pane");

            pageMenu = new ToolbarMenu { name = "f2u-source-page", text = "All pages",
                tooltip = "Show layers from one Figma page. Shared rules and Sync All still apply to the document." };
            pageMenu.style.display = DisplayStyle.None;
            pageMenu.style.flexShrink = 0;
            topContainer.Add(pageMenu);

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
                tooltip = NativeUi.Tip("Search layer names and text", $"{NativeUi.ModKey}+F"),
            };
            searchField.AddToClassList("f2u-search");
            searchField.RegisterValueChangedCallback(e =>
            {
                var filtering = !string.IsNullOrEmpty(e.newValue?.Trim());
                RebuildShown(expandMatches: filtering, seekSelected: !filtering);
                // A stale scroll offset can hide all but the last few matches.
                if (filtering && shownNodes.Count > 0) listView.ScrollToItem(0);
            });
            bar.Add(searchField);

            filterMenu = new ToolbarMenu { name = "f2u-tree-filter" };
            filterMenu.AddToClassList("f2u-filter-menu");
            filterMenu.Add(NativeUi.Icon("FilterByType"));
            var filterItems = filterMenu.menu.MenuItems();
            filterItems.Add(new DropdownMenuAction("Paired", _ => { facetPaired = !facetPaired; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => facetPaired ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Unpaired", _ => { facetUnpaired = !facetUnpaired; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => facetUnpaired ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Pass-through", _ => { facetPass = !facetPass; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => facetPass ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Excluded", _ => { facetExcluded = !facetExcluded; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => facetExcluded ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuAction("Faults", _ => { facetFaults = !facetFaults; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => facetFaults ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuSeparator(""));
            filterItems.Add(new DropdownMenuAction("Hide Pass-through", _ => { hidePassThrough = !hidePassThrough; UpdateFilterMenu(); RebuildShown(expandMatches: HasActiveFacet(), seekSelected: true); },
                _ => hidePassThrough ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            filterItems.Add(new DropdownMenuSeparator(""));
            filterItems.Add(new DropdownMenuAction("Reset Filters", _ => ResetFilters(),
                _ => (HasSearchQuery || HasActiveFacet() || hidePassThrough) ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled));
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

            batchInvertBtn = NativeUi.CreateHoverIconBtn(
                EditorIconKind.Swap,
                "f2u-batch-invert",
                NativeUi.Tip("Invert Selection", $"{NativeUi.ModKey}+Shift+I"),
                () => ApplySelection(SelectionOp.Invert));
            batchBar.Add(batchInvertBtn);

            var batchSpacer = new VisualElement { pickingMode = PickingMode.Ignore };
            batchSpacer.style.flexGrow = 1f;
            batchSpacer.style.flexShrink = 1f;
            batchBar.Add(batchSpacer);

            batchSkipBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.PassThrough, "f2u-batch-skip", "Pass-through / Exclude", () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) TriggerBulkSkip(list);
            });
            batchGenBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Generate, "f2u-batch-generate", NativeUi.Tip("Generate Prefab", $"{NativeUi.ModKey}+G"), () =>
            {
                if (GeneratableCount > 0) BulkGenerateRequested?.Invoke(GetSelectedNodes());
            });
            batchUnpairBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Unpair, "f2u-batch-unpair", "Unpair", () =>
            {
                var list = GetSelectedNodes();
                if (list.Count > 0) BulkUnpairRequested?.Invoke(list);
            });
            batchClearBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Remove, "f2u-batch-clear", NativeUi.Tip("Deselect All", "Esc"), () => ApplySelection(SelectionOp.None));

            batchBar.Add(batchSkipBtn);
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
            // Keyboard events are dispatched to the panel's leaf focused element, which for a
            // ListView is not necessarily the ListView itself; listen at the panel root and only
            // act while focus is inside the tree list.
            listView.RegisterCallback<AttachToPanelEvent>(e =>
            {
                keyPanelRoot?.UnregisterCallback<KeyDownEvent>(OnPanelKeyDown, TrickleDown.TrickleDown);
                keyPanelRoot = e.destinationPanel?.visualTree;
                keyPanelRoot?.RegisterCallback<KeyDownEvent>(OnPanelKeyDown, TrickleDown.TrickleDown);
            });
            listView.RegisterCallback<DetachFromPanelEvent>(_ =>
            {
                keyPanelRoot?.UnregisterCallback<KeyDownEvent>(OnPanelKeyDown, TrickleDown.TrickleDown);
                keyPanelRoot = null;
            });
            topContainer.Add(listView);

            emptyFilterBox = new VisualElement { name = "f2u-tree-empty-filter" };
            emptyFilterBox.style.flexGrow = 1f;
            emptyFilterBox.style.alignItems = Align.Center;
            emptyFilterBox.style.justifyContent = Justify.Center;
            emptyFilterBox.style.paddingTop = 16f;
            emptyFilterBox.style.display = DisplayStyle.None;
            var emptyLabel = new Label("No matching nodes");
            emptyLabel.AddToClassList("f2u-muted");
            emptyLabel.style.marginBottom = 6f;
            emptyFilterBox.Add(emptyLabel);
            var resetBtn = new Button(ResetFilters) { name = "f2u-tree-reset-filters", text = "Reset Filters" };
            emptyFilterBox.Add(resetBtn);
            topContainer.Add(emptyFilterBox);

            emptyDocBox = new VisualElement { name = "f2u-tree-empty-doc" };
            emptyDocBox.AddToClassList("f2u-empty-doc");
            var openTitle = new Label("Figma Source");
            openTitle.AddToClassList("f2u-empty-title");
            emptyDocBox.Add(openTitle);
            var openHint = new Label("Drop a Figma .zip or design.json here");
            openHint.AddToClassList("f2u-empty-hint");
            emptyDocBox.Add(openHint);
            string DroppedDocument()
            {
                if (DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) != null
                    || DragAndDrop.GetGenericData(FigmaDragHelper.LeafDrag) != null) return null;
                var paths = DragAndDrop.paths;
                if (paths == null || paths.Length != 1 || !Workspace.IsDoc(paths[0])) return null;
                return System.IO.File.Exists(paths[0]) ? paths[0] : null;
            }
            topContainer.RegisterCallback<DragUpdatedEvent>(e =>
            {
                var path = DroppedDocument();
                if (path == null && e.target != emptyDocBox
                    && !(e.target is VisualElement target && emptyDocBox.Contains(target))) return;
                DragAndDrop.visualMode = path != null ? DragAndDropVisualMode.Link : DragAndDropVisualMode.Rejected;
                e.StopPropagation();
            }, TrickleDown.TrickleDown);
            topContainer.RegisterCallback<DragPerformEvent>(e =>
            {
                var path = DroppedDocument();
                if (path == null) return;
                DragAndDrop.AcceptDrag();
                e.StopPropagation();
                DocumentDropped?.Invoke(path);
            }, TrickleDown.TrickleDown);
            var openBtn = new Button(() => OpenDocRequested?.Invoke()) { name = "f2u-empty-open-doc", text = "Open Figma…" };
            emptyDocBox.Add(openBtn);
            var samplePath = RoundtripSettings.DefaultDocPath;
            if (!string.IsNullOrEmpty(samplePath) && System.IO.File.Exists(samplePath))
            {
                var sampleBtn = new Button(() => OpenDefaultDocRequested?.Invoke()) { name = "f2u-empty-open-default", text = "Open Sample" };
                emptyDocBox.Add(sampleBtn);
            }
            topContainer.Add(emptyDocBox);

            Sketch = new SketchView();
            Sketch.picked = id =>
            {
                if (FindNode(id) != null) SelectNode(id, true);
            };

            Root = new SplitLayout(false, new VisualElement[] { topContainer, Sketch }, new[] { 0.62f, 0.38f });
            Root.AddToClassList("f2u-col");
        }

        public void SetPages(Doc doc)
        {
            pageMenu.menu.MenuItems().Clear();
            pageLabels.Clear();
            if (pageSource != doc?.source) pageId = null;
            pageSource = doc?.source;
            bool multiple = doc != null && doc.pages.Count(p => p.roots.Count > 0) > 1;
            pageMenu.style.display = multiple ? DisplayStyle.Flex : DisplayStyle.None;
            if (!multiple)
            {
                pageId = null;
                var only = doc?.pages.FirstOrDefault(p => p.roots.Count > 0);
                if (!string.IsNullOrEmpty(only?.id)) pageLabels[only.id] = only.name;
                return;
            }

            var items = pageMenu.menu.MenuItems();
            void Option(string key, string label, bool empty)
            {
                items.Add(new DropdownMenuAction(label.Replace('/', '／'), _ => ChangePage(key),
                    _ => empty ? DropdownMenuAction.Status.Disabled :
                        pageId == key ? DropdownMenuAction.Status.Checked : DropdownMenuAction.Status.Normal));
            }
            Option(null, "All pages", false);
            for (int i = 0; i < doc.pages.Count; ++i)
            {
                var page = doc.pages[i];
                if (string.IsNullOrEmpty(page.id)) continue;
                bool empty = page.roots.Count == 0;
                var label = page.name ?? "";
                if (!empty && doc.pages.Count(p => p.name == page.name) > 1)
                    label += $" (Page {i + 1})";
                if (!empty) pageLabels[page.id] = label;
                Option(page.id, label, empty);
            }
            if (pageId != null && !pageLabels.ContainsKey(pageId)) pageId = null;
            pageMenu.text = pageId == null ? "All pages" : pageLabels[pageId];
        }

        void ChangePage(string id)
        {
            if (id == pageId) return;
            pageId = id;
            pageMenu.text = id == null ? "All pages" : pageLabels[id];
            RebuildShown(expandMatches: true);
            listView.ScrollToItem(0);
        }

        string PageLabel(TreeNode node) =>
            node.pageId != null && pageLabels.TryGetValue(node.pageId, out var label) ? label : null;

        // Keep both the start of the name and any disambiguating page number at the end.
        static string CompactLabel(string label, int limit)
        {
            if (label.Length > limit)
            {
                var end = limit / 2;
                var start = label.Length - (limit - end - 1);
                if (char.IsHighSurrogate(label[end - 1])) end--;
                if (char.IsLowSurrogate(label[start])) start++;
                label = label.Substring(0, end) + "…" + label.Substring(start);
            }
            return label.Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ');
        }

        public void SetNodes(IReadOnlyList<TreeNode> nodes, IReadOnlyDictionary<string, LeafFault> keyStates, Func<TreeNode, string, bool> isOwnRule)
        {
            allNodes.Clear();
            byId.Clear();
            if (nodes == null || nodes.Count == 0)
            {
                collapsed.Clear();
                knownNodeIds.Clear();
                hasDocTree = false;
                hadDepth1 = false;
                hoveredNodeId = null;
            }
            else
            {
                allNodes.AddRange(nodes);
                foreach (var n in allNodes) byId[n.id] = n;

                var hasDepth1 = allNodes.Any(n => n.depth >= 1);
                var isNewDoc = !hasDocTree
                    || (hasDepth1 && hadDepth1 && !allNodes.Any(n => n.depth >= 1 && knownNodeIds.Contains(n.id)))
                    || (!hasDepth1 && !allNodes.Any(n => knownNodeIds.Contains(n.id)));

                if (isNewDoc)
                {
                    collapsed.Clear();
                    foreach (var n in allNodes)
                        if (n.depth >= 1 && n.children.Count > 0) collapsed.Add(n.id);
                    hoveredNodeId = null;
                    hasDocTree = true;
                }
                else
                {
                    collapsed.RemoveWhere(id => !byId.ContainsKey(id));
                    foreach (var n in allNodes)
                        if (!knownNodeIds.Contains(n.id) && n.depth >= 1 && n.children.Count > 0) collapsed.Add(n.id);
                    if (!string.IsNullOrEmpty(hoveredNodeId) && !byId.ContainsKey(hoveredNodeId))
                        hoveredNodeId = null;
                }

                knownNodeIds.Clear();
                foreach (var n in allNodes) knownNodeIds.Add(n.id);
                hadDepth1 = hasDepth1;
            }

            this.keyStates = keyStates ?? new Dictionary<string, LeafFault>();
            this.isOwnRule = isOwnRule ?? ((_, __) => false);
            var expandActiveMatches = !string.IsNullOrEmpty(searchField.value?.Trim()) || HasActiveFacet();
            RebuildShown(expandMatches: expandActiveMatches);
        }

        bool HasActiveFacet() => facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults;

        void ResetFilters()
        {
            searchField.SetValueWithoutNotify("");
            facetPaired = facetUnpaired = facetPass = facetExcluded = facetFaults = hidePassThrough = false;
            UpdateFilterMenu();
            RebuildShown(seekSelected: true);
        }

        public void RefreshAfterLocalMutation()
        {
            var hasQuery = !string.IsNullOrEmpty(searchField.value?.Trim());
            var hasFacet = facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults || hidePassThrough;
            if (hasQuery || hasFacet)
                RebuildShown(seekSelected: true);
            else
            {
                UpdateSelectionUi();
                listView.RefreshItems();
            }
        }

        public void SetNodeFaults(IReadOnlyDictionary<string, List<string>> details, bool refresh = true)
        {
            keyFaultDetails = details ?? new Dictionary<string, List<string>>();
            if (!refresh) return;
            if (facetFaults) RebuildShown(expandMatches: true);
            else listView.RefreshItems();
        }

        public void SelectNode(string nodeId, bool notify)
        {
            var n = FindNode(nodeId);
            if (!notify && n != null && IsSelected(nodeId) && focusId == nodeId) return;
            if (n != null)
            {
                if (notify && pageId != null && pageId != n.pageId)
                    ChangePage(n.pageId != null && pageLabels.ContainsKey(n.pageId) ? n.pageId : null);
                Reveal(n);
                if (!shownNodes.Contains(n))
                {
                    if (notify) ResetFilters();
                    else return;
                }
            }
            selectedIds.Clear();
            if (n != null) selectedIds.Add(n.id);
            anchorId = n?.id;
            PublishSelection(anchorId, notify, reselect: true, seek: true);
        }

        // A report may point at the same element in several instances.
        // Reveal the exact instances together, without widening the rule.
        public void RevealSelection(IReadOnlyList<string> ids)
        {
            var nodes = ids.Select(FindNode).Where(n => n != null).Distinct().ToList();
            if (nodes.Count == 0) return;
            if (nodes.Count == 1) { SelectNode(nodes[0].id, true); return; }
            if (pageId != null && nodes.Any(n => n.pageId != pageId)) ChangePage(null);
            var changed = false;
            foreach (var n in nodes) changed |= ExpandAncestors(n);
            if (changed) RebuildShown();
            if (nodes.Any(n => !shownNodes.Contains(n))) ResetFilters();
            selectedIds.Clear();
            selectedIds.UnionWith(nodes.Where(shownNodes.Contains).Select(n => n.id));
            anchorId = nodes[0].id;
            PublishSelection(anchorId, reselect: true, seek: true);
        }

        public List<TreeNode> GetSelectedNodes()
        {
            if (selectedIds.Count == 1 && FocusedNode is TreeNode node) return new List<TreeNode> { node };
            var selected = new List<TreeNode>(selectedIds.Count);
            if (selectedIds.Count > 0)
                foreach (var n in shownNodes)
                    if (selectedIds.Contains(n.id)) selected.Add(n);
            return selected;
        }

        void PublishSelection(string preferred, bool notify = true, bool reselect = false, bool seek = false)
        {
            var previous = focusId;
            if (IsSelected(preferred)) focusId = preferred;
            else if (!IsSelected(focusId))
                focusId = selectedIds.Count > 0 ? shownNodes.FirstOrDefault(n => IsSelected(n.id))?.id : null;
            if (!IsSelected(anchorId)) anchorId = focusId;

            var focus = FocusedNode;
            UpdateSelectionUi();
            listView.RefreshItems();
            if (seek) ScheduleScrollToNode(focus);
            if (notify && (previous != focusId || reselect)) NodeSelected?.Invoke(focus);
            SelectionChanged?.Invoke(selectedIds.Count, focus);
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
                    break;
                case SelectionOp.None:
                    selectedIds.Clear();
                    break;
                case SelectionOp.Invert:
                {
                    var next = visibleMatchedIds.Where(id => !selectedIds.Contains(id)).ToList();
                    selectedIds.Clear();
                    selectedIds.UnionWith(next);
                    break;
                }
            }
            PublishSelection(focusId);
        }

        string SelectRangeTo(TreeNode n, bool keepExisting)
        {
            var startId = !string.IsNullOrEmpty(anchorId) ? anchorId : focusId;
            var startIdx = !string.IsNullOrEmpty(startId) ? shownNodes.FindIndex(x => x.id == startId) : -1;
            var endIdx = shownNodes.IndexOf(n);
            if (endIdx < 0) return focusId;
            if (!keepExisting) selectedIds.Clear();
            if (startIdx < 0)
            {
                anchorId = n.id;
                startIdx = endIdx;
            }
            var step = startIdx <= endIdx ? 1 : -1;
            string last = null;
            for (var i = startIdx; ; i += step)
            {
                var id = shownNodes[i].id;
                if (matchedIds.Contains(id))
                {
                    selectedIds.Add(id);
                    last = id;
                }
                if (i == endIdx) return last;
            }
        }

        void NavigateToIndex(int idx, bool extendRange, int direction = 0)
        {
            if (extendRange && direction != 0)
                while (idx >= 0 && idx < shownNodes.Count && !matchedIds.Contains(shownNodes[idx].id))
                    idx += direction;
            if (idx < 0 || idx >= shownNodes.Count) return;
            var n = shownNodes[idx];
            string target;
            if (extendRange)
            {
                target = SelectRangeTo(n, keepExisting: false);
            }
            else
            {
                selectedIds.Clear();
                selectedIds.Add(n.id);
                target = anchorId = n.id;
            }
            listView.ScrollToItem(idx);
            PublishSelection(target);
        }

        void OnPanelKeyDown(KeyDownEvent e)
        {
            var fe = listView.focusController?.focusedElement as VisualElement;
            if (fe == null || (fe != listView && !listView.Contains(fe))) return;
            OnTreeKeyDown(e);
        }

        void OnTreeKeyDown(KeyDownEvent e)
        {
            if (e == null || shownNodes.Count == 0) return;
            if (e.ctrlKey || e.commandKey || e.altKey) return;
            for (var v = e.target as VisualElement; v != null && v != listView; v = v.parent)
            {
                if (v.GetType().Name.IndexOf("TextInput", StringComparison.Ordinal) >= 0) return;
            }

            var curIdx = !string.IsNullOrEmpty(focusId) ? shownNodes.FindIndex(x => x.id == focusId) : -1;
            switch (e.keyCode)
            {
                case KeyCode.DownArrow:
                    NavigateToIndex(curIdx < 0 ? 0 : Math.Min(shownNodes.Count - 1, curIdx + 1), e.shiftKey, 1);
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                case KeyCode.UpArrow:
                    NavigateToIndex(curIdx < 0 ? 0 : Math.Max(0, curIdx - 1), e.shiftKey, curIdx < 0 ? 1 : -1);
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                case KeyCode.Home:
                    NavigateToIndex(0, e.shiftKey);
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                case KeyCode.End:
                    NavigateToIndex(shownNodes.Count - 1, e.shiftKey);
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                case KeyCode.LeftArrow:
                {
                    if (curIdx < 0)
                    {
                        NavigateToIndex(0, false);
                    }
                    else
                    {
                        var cur = shownNodes[curIdx];
                        if (cur.children.Count > 0 && !collapsed.Contains(cur.id))
                        {
                            collapsed.Add(cur.id);
                            RebuildShown();
                            var newIdx = shownNodes.IndexOf(cur);
                            if (newIdx >= 0) listView.ScrollToItem(newIdx);
                        }
                        else if (!string.IsNullOrEmpty(cur.parent) && byId.TryGetValue(cur.parent, out var parentNode))
                        {
                            var parentIdx = shownNodes.IndexOf(parentNode);
                            if (parentIdx >= 0) NavigateToIndex(parentIdx, false);
                        }
                    }
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                }
                case KeyCode.RightArrow:
                {
                    if (curIdx < 0)
                    {
                        NavigateToIndex(0, false);
                    }
                    else
                    {
                        var cur = shownNodes[curIdx];
                        if (cur.children.Count > 0 && collapsed.Contains(cur.id))
                        {
                            collapsed.Remove(cur.id);
                            RebuildShown();
                            var newIdx = shownNodes.IndexOf(cur);
                            if (newIdx >= 0) listView.ScrollToItem(newIdx);
                        }
                        else if (cur.children.Count > 0)
                        {
                            var childIdx = -1;
                            if (curIdx + 1 < shownNodes.Count && shownNodes[curIdx + 1].parent == cur.id)
                            {
                                childIdx = curIdx + 1;
                            }
                            else
                            {
                                for (var i = 0; i < cur.children.Count && childIdx < 0; i++)
                                    childIdx = shownNodes.IndexOf(cur.children[i]);
                            }
                            if (childIdx >= 0) NavigateToIndex(childIdx, false);
                        }
                    }
                    e.StopPropagation();
                    e.PreventDefault();
                    return;
                }
            }
        }

        void HandleRowClick(TreeNode n, PointerUpEvent e)
        {
            if (n == null || FindNode(n.id) != n || !shownNodes.Contains(n)) return;
            var mod = e != null && (e.ctrlKey || e.commandKey);
            var shift = e != null && e.shiftKey;
            var target = n.id;
            if (shift)
            {
                target = SelectRangeTo(n, keepExisting: mod);
            }
            else if (mod)
            {
                // Explicit clicks can target a visible ancestor of a text hit.
                // Select all and range selection still only include matches.
                if (!selectedIds.Remove(n.id))
                {
                    selectedIds.Add(n.id);
                    anchorId = n.id;
                }
            }
            else
            {
                selectedIds.Clear();
                selectedIds.Add(n.id);
                anchorId = n.id;
            }

            listView.Focus();
            PublishSelection(target, reselect: !mod && !shift);
        }

        void UpdateFilterMenu()
        {
            var any = facetPaired || facetUnpaired || facetPass || facetExcluded || facetFaults || hidePassThrough;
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
            var allSel = total > 0 && hitCount == total;
            masterToggle.SetValueWithoutNotify(allSel);
            masterToggle.showMixedValue = hitCount > 0 && hitCount < total;
            var scope = isFilteredView ? total == 1 ? "visible match" : "visible matches"
                : total == 1 ? "layer shown" : "layers shown";
            masterToggle.tooltip = total == 0 ? "No layers to select."
                : allSel ? NativeUi.Tip("Clear selection", "Esc")
                : NativeUi.Tip((total == 1 ? "Select " : "Select all ") + total + " " + scope, $"{NativeUi.ModKey}+A")
                    + "\nCollapsed children stay unselected. Crossed-out layers can be selected but are excluded from generation.";

            batchBar.style.display = selectedIds.Count > 1 ? DisplayStyle.Flex : DisplayStyle.None;
            if (selectedIds.Count <= 1)
            {
                var node = FocusedNode;
                GeneratableCount = CanGenerateNode(node) ? 1 : 0;
                GenerateTooltip = NodeGenerateTooltip(node);
                SelectionSummary = node == null
                    ? total == 0 && allNodes.Count > 0 ? "No layers match these filters"
                        : "Select a layer"
                    : NodeSummary(node);
                return;
            }

            var selNodes = GetSelectedNodes();
            batchCountLabel.text = $"{selNodes.Count}";
            // Match GenerateBulk: a selected ancestor takes precedence even when it is skipped.
            var roots = RoundtripActions.TopMostNodes(selNodes, FindNode);
            const int previewLimit = 10;
            var preview = new List<string>(previewLimit);
            int prefabs = 0, additions = 0, linked = 0, excluded = 0, pass = 0;
            foreach (var root in roots)
            {
                if (CanGenerateNode(root))
                {
                    if (string.IsNullOrEmpty(FindNode(root.parent)?.unity)) prefabs++;
                    else additions++;
                    if (preview.Count < previewLimit)
                    {
                        var name = CompactLabel(string.IsNullOrWhiteSpace(root.name) ? root.id : root.name, 32);
                        var page = PageLabel(root);
                        preview.Add(string.IsNullOrEmpty(page) ? name : CompactLabel(page, 28) + " / " + name);
                    }
                }
                else if (IsExcluded(root)) excluded++;
                else if (IsPassThrough(root)) pass++;
                else linked++;
            }
            GeneratableCount = prefabs + additions;
            var nested = selNodes.Count - roots.Count;
            var parts = new List<string> { $"{selNodes.Count} selected", $"{GeneratableCount} to generate" };
            var pages = roots.Select(PageLabel).Where(p => !string.IsNullOrEmpty(p)).Distinct().ToList();
            if (pages.Count != 0)
                parts.Insert(0, pages.Count == 1 ? CompactLabel(pages[0], 28) : $"{pages.Count} pages");
            if (prefabs > 0) parts.Add(prefabs == 1 ? "1 new prefab" : $"{prefabs} new prefabs");
            if (additions > 0) parts.Add($"{additions} under linked parents");
            if (excluded > 0) parts.Add($"{excluded} excluded");
            if (pass > 0) parts.Add($"{pass} pass-through");
            if (linked > 0) parts.Add($"{linked} already linked");
            if (nested > 0) parts.Add($"{nested} under selected layers");
            SelectionSummary = string.Join(", ", parts);
            GenerateTooltip = GeneratableCount == 0 ? "No selected top-level layer can be generated."
                : NativeUi.Tip($"Generate {GeneratableCount}", $"{NativeUi.ModKey}+G") + "\n" + GenerateSyncHint;
            if (prefabs > 0) GenerateTooltip += "\nNew prefabs in " + RoundtripSettings.Generated;
            if (nested > 0) GenerateTooltip += "\nTo generate a child separately, deselect its ancestors.";
            if (preview.Count > 0) GenerateTooltip += "\n" + string.Join("\n", preview);
            if (GeneratableCount > preview.Count) GenerateTooltip += $"\n… and {GeneratableCount - preview.Count} more";
            batchCountLabel.tooltip = SelectionSummary + "\n" + GenerateTooltip;
            writablePairCount = selNodes.Count(CanUnpairNode);
            bulkSkip = DescribeBulkSkip(selNodes);

            NativeUi.UpdateHoverIconBtn(batchSkipBtn, bulkSkip.Icon, bulkSkip.Tooltip, visible: true, active: bulkSkip.Active);
            batchSkipBtn.EnableInClassList("f2u-icon-btn--mixed", bulkSkip.Mixed);
            batchGenBtn.tooltip = batchCountLabel.tooltip;
            batchGenBtn.SetEnabled(GeneratableCount > 0);
            batchUnpairBtn.tooltip = writablePairCount > 0 ? $"Unpair {writablePairCount} selected" : "No writable pairings selected.";
            batchUnpairBtn.SetEnabled(writablePairCount > 0);
        }

        const string GenerateSyncHint = "Then sync all linked Unity targets in this document, including unselected layers.";

        string GenerateTitle(TreeNode node)
        {
            var parent = FindNode(node.parent);
            if (string.IsNullOrEmpty(parent?.unity)) return "Generate Prefab";
            var label = NativeUi.UnityTargetLabel(parent.unity);
            return "Add under " + (label == parent.unity ? parent.name : label);
        }

        string NodeSummary(TreeNode node)
        {
            var parent = FindNode(node.parent);
            if (IsExcluded(node) && IsExcluded(parent))
                return $"Excluded by {parent.name}";
            if (IsExcluded(node) || IsPassThrough(node))
            {
                var excluded = IsExcluded(node);
                var key = excluded ? ResolveExcludeKey(node) : ResolvePassKey(node);
                var writable = IsWritableRow(new List<object> { key, "", excluded ? "none" : "pass", "" });
                var action = !writable ? "Inherited rule" : excluded ? "X to include" : "P to include";
                var scope = excluded ? (HasChildren(node) ? "Excluded with children" : "Excluded") : "Children only";
                return $"{scope} ({action})";
            }
            if (!CanGenerateNode(node)) return string.IsNullOrEmpty(node.unity)
                ? "Already linked" : "Linked to " + NativeUi.UnityTargetLabel(node.unity);
            var destination = string.IsNullOrEmpty(parent?.unity)
                ? "New prefab in " + RoundtripSettings.Generated : GenerateTitle(node);
            return destination;
        }

        string NodeGenerateTooltip(TreeNode node)
        {
            if (node == null) return "Select a Figma layer to generate a prefab or add it under its linked parent.";
            if (IsExcluded(node)) return IsExcluded(FindNode(node.parent))
                ? "The parent is excluded. Include the parent first."
                : "This layer and its children are excluded.";
            if (IsPassThrough(node)) return "Pass-through skips this layer and keeps its children.";
            if (!CanGenerateNode(node)) return "Already linked. Sync updates linked objects in this document.";
            var title = NativeUi.Tip(GenerateTitle(node), $"{NativeUi.ModKey}+G");
            if (string.IsNullOrEmpty(FindNode(node.parent)?.unity)) title += "\n" + RoundtripSettings.Generated;
            return title + "\n" + GenerateSyncHint;
        }

        readonly struct SkipDescriptor
        {
            public readonly EditorIconKind Icon;
            public readonly string Tooltip;
            public readonly bool Active;
            public readonly bool Mixed;

            public SkipDescriptor(EditorIconKind icon, string tooltip, bool active = false, bool mixed = false)
            {
                Icon = icon;
                Tooltip = tooltip;
                Active = active;
                Mixed = mixed;
            }
        }

        static bool HasChildren(TreeNode n) => n != null && n.children != null && n.children.Count > 0;
        // P never excludes a leaf. A former container may still have a pass rule to remove.
        static bool CanTogglePass(TreeNode n) => !IsExcluded(n) && (HasChildren(n) || IsPassThrough(n));

        static SkipDescriptor DescribeSingleSkip(TreeNode n)
        {
            if (IsExcluded(n))
                return new SkipDescriptor(EditorIconKind.Include, "Include again (X)", active: true);
            if (IsPassThrough(n))
                return new SkipDescriptor(EditorIconKind.Include, "Include this layer again (P)", active: true);
            if (!HasChildren(n))
                return new SkipDescriptor(EditorIconKind.Exclude, "Exclude this layer (X)");
            return new SkipDescriptor(EditorIconKind.PassThrough, "Skip this layer, keep children (P)\nX excludes this layer and its children.");
        }

        static string PassLabel(IReadOnlyList<TreeNode> eligible, int total)
        {
            var restore = AreAllSelectedPassThrough(eligible);
            var count = restore ? eligible.Count : eligible.Count(n => !IsPassThrough(n));
            var layers = count == 1 ? "1 layer" : $"{count} layers";
            var label = restore ? $"Include {layers} again (P)" : $"Skip {layers}, keep children (P)";
            return count == total ? label : $"{label} ({total - count} unchanged)";
        }

        static SkipDescriptor DescribeBulkSkip(IReadOnlyList<TreeNode> nodes)
        {
            var eligible = nodes.Where(CanTogglePass).ToList();
            if (eligible.Count > 0)
            {
                var restore = AreAllSelectedPassThrough(eligible);
                return new SkipDescriptor(restore ? EditorIconKind.Include : EditorIconKind.PassThrough,
                    PassLabel(eligible, nodes.Count), restore, !restore && eligible.Any(IsPassThrough));
            }
            var include = AreAllSelectedExcluded(nodes);
            return new SkipDescriptor(include ? EditorIconKind.Include : EditorIconKind.Exclude,
                include ? $"Include {nodes.Count} selected (X)" : $"Exclude {nodes.Count} selected (X)",
                include, !include && nodes.Any(IsExcluded));
        }

        public void ToggleSelectedPass()
        {
            if (SelectedCount > 1) ToggleBulkPass(GetSelectedNodes());
            else if (FocusedNode != null && CanTogglePass(FocusedNode)) TriggerSingleSkip(FocusedNode);
        }

        void TriggerSingleSkip(TreeNode n)
        {
            if (CanTogglePass(n))
                PassThroughRequested?.Invoke(n, !IsPassThrough(n));
            else
                ScopeTransitionRequested?.Invoke(n, IsExcluded(n) ? "normal" : "none");
        }

        void ToggleBulkPass(IReadOnlyList<TreeNode> nodes)
        {
            var eligible = nodes.Where(CanTogglePass).ToList();
            if (eligible.Count == 0) return;
            if (AreAllSelectedPassThrough(eligible))
                BulkPassThroughRequested?.Invoke(eligible, false);
            else
                BulkScopeTransitionRequested?.Invoke(eligible.Where(n => !IsPassThrough(n)).ToList(), "pass");
        }

        void TriggerBulkSkip(IReadOnlyList<TreeNode> nodes)
        {
            if (nodes.Any(CanTogglePass)) ToggleBulkPass(nodes);
            else BulkExcludeRequested?.Invoke(nodes, !AreAllSelectedExcluded(nodes));
        }

        public void SetLitKey(string key)
        {
            if (litKey == key) return;
            litKey = key;
            listView.RefreshItems();
        }

        public void RefreshItems() => listView.RefreshItems();

        public void FocusSearch() => (searchField.Q("unity-text-input") ?? (VisualElement)searchField).Focus();

        public bool HasSearchQuery => !string.IsNullOrEmpty(searchField.value);

        public bool IsSearchFocused
        {
            get
            {
                var fe = searchField.focusController?.focusedElement as VisualElement;
                return fe != null && (fe == searchField || searchField.Contains(fe));
            }
        }

        public bool ExitSearch()
        {
            var hadQuery = !string.IsNullOrEmpty(searchField.value);
            var wasFocused = IsSearchFocused;
            if (!hadQuery && !wasFocused) return false;
            if (hadQuery)
            {
                searchField.SetValueWithoutNotify("");
                RebuildShown(seekSelected: true);
            }
            else
            {
                var target = FocusedNode;
                if (target != null)
                {
                    Reveal(target);
                    ScheduleScrollToNode(target);
                }
            }
            if (wasFocused) listView.Focus();
            return true;
        }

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
            n != null && !string.IsNullOrEmpty(n.id) && string.IsNullOrEmpty(n.unity)
                && n.state != "paired" && !IsExcluded(n) && !IsPassThrough(n);

        bool CanUnpairNode(TreeNode n) =>
            n != null && n.pair != null && isRowWritable(n.pair);

        bool HasNodeFault(TreeNode n)
        {
            if (n == null) return false;
            if (n.faultCount > 0 || ConflictKey(n) != null) return true;
            foreach (var k in n.names)
            {
                if (keyStates.TryGetValue(k, out var st) && st != LeafFault.None) return true;
                if (keyFaultDetails.TryGetValue(k, out var details) && details != null && details.Count > 0) return true;
            }
            return false;
        }

        void SetSubtreeCollapsed(TreeNode root, bool collapse)
        {
            if (root == null) return;
            var stack = new Stack<TreeNode>();
            stack.Push(root);
            while (stack.Count > 0)
            {
                var cur = stack.Pop();
                if (cur.children.Count == 0) continue;
                if (collapse) collapsed.Add(cur.id);
                else collapsed.Remove(cur.id);
                for (var i = 0; i < cur.children.Count; i++)
                    stack.Push(cur.children[i]);
            }
        }

        bool ExpandAncestors(TreeNode n)
        {
            var changed = false;
            for (var a = n; a?.parent != null && byId.TryGetValue(a.parent, out var p); a = p)
                changed |= collapsed.Remove(p.id);
            return changed;
        }

        void Reveal(TreeNode n)
        {
            if (ExpandAncestors(n)) RebuildShown();
        }

        void ScheduleScrollToNode(TreeNode target)
        {
            pendingScroll?.Pause();
            pendingScroll = null;
            if (target == null) return;
            var idx = shownNodes.IndexOf(target);
            if (idx < 0) return;
            listView.ScrollToItem(idx);
            var targetId = target.id;
            pendingScroll = listView.schedule.Execute(() =>
            {
                pendingScroll = null;
                if (targetId != focusId || !IsSelected(targetId)) return;
                if (!byId.TryGetValue(targetId, out var cur)) return;
                var curIdx = shownNodes.IndexOf(cur);
                if (curIdx >= 0) listView.ScrollToItem(curIdx);
            });
        }

        bool MatchesFacets(TreeNode n) =>
            (facetPaired && n.state == "paired")
            || (facetUnpaired && n.state == "unpaired" && !n.inPairedComponent && !IsExcluded(n) && !IsPassThrough(n))
            || (facetPass && IsPassThrough(n))
            || (facetExcluded && IsExcluded(n))
            || (facetFaults && HasNodeFault(n));

        void RebuildShown(bool expandMatches = false, bool seekSelected = false)
        {
            if (seekSelected) ExpandAncestors(FocusedNode);
            shownNodes.Clear();
            matchedIds.Clear();
            visibleMatchedIds.Clear();

            var q = searchField.value?.Trim();
            var hasFacet = HasActiveFacet();
            var hasQuery = !string.IsNullOrEmpty(q);
            isFilteredView = hasQuery || hasFacet;
            var filtering = isFilteredView || hidePassThrough;

            if (isFilteredView)
            {
                var treeVisible = new HashSet<string>(StringComparer.Ordinal);
                foreach (var n in allNodes)
                {
                    if (pageId != null && n.pageId != pageId) continue;
                    if (hasFacet && !MatchesFacets(n)) continue;
                    if (hasQuery && (n.name ?? "").IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0 &&
                        (n.characters ?? "").IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    matchedIds.Add(n.id);
                    if (expandMatches)
                    {
                        for (var a = n.parent != null && byId.TryGetValue(n.parent, out var p) ? p : null;
                             a != null;
                             a = a.parent != null && byId.TryGetValue(a.parent, out var gp) ? gp : null)
                            collapsed.Remove(a.id);
                    }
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
                    if (pageId != null && n.pageId != pageId) continue;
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

            if (selectedIds.Count > 0)
                // Ancestors shown only for context must not keep a previous selection after filtering.
                selectedIds.IntersectWith(isFilteredView && expandMatches ? visibleMatchedIds : shownNodes.Select(x => x.id));

            if (filtering && allNodes.Count > 0)
            {
                var total = pageId == null ? allNodes.Count : allNodes.Count(n => n.pageId == pageId);
                countLabel.text = $"{visibleMatchedIds.Count}/{total}";
                countLabel.style.display = DisplayStyle.Flex;
            }
            else
            {
                countLabel.style.display = DisplayStyle.None;
            }

            var showEmptyDoc = !hasDocTree && allNodes.Count == 0;
            var showEmptyFilter = shownNodes.Count == 0 && allNodes.Count > 0;
            listView.style.display = shownNodes.Count > 0 ? DisplayStyle.Flex : DisplayStyle.None;
            emptyFilterBox.style.display = showEmptyFilter ? DisplayStyle.Flex : DisplayStyle.None;
            emptyDocBox.style.display = showEmptyDoc ? DisplayStyle.Flex : DisplayStyle.None;
            PublishSelection(focusId, seek: seekSelected);
        }

        sealed class TreeRowRefs
        {
            public TreeNode Node;
            public bool HasStatusTail;
            public bool HasHoverActions;
            public bool FoldAltDown;
            public Toggle Fold;
            public VisualElement TypeIcon;
            public Label Name;
            public VisualElement HoverActions;
            public Button GenBtn;
            public Button JumpBtn;
            public Button SwapBtn;
            public Button UnpairBtn;
            public Button SkipBtn;
            public VisualElement StatusTail;
            public Label PassPill;
            public Label SwapBadge;
            public VisualElement BindIndicator;
            public VisualElement ErrorIcon;
            public Label FaultCount;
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
            // Toggle's Clickable only activates with no modifiers, so Alt+Click never reaches the
            // value-changed callback. Handle the recursive fold directly on pointer down instead.
            fold.RegisterCallback<PointerDownEvent>(e =>
            {
                refs.FoldAltDown = false;
                if (e.button == 0 && e.altKey && refs.Node != null && refs.Node.children.Count > 0)
                {
                    refs.FoldAltDown = true;
                    SetSubtreeCollapsed(refs.Node, !collapsed.Contains(refs.Node.id));
                    RebuildShown();
                    e.PreventDefault();
                }
                e.StopPropagation();
            });
            fold.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            fold.RegisterValueChangedCallback(e =>
            {
                if (refs.Node == null || refs.Node.children.Count == 0) return;
                if (refs.FoldAltDown)
                {
                    // Alt press already applied the recursive fold; ignore a trailing toggle.
                    refs.FoldAltDown = false;
                    refs.Fold.SetValueWithoutNotify(!collapsed.Contains(refs.Node.id));
                    return;
                }
                if (e.newValue) collapsed.Remove(refs.Node.id);
                else collapsed.Add(refs.Node.id);
                RebuildShown();
            });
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
            name.generateVisualContent += ctx =>
            {
                if (!name.ClassListContains("f2u-name--excluded") || string.IsNullOrEmpty(name.text)) return;
                var rect = name.contentRect;
                if (rect.width <= 0f || rect.height <= 0f) return;
                var measuredW = name.MeasureTextSize(name.text, 0f, VisualElement.MeasureMode.Undefined, 0f, VisualElement.MeasureMode.Undefined).x;
                var x1 = rect.x + Mathf.Min(rect.width, measuredW);
                if (x1 <= rect.x) return;
                var y = rect.y + rect.height * 0.5f;
                var col = name.resolvedStyle.color;
                var p = ctx.painter2D;
                p.strokeColor = new Color(col.r, col.g, col.b, 0.65f);
                p.lineWidth = 1f;
                p.BeginPath();
                p.MoveTo(new Vector2(rect.x, y));
                p.LineTo(new Vector2(x1, y));
                p.Stroke();
            };
            row.Add(name);
            refs.Name = name;

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.style.flexGrow = 1f;
            spacer.style.flexShrink = 1f;
            spacer.style.minWidth = 4f;
            row.Add(spacer);

            var hoverActions = NativeUi.CreateHoverStrip("f2u-row-hover-actions");
            refs.GenBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Generate, "f2u-row-generate",
                NativeUi.Tip("Generate Prefab", $"{NativeUi.ModKey}+G"),
                () =>
                {
                    if (refs.Node == null || FindNode(refs.Node.id) != refs.Node || !shownNodes.Contains(refs.Node)) return;
                    if (selectedIds.Count > 1 && selectedIds.Contains(refs.Node.id))
                    {
                        if (GeneratableCount > 0) BulkGenerateRequested?.Invoke(GetSelectedNodes());
                    }
                    else if (CanGenerateNode(refs.Node))
                        GenerateNodeRequested?.Invoke(refs.Node);
                });
            refs.JumpBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Jump, "f2u-row-jump", "Jump to Unity Target",
                () => { if (refs.Node != null) JumpToUnityRequested?.Invoke(refs.Node); });
            refs.SwapBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Swap, "f2u-row-swap", "Confirm Swap Prefab",
                () =>
                {
                    if (refs.Node != null && refs.Node.swap != null && refs.Node.swap.owned)
                        SwapConfirmRequested?.Invoke(refs.Node, refs.Node.swap);
                });
            refs.UnpairBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Unpair, "f2u-row-unpair", "Unpair",
                () =>
                {
                    if (refs.Node == null) return;
                    if (selectedIds.Count > 1 && selectedIds.Contains(refs.Node.id))
                        BulkUnpairRequested?.Invoke(GetSelectedNodes());
                    else if (CanUnpairNode(refs.Node))
                        UnpairRequested?.Invoke(refs.Node, refs.Node.pair);
                });
            refs.SkipBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.PassThrough, "f2u-row-skip",
                "Pass-through / Exclude",
                () =>
                {
                    if (refs.Node == null) return;
                    if (selectedIds.Count > 1 && selectedIds.Contains(refs.Node.id))
                        TriggerBulkSkip(GetSelectedNodes());
                    else
                        TriggerSingleSkip(refs.Node);
                });
            hoverActions.Add(refs.GenBtn);
            hoverActions.Add(refs.JumpBtn);
            hoverActions.Add(refs.SwapBtn);
            hoverActions.Add(refs.UnpairBtn);
            hoverActions.Add(refs.SkipBtn);
            row.Add(hoverActions);
            refs.HoverActions = hoverActions;

            var statusTail = new VisualElement { name = "f2u-row-status-tail", pickingMode = PickingMode.Ignore };
            statusTail.AddToClassList("f2u-status-zone");
            statusTail.style.display = DisplayStyle.None;
            row.Add(statusTail);
            refs.StatusTail = statusTail;

            var passPill = NativeUi.CreateStatusPill();
            statusTail.Add(passPill);
            refs.PassPill = passPill;

            var swapBadge = NativeUi.CreateStatusPill("f2u-swap-badge");
            statusTail.Add(swapBadge);
            refs.SwapBadge = swapBadge;
            swapBadge.RegisterCallback<PointerDownEvent>(e =>
            {
                var node = refs.Node;
                var key = ConflictKey(node);
                if (key == null || e.button != 0) return;
                e.StopPropagation();
                var bounds = swapBadge.worldBound;
                if (FocusedNode != node || SelectedCount != 1) HandleRowClick(node, null);
                ChoosePrefab?.Invoke(node, key, prefabChoices[key], new Vector2(bounds.xMin, bounds.yMax));
            });

            var bindIndicator = NativeUi.CreateBindIndicator("f2u-row-bind");
            statusTail.Add(bindIndicator);
            refs.BindIndicator = bindIndicator;

            var errIcon = EditorIcons.Create(EditorIconKind.Error, Mathf.Max(11f, Mathf.Round(NativeUi.IconSize * 0.8f)));
            errIcon.name = "f2u-row-error";
            errIcon.AddToClassList("f2u-error-text");
            errIcon.style.marginLeft = 2f;
            errIcon.style.display = DisplayStyle.None;
            statusTail.Add(errIcon);
            refs.ErrorIcon = errIcon;

            var faultCount = new Label { name = "f2u-fault-count", pickingMode = PickingMode.Ignore };
            faultCount.AddToClassList("f2u-fault-count");
            faultCount.style.display = DisplayStyle.None;
            statusTail.Add(faultCount);
            refs.FaultCount = faultCount;

            row.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (refs.Node != null && refs.HasHoverActions)
                {
                    hoveredNodeId = refs.Node.id;
                    refs.HoverActions.style.display = DisplayStyle.Flex;
                }
            });
            row.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (refs.Node != null && string.Equals(hoveredNodeId, refs.Node.id, StringComparison.Ordinal))
                    hoveredNodeId = null;
                refs.HoverActions.style.display = DisplayStyle.None;
            });

            row.AddManipulator(new ContextualMenuManipulator(evt =>
            {
                var n = refs.Node;
                if (n == null) return;
                if (IsSelected(n.id) && selectedIds.Count > 1)
                {
                    var sel = GetSelectedNodes();
                    var eligible = sel.Where(CanTogglePass).ToList();
                    var allExcl = AreAllSelectedExcluded(sel);

                    if (GeneratableCount > 0)
                    {
                        evt.menu.AppendAction($"Generate ({GeneratableCount}) and sync all document links ({NativeUi.ModKey}+G)", _ =>
                        {
                            if (sel.Count == SelectedCount && sel.All(s => IsSelected(s.id) && FindNode(s.id) == s))
                                BulkGenerateRequested?.Invoke(sel);
                        });
                    }
                    else evt.menu.AppendAction("No eligible layers", _ => { }, DropdownMenuAction.Status.Disabled);
                    evt.menu.AppendSeparator();
                    if (eligible.Count > 0)
                        evt.menu.AppendAction(PassLabel(eligible, sel.Count), _ => ToggleBulkPass(sel));
                    evt.menu.AppendAction(allExcl ? $"Include {sel.Count} selected (X)" : $"Exclude {sel.Count} selected and their children (X)", _ => BulkExcludeRequested?.Invoke(sel, !allExcl));
                    if (writablePairCount > 0)
                        evt.menu.AppendAction($"Unpair ({writablePairCount})", _ => BulkUnpairRequested?.Invoke(sel));
                    evt.menu.AppendSeparator();
                    evt.menu.AppendAction($"Invert Selection ({NativeUi.ModKey}+Shift+I)", _ => ApplySelection(SelectionOp.Invert));
                    evt.menu.AppendAction("Deselect All (Esc)", _ => ApplySelection(SelectionOp.None));
                    return;
                }

                PrefabMenu?.Invoke(n, evt.menu);
                var isPass = IsPassThrough(n);
                var isExcluded = IsExcluded(n);
                if (CanGenerateNode(n))
                {
                    evt.menu.AppendAction(NativeUi.Tip(NativeUi.SafeMenuText(GenerateTitle(n)) + " and sync all document links", $"{NativeUi.ModKey}+G"), _ =>
                    {
                        if (FindNode(n.id) == n && CanGenerateNode(n)) GenerateNodeRequested?.Invoke(n);
                    });
                }
                else
                {
                    var why = isExcluded ? "excluded" : isPass ? "pass-through" : "already linked";
                    evt.menu.AppendAction(why, _ => { }, DropdownMenuAction.Status.Disabled);
                }
                evt.menu.AppendSeparator();
                if (CanTogglePass(n))
                    evt.menu.AppendAction(isPass ? "Include this layer again (P)" : "Skip this layer, keep children (P)", _ => TriggerSingleSkip(n));
                evt.menu.AppendAction(isExcluded ? "Include again (X)" : HasChildren(n) ? "Exclude this layer and children (X)" : "Exclude this layer (X)", _ => ExcludeRequested?.Invoke(n, !isExcluded));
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
                () => refs.Node,
                () => refs.Node != null ? new[] { FigmaDragHelper.NodeDrag, refs.Node.id, refs.Node.name } : null,
                e => HandleRowClick(refs.Node, e));

            return row;
        }

        void BindRow(VisualElement row, int idx)
        {
            var n = shownNodes[idx];
            var refs = (TreeRowRefs)row.userData;
            refs.FoldAltDown = false;
            refs.Node = n;
            var indentUnit = Mathf.Max(10f, Mathf.Round(EditorGUIUtility.singleLineHeight * 0.7f));
            row.style.paddingLeft = 4f + n.depth * indentUnit;

            refs.Fold.style.visibility = n.children.Count > 0 ? Visibility.Visible : Visibility.Hidden;
            refs.Fold.SetValueWithoutNotify(!collapsed.Contains(n.id));

            FigmaIcons.SetIconType(refs.TypeIcon, n.type);
            refs.Name.text = n.name ?? "";
            var query = searchField.value?.Trim();
            if (!string.IsNullOrEmpty(query) && !string.IsNullOrEmpty(n.characters) &&
                (n.name ?? "").IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0 &&
                n.characters.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)
                refs.Name.text = n.name + "  “" + n.characters.Replace('\n', ' ').Replace('\r', ' ') + "”";
            var page = pageLabels.Count > 1 && pageId == null && (isFilteredView || hidePassThrough) && n.depth == 0 ? PageLabel(n) : null;
            if (!string.IsNullOrEmpty(page)) refs.Name.text = CompactLabel(page, 18) + " / " + refs.Name.text;

            var isPass = IsPassThrough(n);
            var isExcluded = IsExcluded(n);
            var isAncestorOnly = isFilteredView && !matchedIds.Contains(n.id);

            var uName = !string.IsNullOrEmpty(n.unity) ? NativeUi.UnityTargetLabel(n.unity) : null;
            var isBulkRow = selectedIds.Count > 1 && selectedIds.Contains(n.id);
            NativeUi.SetHoverStripBulkCount(refs.HoverActions, isBulkRow ? selectedIds.Count : 0);

            var showGen = isBulkRow ? GeneratableCount > 0 : CanGenerateNode(n);
            var genTip = isBulkRow ? GenerateTooltip : NodeGenerateTooltip(n);
            NativeUi.UpdateHoverIconBtn(refs.GenBtn, EditorIconKind.Generate, genTip, visible: showGen);

            NativeUi.UpdateHoverIconBtn(
                refs.JumpBtn,
                EditorIconKind.Jump,
                string.IsNullOrEmpty(uName) ? "Jump to Unity Target" : $"Jump to {uName}",
                visible: !string.IsNullOrEmpty(n.unity));

            var canSwap = n.swap != null && n.swap.owned;
            var swapFrom = n.swap != null && !string.IsNullOrEmpty(n.swap.from) ? NativeUi.UnityTargetLabel(n.swap.from) : null;
            var swapTo = n.swap != null && !string.IsNullOrEmpty(n.swap.to) ? NativeUi.UnityTargetLabel(n.swap.to) : null;
            var swapDesc = n.swap != null ? $"Swap Prefab: {swapFrom ?? "?"} → {swapTo ?? "?"}" : null;
            NativeUi.UpdateHoverIconBtn(
                refs.SwapBtn,
                EditorIconKind.Swap,
                canSwap ? $"Confirm {swapDesc}" : "",
                visible: canSwap);

            // Once generated, keep destructive actions in the context menu, away from the old Generate hit area.
            var showUnpair = isBulkRow ? writablePairCount > 0 : string.IsNullOrEmpty(n.unity) && CanUnpairNode(n);
            var unpairTip = isBulkRow ? batchUnpairBtn.tooltip : "Unpair";
            NativeUi.UpdateHoverIconBtn(refs.UnpairBtn, EditorIconKind.Unpair, unpairTip, visible: showUnpair);

            var skipDesc = isBulkRow ? bulkSkip : DescribeSingleSkip(n);
            NativeUi.UpdateHoverIconBtn(refs.SkipBtn, skipDesc.Icon, skipDesc.Tooltip, visible: string.IsNullOrEmpty(n.unity) || isPass || isExcluded, active: skipDesc.Active);
            refs.SkipBtn.EnableInClassList("f2u-icon-btn--mixed", skipDesc.Mixed);

            refs.HasHoverActions = showGen || !string.IsNullOrEmpty(n.unity) || canSwap || showUnpair
                || refs.SkipBtn.style.display == DisplayStyle.Flex;

            var isMultiFocused = selectedIds.Count > 1 && n.id == focusId;
            row.EnableInClassList("f2u-row--selected", selectedIds.Contains(n.id));
            row.EnableInClassList("f2u-row--focused", isMultiFocused);
            row.EnableInClassList("f2u-row--lit", litKey != null && n.names.Contains(litKey));
            row.EnableInClassList("f2u-row--component", n.inComponent);

            refs.Name.EnableInClassList("f2u-name--hidden", !n.visible);
            refs.TypeIcon.EnableInClassList("f2u-name--hidden", !n.visible);
            refs.Name.EnableInClassList("f2u-name--excluded", isExcluded);
            refs.Name.EnableInClassList("f2u-name--ancestor", isAncestorOnly);
            refs.Name.MarkDirtyRepaint();

            var showExcluded = isExcluded && n.id == focusId;
            var showPass = isPass && !isExcluded;
            NativeUi.SetStatusPill(refs.PassPill, showExcluded ? "Excluded" : showPass ? "Children only" : null,
                showExcluded ? "excl" : showPass ? "pass" : null, showExcluded || showPass ? NodeGenerateTooltip(n) : null);
            var needsChoice = ConflictKey(n) != null;
            if (needsChoice)
                NativeUi.SetStatusPill(refs.SwapBadge, "Choose prefab", "swap", "Choose the prefab for this component in this document");
            else NativeUi.SetStatusPill(refs.SwapBadge, n.swap != null ? "Swap" : null, n.swap != null ? "swap" : null,
                n.swap != null ? swapDesc + (n.swap.owned ? "" : " (read-only)") : null);

            if (!string.IsNullOrEmpty(n.unity))
                NativeUi.SetBindIndicator(refs.BindIndicator, n.pair != null ? "direct" : "inherited", 1, uName);
            else
                NativeUi.SetBindIndicator(refs.BindIndicator, null, 0, null);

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

            if (totalFaults > 0)
            {
                var errTip = faultCount > 0 ? string.Join("\n", faultList) : (firstFault != LeafFault.None ? firstFault.ToString() : $"{totalFaults} fault(s)");
                refs.ErrorIcon.tooltip = errTip;
                refs.ErrorIcon.pickingMode = PickingMode.Position;
                refs.ErrorIcon.style.display = DisplayStyle.Flex;
            }
            else
            {
                refs.ErrorIcon.tooltip = null;
                refs.ErrorIcon.pickingMode = PickingMode.Ignore;
                refs.ErrorIcon.style.display = DisplayStyle.None;
            }

            if (totalFaults > 1)
            {
                refs.FaultCount.text = $"×{totalFaults}";
                refs.FaultCount.style.display = DisplayStyle.Flex;
            }
            else
            {
                refs.FaultCount.style.display = DisplayStyle.None;
            }

            refs.HasStatusTail = needsChoice || showExcluded || showPass || n.swap != null || totalFaults > 0 || !string.IsNullOrEmpty(n.unity);
            var showHover = refs.HasHoverActions && string.Equals(hoveredNodeId, n.id, StringComparison.Ordinal);
            refs.HoverActions.style.display = showHover ? DisplayStyle.Flex : DisplayStyle.None;
            refs.StatusTail.style.display = refs.HasStatusTail ? DisplayStyle.Flex : DisplayStyle.None;

            var tipParts = new List<string>(7);
            if (!string.IsNullOrEmpty(n.name) || !string.IsNullOrEmpty(n.type))
                tipParts.Add(string.IsNullOrEmpty(n.type) ? n.name : $"{n.name} ({n.type})");
            if (!string.IsNullOrEmpty(page)) tipParts.Add(page);
            if (!string.IsNullOrEmpty(n.characters) && n.characters != n.name) tipParts.Add(n.characters);
            if (!string.IsNullOrEmpty(uName)) tipParts.Add("Unity: " + uName);
            if (isExcluded || isPass) tipParts.Add(NodeGenerateTooltip(n));
            if (!n.visible) tipParts.Add("Hidden in Figma");
            if (n.inComponent) tipParts.Add("Component or instance layer");
            if (isAncestorOnly) tipParts.Add("Select All only selects matching layers");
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
        readonly VisualElement swapBanner;
        readonly Label multiBanner;
        readonly Label swapLabel;
        readonly Button swapConfirmBtn;
        readonly ListView listView;
        readonly Label emptyMessage;
        readonly Button showAllFields;

        bool overridesOnly;
        bool showSkipped;
        bool showRaw;

        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;
        readonly HashSet<string> collapsedSections = new HashSet<string>(StringComparer.Ordinal)
        {
            "Skipped & Claims",
            "Component Props",
        };
        readonly List<PropsRow> displayRows = new List<PropsRow>();

        string selectedFieldPath;
        string pendingFieldNodeId;
        string pendingFieldPath;
        bool refreshingFields;
        string hoveredRowKey;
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
        public event Action<TreeNode, Field> FieldFocusChanged;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<List<List<object>>> UnbindAllRequested;
        public event Action<TreeNode, string, Vector2> AddComponentRequested;
        public event Action<TreeNode, List<object>, List<List<object>>> RemoveComponentRequested;
        public event Action<TreeNode, string, string, VisualElement> PickRefAssetRequested;
        public event Action<TreeNode, SwapInfo> SwapConfirmRequested;
        public event Action<string> PingAssetRequested;
        public event Action<TreeNode, bool> ExcludeNodeRequested;
        public event Action<TreeNode, bool> PassThroughNodeRequested;
        public event Action<TreeNode, List<object>> UnpairNodeRequested;
        public event Action<string, Leaf> JumpToBindingRequested;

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
            headerIconLabel = new Label { name = "f2u-props-title" };
            headerIconLabel.AddToClassList("f2u-bar-label");
            bar.Add(headerIconLabel);

            filterMenu = new ToolbarMenu { name = "f2u-props-filter" };
            filterMenu.AddToClassList("f2u-filter-menu");
            filterMenu.Add(NativeUi.Icon("FilterByType"));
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
            swapBanner.AddToClassList("f2u-swap-banner");
            swapBanner.style.display = DisplayStyle.None;

            swapLabel = new Label { pickingMode = PickingMode.Ignore };
            swapLabel.style.flexGrow = 1f;
            swapLabel.style.flexShrink = 1f;
            swapLabel.style.overflow = Overflow.Hidden;
            swapLabel.style.textOverflow = TextOverflow.Ellipsis;
            swapLabel.style.whiteSpace = WhiteSpace.NoWrap;
            swapBanner.Add(swapLabel);

            swapConfirmBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Swap, "f2u-props-swap-confirm", "Confirm Swap Prefab", () =>
            {
                if (currentNode != null && currentSwapInfo != null && currentSwapInfo.owned)
                    SwapConfirmRequested?.Invoke(currentNode, currentSwapInfo);
            });
            swapConfirmBtn.style.flexShrink = 0f;
            swapBanner.Add(swapConfirmBtn);
            Root.Add(swapBanner);

            showAllFields = new Button(ToggleOverridesOnly)
            {
                name = "f2u-props-show-all",
                text = "Show all fields (O)",
            };
            showAllFields.style.display = DisplayStyle.None;
            Root.Add(showAllFields);

            emptyMessage = new Label { name = "f2u-props-empty" };
            emptyMessage.AddToClassList("f2u-muted");
            emptyMessage.style.flexGrow = 1f;
            emptyMessage.style.unityTextAlign = TextAnchor.MiddleCenter;
            emptyMessage.style.whiteSpace = WhiteSpace.Normal;
            Root.Add(emptyMessage);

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
            Clear();
        }

        public void SetMultiSelection(int count, TreeNode focusNode)
        {
            if (count > 1)
            {
                multiBanner.text = $"{count} selected";
                multiBanner.style.display = DisplayStyle.Flex;
            }
            else
            {
                multiBanner.style.display = DisplayStyle.None;
            }
        }

        public void Clear()
        {
            ResetFields(null, "Select a Figma layer");
            multiBanner.style.display = DisplayStyle.None;
        }

        public void BeginLoading(TreeNode node)
        {
            if (node == null) { Clear(); return; }
            if (currentNode?.id != node.id)
            {
                ResetFields(node, node.w > 0 && node.h > 0
                    ? $"{node.w:0.##} × {node.h:0.##}\nLoading properties…"
                    : "Loading properties…");
                return;
            }
            // Keep the scroll position on refresh, but the old rows are no longer actionable.
            refreshingFields = true;
            listView.SetEnabled(false);
            swapConfirmBtn.SetEnabled(false);
        }

        public void ShowError(TreeNode node, string reason)
        {
            ResetFields(node, "Could not load fields. Select the layer to retry.", reason);
        }

        void SetHeader(TreeNode node)
        {
            FigmaIcons.SetIconType(headerIcon, node?.type);
            headerIcon.style.display = node == null ? DisplayStyle.None : DisplayStyle.Flex;
            headerIconLabel.text = node?.name ?? "";
            headerIconLabel.tooltip = node?.name;
        }

        void ResetFields(TreeNode node, string message, string detail = null)
        {
            refreshingFields = false;
            currentNode = null;
            currentFields = null;
            currentComponentsInfo = null;
            currentNodeSuppressed = null;
            currentSwapInfo = null;
            currentComponentProps = null;
            selectedFieldPath = null;
            if (node == null || message != null || pendingFieldNodeId != node.id)
            {
                pendingFieldNodeId = null;
                pendingFieldPath = null;
            }
            hoveredRowKey = null;
            SetHeader(node);
            showAllFields.style.display = DisplayStyle.None;
            swapBanner.style.display = DisplayStyle.None;
            emptyMessage.text = message;
            emptyMessage.tooltip = detail;
            emptyMessage.style.display = message == null ? DisplayStyle.None : DisplayStyle.Flex;
            listView.style.display = DisplayStyle.None;
            displayRows.Clear();
            listView.RefreshItems();
        }

        public void SelectField(string fieldPath, string nodeId = null)
        {
            if (string.IsNullOrEmpty(fieldPath)) return;
            if (refreshingFields || currentNode == null || (!string.IsNullOrEmpty(nodeId) && currentNode.id != nodeId))
            {
                pendingFieldNodeId = nodeId;
                pendingFieldPath = fieldPath;
                return;
            }
            pendingFieldNodeId = null;
            pendingFieldPath = null;
            var match = currentFields?.FirstOrDefault(f => f.path == fieldPath);
            selectedFieldPath = match?.path;
            if (match != null)
            {
                collapsedSections.Remove(match.section ?? "Other");
                if (!IsOverriddenField(match)) overridesOnly = false;
                if (IsRawField(match, currentFields)) showRaw = true;
                UpdateFilterMenu();
            }
            RebuildDisplayRows();
            FieldFocusChanged?.Invoke(currentNode, match);
            if (match == null) return;
            var index = displayRows.FindIndex(r => r.kind == PropsRowKind.FieldItem && r.field == match);
            if (index >= 0) listView.ScrollToItem(index);
        }

        public void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo,
            Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow) =>
            ShowFields(node, fields, componentsInfo, isOwnRule, isWritableRow, null, node?.swap, null);

        public void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo,
            Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow,
            IReadOnlyList<SuppressedEntry> nodeSuppressed, SwapInfo swapInfo, object componentProps)
        {
            refreshingFields = false;
            listView.SetEnabled(true);
            var sameNode = currentNode?.id == node?.id;
            if (!sameNode)
            {
                selectedFieldPath = null;
                hoveredRowKey = null;
            }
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

            SetHeader(node);

            if (currentSwapInfo != null)
            {
                var fromLabel = !string.IsNullOrEmpty(currentSwapInfo.from) ? NativeUi.UnityTargetLabel(currentSwapInfo.from) : "Old Prefab";
                var toLabel = !string.IsNullOrEmpty(currentSwapInfo.to) ? NativeUi.UnityTargetLabel(currentSwapInfo.to) : "New Prefab";
                swapLabel.text = $"Swap: {fromLabel} → {toLabel} (keep {currentSwapInfo.keepCount}, drop {currentSwapInfo.dropCount})";
                swapLabel.tooltip = swapLabel.text;
                swapConfirmBtn.SetEnabled(currentSwapInfo.owned);
                swapConfirmBtn.tooltip = currentSwapInfo.owned ? "Replace prefab instance and migrate overrides" : "Target object is not owned by Figma Unity Roundtrip";
                swapBanner.style.display = DisplayStyle.Flex;
            }
            else
            {
                swapBanner.style.display = DisplayStyle.None;
            }

            if (!string.IsNullOrEmpty(pendingFieldPath) && (string.IsNullOrEmpty(pendingFieldNodeId) || pendingFieldNodeId == node.id))
            {
                SelectField(pendingFieldPath, node.id);
                return;
            }
            RebuildDisplayRows();
            if (!string.IsNullOrEmpty(selectedFieldPath))
                FieldFocusChanged?.Invoke(node, fields?.FirstOrDefault(f => f.path == selectedFieldPath));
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

        static readonly HashSet<string> RawFieldPaths = new HashSet<string>(StringComparer.Ordinal)
        {
            "absoluteBoundingBox", "absoluteRenderBounds", "borderStrokeWeightsIndependent", "dashPattern", "drawn",
            "strokeJoin", "strokeMiterAngle",
        };

        internal static bool IsRawField(Field f, IReadOnlyList<Field> fields)
        {
            if (f.pairs?.Count > 0) return false;
            if (IsIdentityMatrixField(f) || (!IsOverriddenField(f) && RawFieldPaths.Contains(f.path))) return true;
            if (f.overrideSource != "synthetic") return false;
            // Derived content is bindable even on an unpaired instance. Prefer
            // its named property when the export also supplies a legacy alias.
            if (f.section != "Content") return true;
            bool Named(Field x) => x.path.StartsWith("componentProperties.", StringComparison.Ordinal);
            return !Named(f) && fields.Any(x => x.kind == f.kind && Named(x));
        }

        public List<Leaf> VisiblePairs(Field field)
        {
            var pairs = field?.pairs;
            if (pairs == null) return new List<Leaf>();
            return showSkipped || !pairs.Exists(IsTemplateDomainFault) ? pairs : pairs.FindAll(l => !IsTemplateDomainFault(l));
        }

        public void ToggleOverridesOnly()
        {
            overridesOnly = !overridesOnly;
            UpdateFilterMenu();
            RebuildDisplayRows();
        }

        void UpdateFilterMenu()
        {
            var any = overridesOnly || showSkipped || showRaw;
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
            if (currentNode == null) return;
            showAllFields.style.display = DisplayStyle.None;

            // 1. Components block
            if (currentComponentsInfo != null)
            {
                var key = currentComponentsInfo.At("key").Str();
                var kind = currentComponentsInfo.At("kind").Str();
                var rows = currentComponentsInfo.At("rows").Arr().Select(r => r.Arr()).ToList();
                if (kind == "none" || kind == "pass" || kind == "object")
                {
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.ComponentSummary,
                        compKey = key,
                        compKind = kind,
                        compUnity = currentComponentsInfo.At("unity").Str(),
                        compRow = rows.Count > 0 ? rows[0] : null,
                    });
                }
                else
                {
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.ComponentsHeader,
                        compKey = key,
                        text = $"Component rules ({rows.Count})",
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
                    if (!showRaw && IsRawField(f, currentFields)) continue;
                    if (overridesOnly && !IsOverriddenField(f)) continue;

                    var sec = f.section ?? "Other";
                    if (!bySection.TryGetValue(sec, out var list))
                    {
                        list = new List<Field>();
                        bySection[sec] = list;
                    }
                    list.Add(f);
                }

                if (overridesOnly && currentFields.Count > 0 && bySection.Count == 0)
                    showAllFields.style.display = DisplayStyle.Flex;

                var orderedSections = bySection
                    .OrderBy(kv => kv.Value.Count > 0 ? kv.Value[0].sectionOrder : 99)
                    .ThenBy(kv => kv.Key, StringComparer.Ordinal);

                foreach (var kv in orderedSections)
                {
                    var secName = kv.Key;
                    var isOpen = !collapsedSections.Contains(secName);
                    var headerText = $"{secName} ({kv.Value.Count})";
                    if (!isOpen)
                    {
                        var boundCount = 0;
                        var overrideCount = 0;
                        var faultCount = 0;
                        foreach (var f in kv.Value)
                        {
                            if (IsOverriddenField(f)) overrideCount++;
                            if (f.pairs == null) continue;
                            var hasVisiblePair = false;
                            foreach (var l in f.pairs)
                            {
                                if (IsTemplateDomainFault(l) && !showSkipped) continue;
                                hasVisiblePair = true;
                                if (Land.VisibleFault(l) && !IsTemplateDomainFault(l)) faultCount++;
                            }
                            if (hasVisiblePair) boundCount++;
                        }
                        var summaryParts = new List<string>(3);
                        if (boundCount > 0) summaryParts.Add($"{boundCount} bound");
                        if (overrideCount > 0) summaryParts.Add($"{overrideCount} ov");
                        if (faultCount > 0) summaryParts.Add($"{faultCount} fault{(faultCount > 1 ? "s" : "")}");
                        if (summaryParts.Count > 0) headerText += " (" + string.Join(", ", summaryParts) + ")";
                    }
                    displayRows.Add(new PropsRow
                    {
                        kind = PropsRowKind.SectionHeader,
                        sectionName = secName,
                        sectionOpen = isOpen,
                        text = headerText,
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
                                            text = $"Skipped {NativeUi.UnityTargetLabel(l.Unity)}.{l.Property}",
                                            subtext = l.resolution?.detail ?? "Template mapping does not match target type",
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
                                            text = $"Driven {NativeUi.UnityTargetLabel(l.Unity)}.{l.Property}",
                                            subtext = l.resolution.drivenReason ?? "Driven by Unity component",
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
                                var why = sup.Explanation;
                                var prefix = IsDrivenSuppressed(sup.kind) ? "Driven" : "Skipped";
                                var targetPart = $"{target}{prop}";
                                displayRows.Add(new PropsRow
                                {
                                    kind = PropsRowKind.SuppressedItem,
                                    field = f,
                                    suppressed = sup,
                                    text = string.IsNullOrEmpty(targetPart) ? prefix : $"{prefix} {targetPart}",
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
                                    if (f.path == "componentId" && f.pairs.Count == 0) continue;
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
                                        // Show the winning document font in place. Raw mode retains all declarations.
                                        if (!showRaw && currentIsWritableRow?.Invoke(rr) == true
                                            && rr.Count == 4 && rr[2] is string gid && Apply.Resolve(gid) != null) break;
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
                        var why = sup.Explanation;
                        var prefix = IsDrivenSuppressed(sup.kind) ? "Driven" : "Skipped";
                        var detail = $"{attrPart}{targetPart}";
                        displayRows.Add(new PropsRow
                        {
                            kind = PropsRowKind.SuppressedItem,
                            suppressed = sup,
                            text = string.IsNullOrEmpty(detail) ? prefix : $"{prefix} {detail}",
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
                            subtext = FormatPropValue(kv.Value),
                        });
                    }
                }
            }

            if (selectedFieldPath != null && !displayRows.Exists(r => r.kind == PropsRowKind.FieldItem && r.field.path == selectedFieldPath))
            {
                selectedFieldPath = null;
                FieldFocusChanged?.Invoke(currentNode, null);
            }
            listView.style.display = displayRows.Count > 0 ? DisplayStyle.Flex : DisplayStyle.None;
            emptyMessage.text = "No fields on this layer";
            emptyMessage.tooltip = null;
            var noProps = displayRows.Count == 0 && showAllFields.style.display != DisplayStyle.Flex;
            emptyMessage.style.display = noProps ? DisplayStyle.Flex : DisplayStyle.None;
            listView.style.display = displayRows.Count == 0 ? DisplayStyle.None : DisplayStyle.Flex;
            listView.RefreshItems();
        }

        static bool IsDrivenSuppressed(string kind) =>
            string.Equals(kind, "claimed", StringComparison.OrdinalIgnoreCase)
            || string.Equals(kind, "driven", StringComparison.OrdinalIgnoreCase);

        static string FormatPropValue(object v)
        {
            switch (v)
            {
                case null: return "null";
                case bool b: return b ? "true" : "false";
                case string s: return s;
                case double d: return d.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture);
                default: return Json.Write(v);
            }
        }

        sealed class PropsRowRefs
        {
            public PropsRow Item;
            public string HoverKey;
            public bool HasHoverActions;
            public VisualElement OvMarker;
            public Toggle Arrow;
            public Image Icon;
            public Label StatusPill;
            public Label Primary;
            public Button RefBtn, RevertFont;
            public Image RefIcon;
            public VisualElement RefErrIcon;
            public Label RefLabel;
            public VisualElement ValueBox;
            public Label NullVal;
            public Toggle BoolVal;
            public ColorField ColorVal;
            public Label TextVal;
            public VisualElement Spacer;
            public Button AddCompBtn;
            public VisualElement HoverStrip;
            public Button PingBtn;
            public Button JumpBtn;
            public Button BindingsBtn;
            public Button ActionBtn;
            public Button UnbindBtn;
            public VisualElement StatusZone;
            public VisualElement ErrorIcon;
            public Label FaultCount;
            public VisualElement BindIndicator;
            public Action OnAddComponent;
            public Action OnRefClick;
            public Action OnPing;
            public Action OnJump;
            public Action OnBindings;
            public Action OnAction;
            public Action OnUnbind;
        }

        static string GetPropsRowHoverKey(PropsRow item)
        {
            if (item == null) return null;
            switch (item.kind)
            {
                case PropsRowKind.ComponentSummary:
                    return "cs:" + (item.compKey ?? "");
                case PropsRowKind.ComponentItem:
                    return "ci:" + (item.compRow != null && item.compRow.Count > 2 ? item.compRow[2] as string : "");
                case PropsRowKind.FieldItem:
                    return "fi:" + (item.field?.path ?? "");
                case PropsRowKind.FaultItem:
                    return "fl:" + (item.field?.path ?? "") + ":" + (item.leaf?.Unity ?? "") + ":" + (item.leaf?.Property ?? "");
                case PropsRowKind.SuppressedItem:
                    return "sup:" + (item.text ?? "") + ":" + (item.subtext ?? "");
                case PropsRowKind.RefItem:
                    return "ref:" + (item.field?.path ?? "") + ":" + (item.refKey ?? "") + ":" + (item.refRow != null && item.refRow.Count > 2 ? item.refRow[2] as string : "");
                case PropsRowKind.ComponentPropItem:
                    return "cp:" + (item.text ?? "");
                default:
                    return null;
            }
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

            var ovMarker = new VisualElement { pickingMode = PickingMode.Ignore };
            ovMarker.AddToClassList("f2u-ov-marker");
            ovMarker.style.display = DisplayStyle.None;
            host.Add(ovMarker);
            refs.OvMarker = ovMarker;

            var arrow = new Toggle { pickingMode = PickingMode.Ignore, focusable = false };
            arrow.AddToClassList(Foldout.toggleUssClassName);
            arrow.AddToClassList("f2u-fold-btn");
            arrow.style.width = NativeUi.IconSize;
            arrow.style.height = NativeUi.IconSize;
            arrow.style.marginRight = 2f;
            var arrowInput = arrow.Q(className: Toggle.inputUssClassName);
            if (arrowInput != null) arrowInput.pickingMode = PickingMode.Ignore;
            host.Add(arrow);
            refs.Arrow = arrow;

            var icon = NativeUi.TextureIcon(null);
            icon.style.marginRight = 4f;
            host.Add(icon);
            refs.Icon = icon;

            var statusPill = NativeUi.CreateStatusPill("f2u-prop-status-pill");
            statusPill.style.marginRight = 4f;
            host.Add(statusPill);
            refs.StatusPill = statusPill;

            var primary = new Label { pickingMode = PickingMode.Ignore };
            host.Add(primary);
            refs.Primary = primary;

            var refBtn = new Button { name = "f2u-prop-ref-btn" };
            refBtn.AddToClassList("f2u-ref-btn");
            var refIcon = NativeUi.Icon(null);
            refBtn.Add(refIcon);
            var refErrIcon = EditorIcons.Create(EditorIconKind.Error, Mathf.Max(11f, Mathf.Round(NativeUi.IconSize * 0.85f)));
            refErrIcon.AddToClassList("f2u-error-text");
            refErrIcon.style.marginRight = 3f;
            refErrIcon.style.display = DisplayStyle.None;
            refBtn.Add(refErrIcon);
            var refLabel = new Label { pickingMode = PickingMode.Ignore };
            refBtn.Add(refLabel);
            refBtn.clicked += () => refs.OnRefClick?.Invoke();
            refBtn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            host.Add(refBtn);
            refs.RefBtn = refBtn;
            refs.RefIcon = refIcon;
            refs.RefErrIcon = refErrIcon;
            refs.RefLabel = refLabel;
            refs.RevertFont = new Button(() => refs.OnUnbind?.Invoke()) { name = "f2u-font-revert", text = "Revert" };
            refs.RevertFont.style.flexShrink = 0;
            host.Add(refs.RevertFont);

            var valBox = new VisualElement { pickingMode = PickingMode.Ignore };
            valBox.AddToClassList("f2u-field-val");
            var nullVal = new Label("null") { pickingMode = PickingMode.Ignore };
            nullVal.AddToClassList("f2u-null-val");
            var boolVal = new Toggle { pickingMode = PickingMode.Ignore, focusable = false };
            boolVal.AddToClassList("f2u-readonly-val");
            var boolInput = boolVal.Q(className: Toggle.inputUssClassName);
            if (boolInput != null) boolInput.pickingMode = PickingMode.Ignore;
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

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.style.flexGrow = 1f;
            spacer.style.flexShrink = 1f;
            spacer.style.minWidth = 2f;
            host.Add(spacer);
            refs.Spacer = spacer;

            var addBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Add, "f2u-prop-add-comp", "Add Component",
                () => refs.OnAddComponent?.Invoke());
            addBtn.style.marginLeft = StyleKeyword.Auto;
            host.Add(addBtn);
            refs.AddCompBtn = addBtn;

            var hoverStrip = NativeUi.CreateHoverStrip("f2u-prop-hover-actions");
            refs.PingBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Ping, "f2u-prop-ping", "Ping Asset",
                () => refs.OnPing?.Invoke());
            refs.JumpBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Jump, "f2u-prop-jump", "Jump to Binding",
                () => refs.OnJump?.Invoke());
            refs.BindingsBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Linked, "f2u-prop-bindings", "Bindings Menu",
                () => refs.OnBindings?.Invoke());
            refs.ActionBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Copy, "f2u-prop-action", "Action",
                () => refs.OnAction?.Invoke());
            refs.UnbindBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Unpair, "f2u-prop-unbind", "Unbind",
                () => refs.OnUnbind?.Invoke());
            hoverStrip.Add(refs.PingBtn);
            hoverStrip.Add(refs.JumpBtn);
            hoverStrip.Add(refs.BindingsBtn);
            hoverStrip.Add(refs.ActionBtn);
            hoverStrip.Add(refs.UnbindBtn);
            host.Add(hoverStrip);
            refs.HoverStrip = hoverStrip;

            var statusZone = new VisualElement { name = "f2u-prop-status-zone", pickingMode = PickingMode.Ignore };
            statusZone.AddToClassList("f2u-status-zone");
            statusZone.style.display = DisplayStyle.None;
            host.Add(statusZone);
            refs.StatusZone = statusZone;

            var errIcon = EditorIcons.Create(EditorIconKind.Error, Mathf.Max(11f, Mathf.Round(NativeUi.IconSize * 0.8f)));
            errIcon.name = "f2u-prop-error";
            errIcon.AddToClassList("f2u-error-text");
            errIcon.style.marginLeft = 2f;
            errIcon.style.display = DisplayStyle.None;
            statusZone.Add(errIcon);
            refs.ErrorIcon = errIcon;

            var faultCount = new Label { name = "f2u-prop-fault-count", pickingMode = PickingMode.Ignore };
            faultCount.AddToClassList("f2u-fault-count");
            faultCount.style.display = DisplayStyle.None;
            statusZone.Add(faultCount);
            refs.FaultCount = faultCount;

            var bindIndicator = NativeUi.CreateBindIndicator("f2u-prop-bind");
            statusZone.Add(bindIndicator);
            refs.BindIndicator = bindIndicator;

            host.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (refs.HasHoverActions && !string.IsNullOrEmpty(refs.HoverKey))
                {
                    hoveredRowKey = refs.HoverKey;
                    refs.HoverStrip.style.display = DisplayStyle.Flex;
                }
            });
            host.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (!string.IsNullOrEmpty(refs.HoverKey) && string.Equals(hoveredRowKey, refs.HoverKey, StringComparison.Ordinal))
                    hoveredRowKey = null;
                refs.HoverStrip.style.display = DisplayStyle.None;
            });

            FigmaDragHelper.AttachDrag(host, dragPayloads,
                () => currentNode != null && !refreshingFields ? refs.Item : null,
                () => refs.Item != null && refs.Item.kind == PropsRowKind.FieldItem && refs.Item.field != null && currentNode != null
                    ? new[] { FigmaDragHelper.LeafDrag, currentNode.id, refs.Item.field.path }
                    : null,
                _ =>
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
                    else if (pr.kind == PropsRowKind.FaultItem && pr.leaf != null)
                    {
                        JumpToBinding(pr.field, pr.leaf);
                    }
                });

            return host;
        }

        static void ResetPropsRow(VisualElement host, PropsRowRefs refs)
        {
            host.name = "";
            host.RemoveFromClassList("f2u-row--selected");
            host.RemoveFromClassList("f2u-row--dim");
            host.RemoveFromClassList("f2u-row--inert");
            host.style.borderLeftWidth = 0f;
            host.style.paddingLeft = 4f;
            host.style.opacity = 1f;
            host.tooltip = null;

            refs.HoverKey = null;
            refs.HasHoverActions = false;

            refs.OvMarker.style.display = DisplayStyle.None;
            refs.Arrow.style.display = DisplayStyle.None;
            refs.Icon.style.display = DisplayStyle.None;
            NativeUi.SetStatusPill(refs.StatusPill, null, null);
            refs.Primary.style.display = DisplayStyle.None;
            refs.Primary.RemoveFromClassList("f2u-muted");
            refs.Primary.RemoveFromClassList("f2u-name");
            refs.Primary.RemoveFromClassList("f2u-name--excluded");
            refs.Primary.RemoveFromClassList("f2u-field-key");
            refs.Primary.RemoveFromClassList("f2u-fault-line");
            refs.Primary.style.unityFontStyleAndWeight = FontStyle.Normal;
            refs.Primary.style.opacity = 1f;
            refs.Primary.style.color = StyleKeyword.Null;
            refs.Primary.tooltip = null;

            refs.RevertFont.style.display = DisplayStyle.None;
            refs.RefBtn.style.display = DisplayStyle.None;
            refs.RefBtn.style.borderTopWidth = StyleKeyword.Null;
            refs.RefBtn.style.borderBottomWidth = StyleKeyword.Null;
            refs.RefBtn.style.borderLeftWidth = StyleKeyword.Null;
            refs.RefBtn.style.borderRightWidth = StyleKeyword.Null;
            refs.RefIcon.style.display = DisplayStyle.Flex;
            refs.RefErrIcon.style.display = DisplayStyle.None;
            refs.RefLabel.RemoveFromClassList("f2u-muted");
            refs.RefLabel.RemoveFromClassList("f2u-name");
            refs.RefLabel.RemoveFromClassList("f2u-error-text");
            refs.RefLabel.style.color = StyleKeyword.Null;

            refs.ValueBox.style.display = DisplayStyle.None;
            refs.Spacer.style.display = DisplayStyle.Flex;
            refs.AddCompBtn.style.display = DisplayStyle.None;

            refs.HoverStrip.style.display = DisplayStyle.None;
            refs.PingBtn.style.display = DisplayStyle.None;
            refs.JumpBtn.style.display = DisplayStyle.None;
            refs.BindingsBtn.style.display = DisplayStyle.None;
            refs.ActionBtn.style.display = DisplayStyle.None;
            refs.UnbindBtn.style.display = DisplayStyle.None;

            refs.StatusZone.style.display = DisplayStyle.None;
            refs.ErrorIcon.style.display = DisplayStyle.None;
            refs.ErrorIcon.tooltip = null;
            refs.ErrorIcon.pickingMode = PickingMode.Ignore;
            refs.FaultCount.style.display = DisplayStyle.None;
            NativeUi.SetBindIndicator(refs.BindIndicator, null, 0, null);

            refs.OnAddComponent = null;
            refs.OnRefClick = null;
            refs.OnPing = null;
            refs.OnJump = null;
            refs.OnBindings = null;
            refs.OnAction = null;
            refs.OnUnbind = null;
        }

        void BindValueBox(PropsRowRefs refs, object v)
        {
            refs.ValueBox.style.display = DisplayStyle.Flex;
            refs.Spacer.style.display = DisplayStyle.None;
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
                    var j = showRaw ? Json.Write(v) : "(object)";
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
            refs.HoverKey = GetPropsRowHoverKey(item);

            switch (item.kind)
            {
                case PropsRowKind.ComponentSummary:
                {
                    var compLabel = NativeUi.UnityTargetLabel(item.compUnity);
                    string summaryTip;
                    if (item.compKind == "none")
                    {
                        summaryTip = showRaw && !string.IsNullOrEmpty(item.compKey)
                            ? $"Excluded from sync\n{item.compKey}"
                            : "Excluded from sync";
                        NativeUi.SetStatusPill(refs.StatusPill, "Excluded", "excl", summaryTip);
                        refs.Primary.text = "Excluded";
                        refs.Primary.AddToClassList("f2u-name");
                        refs.Primary.AddToClassList("f2u-name--excluded");
                        refs.Primary.style.display = DisplayStyle.Flex;
                        NativeUi.UpdateHoverIconBtn(refs.ActionBtn, EditorIconKind.Include, "Include", visible: true);
                        refs.OnAction = () => ExcludeNodeRequested?.Invoke(currentNode, false);
                        refs.HasHoverActions = true;
                    }
                    else if (item.compKind == "pass")
                    {
                        summaryTip = showRaw && !string.IsNullOrEmpty(item.compKey)
                            ? $"Pass-through (children keep layout)\n{item.compKey}"
                            : "Pass-through";
                        NativeUi.SetStatusPill(refs.StatusPill, "Children only", "pass", summaryTip);
                        refs.Primary.text = "Pass-through";
                        refs.Primary.AddToClassList("f2u-name");
                        refs.Primary.style.display = DisplayStyle.Flex;
                        NativeUi.UpdateHoverIconBtn(refs.ActionBtn, EditorIconKind.Unpass, "Remove Pass-through", visible: true);
                        refs.OnAction = () => PassThroughNodeRequested?.Invoke(currentNode, false);
                        refs.HasHoverActions = true;
                    }
                    else
                    {
                        var compObj = !string.IsNullOrEmpty(item.compUnity) ? Apply.Resolve(item.compUnity) : null;
                        var compPath = compObj != null ? AssetDatabase.GetAssetPath(compObj) : null;
                        refs.Icon.image = (!string.IsNullOrEmpty(compPath) ? AssetDatabase.GetCachedIcon(compPath) : null)
                            ?? (compObj != null ? EditorGUIUtility.ObjectContent(compObj, compObj.GetType()).image : null)
                            ?? EditorGUIUtility.IconContent("Prefab Icon").image;
                        refs.Icon.style.display = DisplayStyle.Flex;
                        refs.Primary.text = !string.IsNullOrEmpty(compLabel) ? compLabel : "Prefab";
                        refs.Primary.AddToClassList("f2u-name");
                        refs.Primary.style.display = DisplayStyle.Flex;

                        summaryTip = !string.IsNullOrEmpty(compLabel) ? $"Mapped Prefab: {compLabel}" : "Mapped Prefab";
                        if (showRaw)
                        {
                            if (!string.IsNullOrEmpty(item.compKey)) summaryTip += $"\n{item.compKey}";
                            if (!string.IsNullOrEmpty(item.compUnity)) summaryTip += $"\n{item.compUnity}";
                        }

                        if (!string.IsNullOrEmpty(item.compUnity))
                        {
                            NativeUi.UpdateHoverIconBtn(refs.PingBtn, EditorIconKind.Ping, "Ping Prefab", visible: true, enabled: compObj != null);
                            refs.OnPing = () => PingAssetRequested?.Invoke(item.compUnity);
                            refs.HasHoverActions = true;
                        }
                        var pairRow = item.compRow ?? currentNode?.pair;
                        var writable = pairRow != null && currentIsWritableRow != null && currentIsWritableRow(pairRow);
                        if (writable)
                        {
                            NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, "Unpair", visible: true);
                            refs.OnUnbind = () => UnpairNodeRequested?.Invoke(currentNode, pairRow);
                            refs.HasHoverActions = true;
                        }
                    }
                    refs.Primary.tooltip = summaryTip;
                    host.tooltip = summaryTip;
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
                    refs.StatusZone.style.display = DisplayStyle.Flex;
                    var compBindTip = writable ? "Direct component rule" : "Inherited component rule";
                    if (showRaw && r[0] is string rk && !string.IsNullOrEmpty(rk)) compBindTip += $"\n{rk}";
                    NativeUi.SetBindIndicator(refs.BindIndicator, writable ? "direct" : "inherited", 1, compBindTip);
                    if (writable)
                    {
                        NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Remove, "Remove Component", visible: true);
                        refs.OnUnbind = () => RemoveComponentRequested?.Invoke(currentNode, captured, allRows);
                        refs.HasHoverActions = true;
                    }
                    else
                    {
                        host.AddToClassList("f2u-row--inert");
                    }
                    break;
                }
                case PropsRowKind.SectionHeader:
                {
                    refs.Arrow.SetValueWithoutNotify(item.sectionOpen);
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
                    host.name = "f2u-field-" + f.path;
                    host.EnableInClassList("f2u-row--selected", f.path == selectedFieldPath);

                    var isOverride = IsOverriddenField(f);
                    var isInherited = string.Equals(f.overrideSource, "inherited", StringComparison.Ordinal);
                    if (isOverride)
                    {
                        refs.OvMarker.style.display = DisplayStyle.Flex;
                        host.style.paddingLeft = 5f;
                    }
                    else
                    {
                        host.style.paddingLeft = 8f;
                    }
                    if (isInherited) host.style.opacity = 0.62f;

                    var fieldTitle = f.label ?? f.path;
                    var stateDesc = isInherited ? "Inherited" : isOverride ? "Overridden" : null;
                    var tip = string.IsNullOrEmpty(stateDesc) ? fieldTitle : $"{fieldTitle} ({stateDesc})";
                    if (!string.IsNullOrEmpty(f.displayValue))
                        tip += $"\nValue: {f.displayValue}";
                    if (showRaw || f.path.StartsWith("componentProperties.", StringComparison.Ordinal))
                    {
                        tip += $"\nPath: {f.path}" + (string.IsNullOrEmpty(f.overrideSource) ? "" : $" ({f.overrideSource})");
                        if (showRaw && f.value != null) tip += $"\nRaw: {f.value}";
                    }
                    tip += "\nDrag to a Unity property or select this field, then click Bind in the Inspector.";
                    refs.Primary.text = fieldTitle;
                    refs.Primary.tooltip = tip;
                    refs.Primary.AddToClassList("f2u-field-key");
                    if (isOverride) refs.Primary.style.unityFontStyleAndWeight = FontStyle.Bold;
                    refs.Primary.style.display = DisplayStyle.Flex;

                    BindValueBox(refs, string.IsNullOrEmpty(f.displayValue) ? f.value : f.displayValue);
                    ApplyFieldBindings(currentNode, f, refs, currentIsWritableRow);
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

                    if (item.leaf != null)
                    {
                        NativeUi.UpdateHoverIconBtn(refs.JumpBtn, EditorIconKind.Jump, "Jump to Binding", visible: true);
                        refs.OnJump = () => JumpToBinding(item.field, item.leaf);
                        refs.HasHoverActions = true;

                        var decl = item.leaf.declared ?? item.leaf.pair;
                        if (decl != null && currentIsWritableRow != null && currentIsWritableRow(decl))
                        {
                            NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, "Unbind", visible: true);
                            refs.OnUnbind = () => UnpairRequested?.Invoke(currentNode, decl);
                        }
                    }
                    break;
                }
                case PropsRowKind.SuppressedItem:
                {
                    host.style.paddingLeft = 14f;
                    host.style.opacity = 0.72f;
                    refs.Primary.text = item.text;
                    refs.Primary.AddToClassList("f2u-name");
                    refs.Primary.style.display = DisplayStyle.Flex;
                    if (!string.IsNullOrEmpty(item.subtext))
                    {
                        refs.ValueBox.style.display = DisplayStyle.Flex;
                        refs.Spacer.style.display = DisplayStyle.None;
                        refs.NullVal.style.display = DisplayStyle.None;
                        refs.BoolVal.style.display = DisplayStyle.None;
                        refs.ColorVal.style.display = DisplayStyle.None;
                        refs.TextVal.text = "— " + item.subtext;
                        refs.TextVal.style.display = DisplayStyle.Flex;
                    }
                    var copyText = string.IsNullOrEmpty(item.subtext) ? item.text : item.text + " — " + item.subtext;
                    NativeUi.UpdateHoverIconBtn(refs.ActionBtn, EditorIconKind.Copy, "Copy", visible: true);
                    refs.OnAction = () => EditorGUIUtility.systemCopyBuffer = copyText;
                    refs.HasHoverActions = true;
                    host.tooltip = string.IsNullOrEmpty(item.subtext) ? item.text : item.text + "\n" + item.subtext;
                    break;
                }
                case PropsRowKind.RefItem:
                {
                    host.style.paddingLeft = 16f;
                    var f = item.field;
                    var refKey = item.refKey;
                    refs.RefBtn.style.display = DisplayStyle.Flex;
                    refs.Spacer.style.display = DisplayStyle.None;
                    refs.OnRefClick = () => PickRefAssetRequested?.Invoke(currentNode, f.path, refKey, refs.RefBtn);
                    if (item.refRow == null)
                    {
                        var assetKind = f.path == "fontName" ? "Font" : "Sprite";
                        var pickTip = string.IsNullOrEmpty(item.refLabel) ? $"Pick Unity {assetKind}…" : $"Pick {assetKind} for {item.refLabel}";
                        if (showRaw && !string.IsNullOrEmpty(refKey)) pickTip += $"\n{refKey}";
                        refs.RefBtn.tooltip = pickTip;
                        refs.RefIcon.image = EditorGUIUtility.IconContent("Search Icon").image;
                        refs.RefLabel.text = string.IsNullOrEmpty(item.refLabel) ? $"Pick {assetKind}…" : $"Pick {assetKind}: {item.refLabel}";
                        refs.RefLabel.AddToClassList("f2u-muted");
                    }
                    else
                    {
                        var font = f.path == "fontName";

                        var rr = item.refRow;
                        var gid = rr[2] as string;
                        var assetName = NativeUi.UnityTargetLabel(gid);
                        var assetObj = Apply.Resolve(gid);
                        var assetPath = assetObj != null ? AssetDatabase.GetAssetPath(assetObj) : null;
                        if (assetObj != null)
                        {
                            var objIcon = (!string.IsNullOrEmpty(assetPath) ? AssetDatabase.GetCachedIcon(assetPath) : null)
                                ?? EditorGUIUtility.ObjectContent(assetObj, assetObj.GetType()).image;
                            refs.RefErrIcon.style.display = DisplayStyle.None;
                            refs.RefIcon.style.display = DisplayStyle.Flex;
                            refs.RefIcon.image = objIcon;
                            var exception = rr[0] is string binding && binding.StartsWith("ref:", StringComparison.Ordinal);
                            var caption = font ? assetObj.name : $"{assetName} ({assetObj.GetType().Name})";
                            refs.RefLabel.text = exception ? caption + " (layer)" : caption;
                            refs.RefLabel.AddToClassList("f2u-name");
                            var refTip = string.IsNullOrEmpty(assetPath)
                                ? $"{assetName} ({assetObj.GetType().Name})"
                                : $"{assetName} ({assetObj.GetType().Name})\n{assetPath}";
                            if (showRaw && !string.IsNullOrEmpty(refKey)) refTip += $"\n{refKey}";
                            refs.RefBtn.tooltip = font ? (currentIsWritableRow?.Invoke(rr) == true ? "Change font" : "Inherited font") + "\n" + refTip : refTip;
                        }
                        else
                        {
                            refs.RefIcon.style.display = DisplayStyle.None;
                            refs.RefErrIcon.style.display = DisplayStyle.Flex;
                            refs.RefLabel.text = string.IsNullOrEmpty(assetName) || assetName == gid ? "Missing asset" : $"{assetName} (Missing asset)";
                            refs.RefLabel.AddToClassList("f2u-name");
                            refs.RefLabel.AddToClassList("f2u-error-text");
                            var missTip = string.IsNullOrEmpty(assetName) || assetName == gid
                                ? "Missing Unity asset"
                                : $"Missing Unity asset: {assetName}";
                            if (showRaw)
                            {
                                if (!string.IsNullOrEmpty(gid)) missTip += $"\n{gid}";
                                if (!string.IsNullOrEmpty(refKey)) missTip += $"\n{refKey}";
                            }
                            refs.RefBtn.tooltip = missTip;
                        }

                        var writable = currentIsWritableRow != null && currentIsWritableRow(rr);
                        var declared = rr;
                        refs.StatusZone.style.display = DisplayStyle.Flex;
                        var refBindTip = string.IsNullOrEmpty(item.refLabel)
                            ? (writable ? "Direct asset binding" : "Inherited asset binding")
                            : $"{item.refLabel} ({(writable ? "direct" : "inherited")})";
                        if (showRaw && !string.IsNullOrEmpty(refKey)) refBindTip += $"\n{refKey}";
                        NativeUi.SetBindIndicator(refs.BindIndicator, writable ? "direct" : "inherited", 1, refBindTip);

                        NativeUi.UpdateHoverIconBtn(refs.PingBtn, EditorIconKind.Ping, "Ping Asset", visible: true, enabled: assetObj != null);
                        refs.OnPing = () => PingAssetRequested?.Invoke(gid);
                        if (writable)
                        {
                            if (font)
                            {
                                refs.RevertFont.tooltip = "Remove this font mapping and inherit from the next table.";
                                refs.RevertFont.style.display = DisplayStyle.Flex;
                            }
                            else NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, "Unbind", visible: true);
                            refs.OnUnbind = () => UnpairRequested?.Invoke(currentNode, declared);
                        }
                        refs.HasHoverActions = true;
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
                    refs.Spacer.style.display = DisplayStyle.None;
                    refs.NullVal.style.display = DisplayStyle.None;
                    refs.BoolVal.style.display = DisplayStyle.None;
                    refs.ColorVal.style.display = DisplayStyle.None;
                    refs.TextVal.text = item.subtext;
                    refs.TextVal.style.display = DisplayStyle.Flex;
                    NativeUi.UpdateHoverIconBtn(refs.ActionBtn, EditorIconKind.Copy, "Copy", visible: true);
                    refs.OnAction = () => EditorGUIUtility.systemCopyBuffer = item.text + " = " + item.subtext;
                    refs.HasHoverActions = true;
                    host.tooltip = item.text + ": " + item.subtext;
                    break;
                }
            }

            if (refs.HasHoverActions && !string.IsNullOrEmpty(refs.HoverKey) && string.Equals(hoveredRowKey, refs.HoverKey, StringComparison.Ordinal))
                refs.HoverStrip.style.display = DisplayStyle.Flex;
        }

        void JumpToBinding(Field field, Leaf leaf)
        {
            if (currentNode == null || refreshingFields || leaf == null) return;
            selectedFieldPath = field?.path ?? leaf.FieldPath;
            listView.RefreshItems();
            JumpToBindingRequested?.Invoke(selectedFieldPath, leaf);
        }

        void ApplyFieldBindings(TreeNode n, Field f, PropsRowRefs refs,
            Func<List<object>, bool> isWritableRow)
        {
            if (f.pairs == null || f.pairs.Count == 0)
            {
                NativeUi.SetBindIndicator(refs.BindIndicator, null, 0, null);
                return;
            }
            var faultMsgs = new List<string>();
            var entries = new List<(Leaf leaf, string label, bool writable)>();
            foreach (var l in VisiblePairs(f))
            {
                if (Land.VisibleFault(l) && !IsTemplateDomainFault(l))
                    faultMsgs.Add($"{NativeUi.UnityTargetLabel(l.Unity)}.{l.Property} — {l.resolution?.detail}");
                var declared = l.declared ?? l.pair;
                var writable = declared != null && isWritableRow != null && isWritableRow(declared);
                var targetName = NativeUi.UnityTargetLabel(l.Unity);
                var label = string.IsNullOrEmpty(l.Property) ? targetName : targetName + "." + l.Property;
                entries.Add((l, label, writable));
            }
            if (entries.Count == 0)
            {
                NativeUi.SetBindIndicator(refs.BindIndicator, null, 0, null);
                return;
            }

            var writableEntries = entries.Where(x => x.writable).ToList();
            var tip = string.Join("\n", entries.Select(x => string.IsNullOrEmpty(x.leaf.contributors)
                ? x.label
                : $"{x.label}\nShared {(x.leaf.clear ? "clear" : "write")} from {x.leaf.contributors}"));
            var bindState = writableEntries.Count > 0 ? "direct" : "inherited";

            refs.StatusZone.style.display = DisplayStyle.Flex;
            NativeUi.SetBindIndicator(refs.BindIndicator, bindState, entries.Count, tip);

            if (faultMsgs.Count > 0)
            {
                refs.ErrorIcon.tooltip = string.Join("\n", faultMsgs);
                refs.ErrorIcon.pickingMode = PickingMode.Position;
                refs.ErrorIcon.style.display = DisplayStyle.Flex;
                if (faultMsgs.Count > 1)
                {
                    refs.FaultCount.text = $"×{faultMsgs.Count}";
                    refs.FaultCount.style.display = DisplayStyle.Flex;
                }
            }

            refs.HasHoverActions = true;
            NativeUi.UpdateHoverIconBtn(
                refs.JumpBtn,
                EditorIconKind.Jump,
                entries.Count == 1 ? $"Jump to {entries[0].label}" : $"Jump to {entries[0].label} (+{entries.Count - 1})",
                visible: true);
            refs.OnJump = () => JumpToBinding(f, entries[0].leaf);

            if (entries.Count == 1)
            {
                if (entries[0].writable)
                {
                    var decl = entries[0].leaf.declared ?? entries[0].leaf.pair;
                    NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, "Unbind", visible: true);
                    refs.OnUnbind = () =>
                    {
                        if (!refreshingFields && currentNode == n && isWritableRow?.Invoke(decl) == true)
                            UnpairRequested?.Invoke(n, decl);
                    };
                }
            }
            else
            {
                NativeUi.UpdateHoverIconBtn(refs.BindingsBtn, EditorIconKind.Linked, "Bindings Menu", visible: true);
                refs.OnBindings = () =>
                {
                    var item = refs.Item;
                    bool IsCurrent() => !refreshingFields && ReferenceEquals(currentNode, n) && displayRows.Contains(item);
                    var menu = new GenericMenu();
                    for (var i = 0; i < entries.Count; i++)
                    {
                        var idx = i;
                        menu.AddItem(new GUIContent("Jump: " + NativeUi.SafeMenuText(entries[i].label)), false, () =>
                        {
                            if (!IsCurrent()) return;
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
                                () => { if (IsCurrent() && isWritableRow?.Invoke(decl) == true) UnpairRequested?.Invoke(n, decl); });
                        }
                        if (writableEntries.Count > 1)
                        {
                            menu.AddSeparator("");
                            menu.AddItem(new GUIContent("Unbind All Writable"), false, () =>
                            {
                                if (!IsCurrent()) return;
                                var rows = BindingRows.Writable(writableEntries.Select(we => we.leaf.declared ?? we.leaf.pair), isWritableRow);
                                if (rows.Count > 0) UnbindAllRequested?.Invoke(rows);
                            });
                        }
                    }
                    menu.ShowAsContext();
                };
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
                focusable = false,
            };
            cf.AddToClassList("f2u-readonly-val");
            foreach (var child in cf.Children()) child.pickingMode = PickingMode.Ignore;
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

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed class RoundtripWindow : EditorWindow
    {
        internal static readonly List<Dictionary<string, object>> gestureLog = new List<Dictionary<string, object>>();
        internal static readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads =
            new ConditionalWeakTable<VisualElement, Func<string[]>>();
        internal static int held;
        internal static bool gestureRecording;

        sealed class Held : IDisposable
        {
            bool disposed;
            public void Dispose()
            {
                if (disposed) return;
                disposed = true;
                if (held > 0) held--;
            }
        }
        internal static IDisposable Hold() { held++; return new Held(); }
        internal static void LogGesture(string verb, object detail)
        {
            if (!gestureRecording) return;
            gestureLog.Add(new Dictionary<string, object> { ["verb"] = verb, ["detail"] = detail });
            while (gestureLog.Count > 64) gestureLog.RemoveAt(0);
        }

        internal readonly EditorState state = new EditorState();
        internal List<Leaf> lastLeaves;
        Dictionary<string, List<string>> lastKeyFaultDetails = new Dictionary<string, List<string>>();

        EditorFoldState foldState = EditorFold.Init;
        int foldLogCount;
        internal EditorFoldState FoldState => foldState;
        internal FigmaTreePane TreePane => treePane;
        internal string CurrentDocPath => W?.CurrentDoc;
        internal string CurrentError => foldState.LastError;

        Workspace W => Workspace.instance;

        TopBar topBar;
        string exportedFile, exportDetail, reverseStatus;
        int reversePlanSeq;
        NativePickerPopup pickerPopup;
        ToolbarPopovers popovers;
        FigmaTreePane treePane;
        FigmaPropsPane propsPane;
        UnityTargetPane targetPane;
        UnityInspectorPane inspectorPane;
        PrefabPreviewPane previewPane;
        BusyOverlay treeBusy, propsBusy, inspectorBusy, targetBusy, previewBusy;
        DragAndScopeController dragController;
        RoundtripActions actions;
        SplitLayout body;
        bool rightPaneVisible = true;
        Object lastInspectedTarget;
        Vector2 lastPointerPos;

        bool reloadFresh;
        bool revalidateDirty;
        bool revalidateScheduled;
        bool revalidateRunning;
        bool revalidateAffectsSelectedFields;
        bool revalidateAffectsSelectedPreview;

        bool CanEditRules => !state.IsBusy(BusyDomain.Unity) && !state.IsBusy(BusyDomain.Doc);

        [MenuItem("Window/Figma Unity Roundtrip")]
        public static void Open()
        {
            var window = GetWindow<RoundtripWindow>();
            window.titleContent = new GUIContent("Figma Unity Roundtrip");
        }

        public static void Changed()
        {
            foreach (var w in Resources.FindObjectsOfTypeAll<RoundtripWindow>()) _ = w.Reload(true);
        }

        internal static void RulesSaved()
        {
            // The editor already displays the pending rows. Persisting those
            // very rows changes no source data. External edits still use Changed.
            foreach (var w in Resources.FindObjectsOfTypeAll<RoundtripWindow>())
            {
                w.RefreshTopBar();
                if (w.revalidateRunning) w.ScheduleBackgroundRevalidate();
            }
        }

        EditorFoldState Dispatch(EditorCmd cmd)
        {
            var changedDoc = cmd.Kind == EditorCmdKind.DocOpened || cmd.Kind == EditorCmdKind.DocClosed;
            if (changedDoc)
            {
                state.fieldsQ.Next();
                state.reloadQ.Next();
                lastLeaves = null;
                lastKeyFaultDetails.Clear();
                topBar?.ClearResult();
            }
            foldLogCount++;
            foldState = EditorFold.Step(foldState, cmd);
            W.selectedNode = foldState.SelectedNodeId;
            if (changedDoc && treePane != null)
            {
                treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
                treePane.Sketch.Show(null, new List<TreeNode>(), null);
                propsPane.Clear();
                lastInspectedTarget = null;
                inspectorPane.Clear();
                previewPane.ClearPreview();
                targetPane.UnloadRoot();
            }
            topBar?.SetError(foldState.LastError);
            RefreshTopBar();
            SyncActiveFigmaSelectionToRightPanes();
            return foldState;
        }

        void SyncActiveFigmaSelectionToRightPanes()
        {
            targetPane?.SetActiveFigmaNode(foldState.SelectedNode);
            inspectorPane?.SetActiveFigmaSelection(foldState.SelectedNode, foldState.SelectedFieldPath,
                string.IsNullOrEmpty(foldState.SelectedFieldPath) ? null : FigmaKind(foldState.SelectedFieldPath));
        }

        public void CreateGUI()
        {
            DisposeUnityPanes();
            var root = rootVisualElement;
            root.name = "f2u-root";
            root.focusable = true;
            root.Clear();
            var sheet = AssetDatabase.LoadAssetAtPath<StyleSheet>("Packages/com.roundtrip/Editor/Roundtrip.uss");
            if (sheet != null) root.styleSheets.Add(sheet);
            root.AddToClassList("f2u");

            state.BusyChanged -= OnBusyChanged;
            state.BusyChanged += OnBusyChanged;
            state.BusyLabelChanged -= OnBusyLabelChanged;
            state.BusyLabelChanged += OnBusyLabelChanged;
            Undo.undoRedoPerformed -= OnUndoRedo;
            Undo.undoRedoPerformed += OnUndoRedo;

            pickerPopup = new NativePickerPopup(root);
            popovers = new ToolbarPopovers(root, () => { RefreshTopBar(); _ = Reload(true); });

            popovers.RefreshBar = () => { RefreshTopBar(); _ = Reload(false); };
            popovers.DocumentNodes = () => foldState.Nodes;
            popovers.ToggleCaption = (rows, add) => {
                if (!state.IsBusy(BusyDomain.Unity)) _ = actions.SetRows("Bind prefab label", add ? rows : null, add ? null : rows);
            };
            popovers.ChoosePrefab = (key, target) =>
            {
                if (CanEditRules)
                    _ = actions.SetPair(new List<object> { key, "", target, "" }, true, "Choose prefab");
            };

            topBar = new TopBar();
            topBar.ErrorDismissed += () => Dispatch(EditorCmd.ClearError());
            topBar.ResultRequested += (anchor, error, detail, output) =>
            {
                var syncIssue = !string.IsNullOrEmpty(error) && error == actions.LastResultIssue;
                var isExport = string.IsNullOrEmpty(error) && detail == exportDetail && !string.IsNullOrEmpty(exportedFile);
                Dictionary<string, TreeNode> byKey = null;
                popovers.ShowResult(anchor, string.IsNullOrEmpty(error) ? detail : error,
                    syncIssue ? actions.LastOutput : output, syncIssue ? actions.LastFontIssues : null,
                    node => OnJumpToFigmaBindingRequested(node, "fontName"),
                    isExport ? exportedFile : null,
                    isExport ? (path => { topBar.SetDirection(false, notify: false); OpenRecentDoc(path); }) : null,
                    actions.LastRenderNotices, keys => {
                        byKey ??= foldState.Nodes.Where(x => x.key != null).GroupBy(x => x.key)
                            .ToDictionary(x => x.Key, x => x.First());
                        var ids = new List<string>();
                        foreach (var key in keys)
                        {
                            if (string.IsNullOrEmpty(key)) return null;
                            if (!byKey.TryGetValue(key, out var layer)) layer = foldState.FindNode(key);
                            if (layer == null) return null;
                            ids.Add(layer.id);
                        }
                        return () => treePane.RevealSelection(ids);
                    });
            };
            topBar.OpenDocRequested += ImportDoc;
            topBar.OpenDefaultDocRequested += () => OpenRecentDoc(RoundtripSettings.DefaultDocPath);
            topBar.OpenRecentRequested += OpenRecentDoc;
            topBar.ClearRecentRequested += () =>
            {
                W.recentDocs.Clear();
                W.Commit();
                RefreshTopBar();
            };
            topBar.CloseDocRequested += CloseDoc;
            topBar.RulesRequested += anchor => popovers.Toggle(ToolbarPopoverKind.Rules, anchor);
            topBar.SaveRequested += () => actions.SaveRules();
            topBar.DiscardRequested += anchor => popovers.ShowDiscard(anchor, () => actions.DiscardPending());
            topBar.GenerateRequested += () => _ = GenerateActiveOrSelected();
            topBar.SyncRequested += () => _ = actions.RunSync();
            topBar.ExportRequested += anchor => OpenExportPopover(anchor);
            topBar.DirectionChanged += OnDirectionChanged;
            topBar.RightPaneToggled += SetRightPaneVisible;
            topBar.PathsRequested += anchor => popovers.Toggle(ToolbarPopoverKind.Paths, anchor);
            root.Add(topBar.Root);
            root.RegisterCallback<PointerDownEvent>(e => lastPointerPos = e.position, TrickleDown.TrickleDown);
            root.RegisterCallback<PointerMoveEvent>(e => lastPointerPos = e.position, TrickleDown.TrickleDown);
            root.RegisterCallback<KeyDownEvent>(OnWindowKeyDown, TrickleDown.TrickleDown);

            actions = new RoundtripActions(
                W, state, Req, FigmaKind,
                err => Dispatch(string.IsNullOrEmpty(err) ? EditorCmd.ClearError() : EditorCmd.ReportError(err)),
                Reload,
                leaves =>
                {
                    lastLeaves = leaves;
                    var nextKeys = new Dictionary<string, LeafFault>();
                    var nextDetails = new Dictionary<string, List<string>>();
                    if (leaves != null)
                    {
                        foreach (var l in leaves)
                        {
                            if (!Land.VisibleFault(l)) continue;
                            var owner = l.at ?? l.Key;
                            if (string.IsNullOrEmpty(owner)) continue;
                            if (!nextKeys.ContainsKey(owner))
                                nextKeys[owner] = l.resolution.fault;
                            if (!nextDetails.TryGetValue(owner, out var list))
                                nextDetails[owner] = list = new List<string>();
                            var desc = $"{l.FieldPath} → {NativeUi.UnityTargetLabel(l.Unity)}.{l.Property}: {l.resolution.fault}"
                                + (string.IsNullOrEmpty(l.resolution.detail) ? "" : " (" + l.resolution.detail + ")");
                            list.Add(desc);
                        }
                    }
                    lastKeyFaultDetails = nextDetails;
                    Dispatch(EditorCmd.UpdateKeyFaults(nextKeys));
                    if (treePane != null && foldState.Nodes.Count > 0)
                    {
                        treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
                        treePane.SetNodeFaults(lastKeyFaultDetails);
                    }
                },
                OnRulesMutated);

            actions.Completed += topBar.ShowResult;
            treePane = new FigmaTreePane(dragPayloads, IsWritableRow);
            propsPane = new FigmaPropsPane(dragPayloads);
            targetPane = new UnityTargetPane(IsWritableRow);
            inspectorPane = new UnityInspectorPane();
            previewPane = new PrefabPreviewPane();

            treeBusy = new BusyOverlay();
            treePane.Root.Add(treeBusy);
            propsBusy = new BusyOverlay();
            propsPane.Root.Add(propsBusy);
            inspectorBusy = new BusyOverlay();
            inspectorPane.Root.Add(inspectorBusy);
            targetBusy = new BusyOverlay();
            targetPane.Root.Add(targetBusy);
            previewBusy = new BusyOverlay();
            previewPane.Add(previewBusy);

            var rightCol = new SplitLayout(false, new VisualElement[] { targetPane.Root, previewPane }, new[] { 0.62f, 0.38f });
            rightCol.AddToClassList("f2u-col");

            body = new SplitLayout(true,
                new VisualElement[] { treePane.Root, propsPane.Root, inspectorPane.Root, rightCol },
                new[] { 0.22f, 0.28f, 0.28f, 0.22f });
            body.SetPaneVisible(3, rightPaneVisible);
            topBar.SetRightPaneVisible(rightPaneVisible);
            root.Add(body);
            root.Add(topBar.Status);

            dragController = new DragAndScopeController(
                root,
                id => foldState.FindNode(id),
                () => foldState.Nodes,
                FigmaKind,
                () => targetPane,
                () => inspectorPane,
                () => W);
            dragController.WireDropSurfaces(targetPane, inspectorPane);
            dragController.LitKeyChanged += k =>
            {
                treePane.SetLitKey(k);
                treePane.Sketch.lit = k == null
                    ? null
                    : new HashSet<string>(foldState.Nodes.Where(x => x.names.Contains(k)).Select(x => x.id));
                treePane.Sketch.Relight();
            };
            dragController.PairWriteRequested += pair => _ = actions.SetPair(pair, true, "Pair");
            dragController.AddComponentTypeRequested += (n, key, addr) => _ = actions.AddComponentType(n, key, addr);

            treePane.NodeSelected += OnNodeSelected;
            treePane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            treePane.PassThroughRequested += (n, on) =>
            {
                if (on) ApplyNodeScopeWithChoice(n, "pass");
                else SetNodeSentinel(n, "pass", false, FigmaTreePane.ResolvePassKey(n), "Remove Pass-through");
            };
            treePane.ExcludeRequested += (n, on) =>
            {
                if (on) ApplyNodeScopeWithChoice(n, "none");
                else SetNodeSentinel(n, "none", false, FigmaTreePane.ResolveExcludeKey(n), "Include");
            };
            treePane.GenerateNodeRequested += n =>
            {
                if (n == null || state.BlockingBusy) return;
                if (treePane.SelectedCount > 1 && treePane.IsSelected(n.id))
                {
                    _ = GenerateActiveOrSelected();
                    return;
                }
                treePane.SelectNode(n.id, true);
                _ = GenerateActiveOrSelected();
            };
            treePane.JumpToUnityRequested += n =>
            {
                if (n == null || string.IsNullOrEmpty(n.unity)) return;
                if (!rightPaneVisible) SetRightPaneVisible(true);
                if (treePane.SelectedCount <= 1 && foldState.SelectedNodeId != n.id)
                {
                    treePane.SelectNode(n.id, true);
                    return;
                }
                JumpToUnityTarget(n.unity, null, null, focusProperty: false);
            };
            treePane.BulkPassThroughRequested += (nodes, on) =>
            {
                if (!CanEditRules || nodes == null || nodes.Count == 0) return;
                _ = actions.SetBulkWholeRule(nodes, "pass", on, on ? "Pass-through" : "Remove Pass-through", foldState.FindNode);
            };
            treePane.BulkExcludeRequested += (nodes, on) =>
            {
                if (!CanEditRules || nodes == null || nodes.Count == 0) return;
                _ = actions.SetBulkWholeRule(nodes, "none", on, on ? "Exclude" : "Include", foldState.FindNode);
            };
            treePane.BulkGenerateRequested += nodes =>
            {
                if (state.BlockingBusy || nodes == null || nodes.Count == 0) return;
                _ = GenerateActiveOrSelected();
            };
            treePane.BulkUnpairRequested += nodes =>
            {
                if (!CanEditRules || nodes == null || nodes.Count == 0) return;
                _ = actions.UnpairBulk(nodes, IsWritableRow);
            };
            treePane.ScopeTransitionRequested += (n, targetScope) =>
            {
                if (!CanEditRules || n == null || string.IsNullOrEmpty(targetScope)) return;
                if (targetScope == "pass" || targetScope == "none")
                    ApplyNodeScopeWithChoice(n, targetScope);
                else
                    _ = actions.SetNodeScope(n, targetScope);
            };
            treePane.BulkScopeTransitionRequested += (nodes, targetScope) =>
            {
                if (!CanEditRules || nodes == null || nodes.Count == 0 || string.IsNullOrEmpty(targetScope)) return;
                _ = actions.SetBulkScope(nodes, targetScope, foldState.FindNode);
            };
            treePane.SelectionChanged += (count, focus) =>
            {
                propsPane?.SetMultiSelection(count, focus);
                RefreshTopBar();
            };
            treePane.SwapConfirmRequested += (n, swapInfo) =>
            {
                if (n != null) _ = actions.ConfirmSwap(n.id);
            };
            treePane.OpenDocRequested += ImportDoc;
            treePane.DocumentDropped += OpenRecentDoc;
            treePane.OpenDefaultDocRequested += () => OpenRecentDoc(RoundtripSettings.DefaultDocPath);

            propsPane.FieldFocusChanged += (n, field) =>
            {
                if (n == null || n.id != foldState.SelectedNodeId) return;
                Dispatch(EditorCmd.SelectField(n.id, field?.path, Array.Empty<PagerEntry>()));
                inspectorPane.ClearPager();
            };
            propsPane.FieldSelected += (n, f) => OnFieldSelected(n, f);
            propsPane.FieldBindingSelected += (n, f, idx) => OnFieldSelected(n, f, idx);
            propsPane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            propsPane.UnbindAllRequested += rows => _ = actions.SetRows("Unbind All", null, rows);
            propsPane.AddComponentRequested += OpenAddComponentPicker;
            propsPane.RemoveComponentRequested += (n, row, list) => _ = actions.RemoveComponentType(row);
            propsPane.PickRefAssetRequested += OpenRefAssetPicker;
            propsPane.PingAssetRequested += gid =>
            {
                if (string.IsNullOrEmpty(gid)) return;
                var obj = Apply.Resolve(gid);
                if (obj != null) EditorGUIUtility.PingObject(obj);
            };
            propsPane.ExcludeNodeRequested += (n, on) =>
            {
                if (on) ApplyNodeScopeWithChoice(n, "none");
                else SetNodeSentinel(n, "none", false, FigmaTreePane.ResolveExcludeKey(n), "Include");
            };
            propsPane.PassThroughNodeRequested += (n, on) =>
            {
                if (on) ApplyNodeScopeWithChoice(n, "pass");
                else SetNodeSentinel(n, "pass", false, FigmaTreePane.ResolvePassKey(n), "Remove Pass-through");
            };
            propsPane.UnpairNodeRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            propsPane.JumpToBindingRequested += OnJumpToBindingRequested;
            propsPane.SwapConfirmRequested += (n, swapInfo) =>
            {
                if (n != null) _ = actions.ConfirmSwap(n.id);
            };

            targetPane.TargetSelected += OnTargetSelected;
            targetPane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            targetPane.JumpToFigmaNodeRequested += nodeId => treePane.SelectNode(nodeId, true);
            targetPane.QuickPairRequested += OnQuickPairRequested;
            targetPane.QuickAddComponentRequested += OnQuickAddComponentRequested;
            targetPane.QuickRemoveComponentRequested += OnQuickRemoveComponentRequested;

            inspectorPane.PagerMoved += OnPagerMoved;
            inspectorPane.UnbindRequested += row => _ = actions.SetPair(row, false, "Unpair");
            inspectorPane.UnbindAllRequested += rows => _ = actions.SetRows("Unbind All", null, rows);
            inspectorPane.JumpToFigmaBindingRequested += OnJumpToFigmaBindingRequested;
            inspectorPane.RuleRequested += (binding, anchor) =>
            {
                if (!state.BlockingBusy) popovers.ShowRuleOrigin(anchor, binding);
            };
            inspectorPane.QuickBindRequested += OnQuickBindRequested;
            inspectorPane.ConstBindPickerRequested += OpenConstBindPicker;
            inspectorPane.ConstBindRequested += OnQuickBindConstantRequested;

            if (!string.IsNullOrEmpty(W.CurrentDoc) && foldState.CurrentDoc != W.CurrentDoc)
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));
            else
                RefreshTopBar();

            UpdateBusyUi();
            _ = Reload();
        }

        void OnDisable()
        {
            state.BusyChanged -= OnBusyChanged;
            state.BusyLabelChanged -= OnBusyLabelChanged;
            Undo.undoRedoPerformed -= OnUndoRedo;
            DisposeUnityPanes();
            if (Resources.FindObjectsOfTypeAll<RoundtripWindow>().Length <= 1)
                SketchView.ClearPreviewCache();
        }

        /// <summary>
        /// 切换标签会临时移除面板，窗口关闭或重建时才释放绑定和预览场景
        /// </summary>
        void DisposeUnityPanes()
        {
            state.reloadQ.Next();
            state.fieldsQ.Next();
            lastInspectedTarget = null;
            inspectorPane?.Clear();
            targetPane?.Dispose();
            previewPane?.Dispose();
        }

        void OnUndoRedo()
        {
            if (string.IsNullOrEmpty(W.CurrentDoc)) return;
            if (foldState.ActiveDoc != null && string.Equals(foldState.CurrentDoc, W.CurrentDoc, StringComparison.Ordinal))
            {
                revalidateAffectsSelectedFields = true;
                revalidateAffectsSelectedPreview = true;
                RefreshTopBar();
                if (lastInspectedTarget != null) ApplyInspectorMarks(lastInspectedTarget);
                ScheduleBackgroundRevalidate();
                return;
            }
            _ = Reload();
        }

        void RuleMutatesNodeOrLineage(List<List<object>> add, List<List<object>> remove, TreeNode sel, out bool touchesFields, out bool touchesPreview)
        {
            touchesFields = false;
            touchesPreview = false;
            if (sel == null) return;
            if (add == null && remove == null)
            {
                touchesFields = true;
                touchesPreview = true;
                return;
            }

            var keys = new HashSet<string>(StringComparer.Ordinal);
            void Collect(List<List<object>> rows)
            {
                if (rows == null) return;
                for (var i = 0; i < rows.Count; i++)
                {
                    var r = rows[i];
                    if (r != null && r.Count >= 1 && r[0] is string k && !string.IsNullOrEmpty(k))
                        keys.Add(k);
                }
            }
            Collect(add);
            Collect(remove);
            if (keys.Count == 0) return;

            // Font and image keys live on field references, outside the node lineage.
            if (foldState.ActiveFields.Any(field => field.refs.Any(reference => keys.Contains(reference.key))))
            {
                touchesFields = touchesPreview = true;
                return;
            }

            bool MatchesAnyKey(TreeNode node)
            {
                if (node?.names == null) return false;
                for (var i = 0; i < node.names.Count; i++)
                    if (keys.Contains(node.names[i])) return true;
                return false;
            }

            for (var p = sel; p != null; p = p.parent != null ? foldState.FindNode(p.parent) : null)
            {
                if (MatchesAnyKey(p))
                {
                    touchesFields = true;
                    touchesPreview = true;
                    return;
                }
            }

            var nodes = foldState.Nodes;
            if (nodes == null || nodes.Count == 0) return;
            var selIdx = -1;
            for (var i = 0; i < nodes.Count; i++)
            {
                if (ReferenceEquals(nodes[i], sel) || string.Equals(nodes[i].id, sel.id, StringComparison.Ordinal))
                {
                    selIdx = i;
                    break;
                }
            }
            if (selIdx < 0) return;

            var selDepth = nodes[selIdx].depth;
            for (var j = selIdx + 1; j < nodes.Count && nodes[j].depth > selDepth; j++)
            {
                if (MatchesAnyKey(nodes[j]))
                {
                    touchesPreview = true;
                    return;
                }
            }
        }

        static bool HasSpecKey(TreeNode n, string key, bool allowComp = false)
        {
            if (n == null || string.IsNullOrEmpty(key) || n.names == null) return false;
            for (var i = 0; i < n.names.Count; i++)
            {
                if (string.Equals(n.names[i], key, StringComparison.Ordinal))
                    return i >= n.reaches.Count
                        || string.Equals(n.reaches[i], "spec", StringComparison.Ordinal)
                        || (allowComp && string.Equals(n.reaches[i], "comp", StringComparison.Ordinal));
            }
            return false;
        }

        void OnRulesMutated(List<List<object>> add, List<List<object>> remove)
        {
            var nodes = foldState.Nodes;
            if (nodes != null && nodes.Count > 0)
            {
                if (remove != null)
                {
                    foreach (var r in remove)
                    {
                        if (r == null || r.Count < 4) continue;
                        if ((r[1] as string ?? "") != "" || (r[3] as string ?? "") != "") continue;
                        var key = r[0] as string;
                        var target = r[2] as string;
                        if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(target)) continue;

                        if (string.Equals(target, "none", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                            {
                                if (string.Equals(nodes[i].skip, key, StringComparison.Ordinal))
                                    nodes[i].skip = null;
                                if (nodes[i].pair != null && Workspace.Same(nodes[i].pair, r))
                                    nodes[i].pair = null;
                            }
                        }
                        else if (string.Equals(target, "pass", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                            {
                                if (string.Equals(nodes[i].pass, key, StringComparison.Ordinal))
                                    nodes[i].pass = null;
                                if (nodes[i].pair != null && Workspace.Same(nodes[i].pair, r))
                                    nodes[i].pair = null;
                            }
                        }
                        else if (!target.StartsWith("type:", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                            {
                                var n = nodes[i];
                                if (n.pair != null && Workspace.Same(n.pair, r))
                                {
                                    n.pair = null;
                                    n.unity = null;
                                    n.state = "unpaired";
                                    n.corrKind = "unpaired";
                                }
                            }
                        }
                    }
                }

                if (add != null)
                {
                    foreach (var r in add)
                    {
                        if (r == null || r.Count < 4) continue;
                        if ((r[1] as string ?? "") != "" || (r[3] as string ?? "") != "") continue;
                        var key = r[0] as string;
                        var target = r[2] as string;
                        if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(target)) continue;

                        if (string.Equals(target, "none", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                            {
                                var n = nodes[i];
                                if (!HasSpecKey(n, key)) continue;
                                var rootDepth = n.depth;
                                n.skip = key;
                                for (var j = i + 1; j < nodes.Count && nodes[j].depth > rootDepth; j++)
                                {
                                    if (string.IsNullOrEmpty(nodes[j].skip))
                                        nodes[j].skip = key;
                                }
                            }
                        }
                        else if (string.Equals(target, "pass", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                                if (HasSpecKey(nodes[i], key, allowComp: true))
                                    nodes[i].pass = key;
                        }
                    }
                }

                treePane?.RefreshAfterLocalMutation();
            }

            RuleMutatesNodeOrLineage(add, remove, foldState.SelectedNode, out var touchesFields, out var touchesPreview);
            revalidateAffectsSelectedFields |= touchesFields;
            revalidateAffectsSelectedPreview |= touchesPreview;
            RefreshTopBar();
            if (lastInspectedTarget != null) ApplyInspectorMarks(lastInspectedTarget);
            ScheduleBackgroundRevalidate();
        }

        void ScheduleBackgroundRevalidate()
        {
            revalidateDirty = true;
            if (revalidateRunning) state.reloadQ.Next();
            if (revalidateScheduled) return;
            revalidateScheduled = true;
            EditorApplication.delayCall += () =>
            {
                revalidateScheduled = false;
                if (!revalidateRunning && revalidateDirty)
                    _ = RunBackgroundRevalidateLoop();
            };
        }

        async Task RunBackgroundRevalidateLoop()
        {
            revalidateRunning = true;
            try
            {
                while (revalidateDirty && !string.IsNullOrEmpty(W.CurrentDoc))
                {
                    revalidateDirty = false;
                    var refreshSelFields = revalidateAffectsSelectedFields;
                    var refreshSelPreview = revalidateAffectsSelectedPreview;
                    revalidateAffectsSelectedFields = false;
                    revalidateAffectsSelectedPreview = false;
                    if (state.IsBusy(BusyDomain.Doc) || state.IsBusy(BusyDomain.Unity)) break;

                    var capturedVersion = W.WorkspaceVersion;
                    var ticket = state.reloadQ.Next();
                    var treeAns = await Kernel.Run("tree", Req(null), state.reloadQ, ticket);
                    if (!state.reloadQ.Current(ticket) || W.WorkspaceVersion != capturedVersion || revalidateDirty)
                    {
                        revalidateAffectsSelectedFields |= refreshSelFields;
                        revalidateAffectsSelectedPreview |= refreshSelPreview;
                        continue;
                    }

                    if (!treeAns.At("ok").Flag())
                    {
                        if (!treeAns.At("superseded").Flag())
                            Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? "Failed to load tree"));
                        break;
                    }

                    popovers.PrefabConflicts = treeAns.At("conflicts").Arr();
                    var loadedNodes = TreeNode.ReadAll(treeAns, foldState.ActiveDoc);
                    NativeUi.WarmTargetLabels(loadedNodes.Select(x => x.unity).Where(u => !string.IsNullOrEmpty(u)));
                    Dispatch(EditorCmd.LoadTree(loadedNodes));

                    treePane.SetNodeFaults(lastKeyFaultDetails, refresh: false);
                    treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
                    targetPane.SetPairingIndex(foldState.ByUnity, foldState.ActiveComponentTypeAddrs);
                    RefreshTopBar();

                    var restoreId = !string.IsNullOrEmpty(W.selectedNode) ? W.selectedNode : foldState.SelectedNodeId;
                    var sel = foldState.FindNode(restoreId);
                    if (sel != null && (refreshSelFields || refreshSelPreview))
                        _ = HandleNodePicked(sel, jumpRight: false, showBusy: false, refreshPreview: refreshSelPreview, refreshSketch: false);
                }
            }
            finally
            {
                revalidateRunning = false;
                if (revalidateDirty && !revalidateScheduled) ScheduleBackgroundRevalidate();
            }
        }

        void OnBusyChanged(BusyDomain _, bool __) => UpdateBusyUi();
        void OnBusyLabelChanged() => UpdateBusyUi();

        void UpdateBusyUi()
        {
            treeBusy?.SetBusy(state.IsBusy(BusyDomain.Doc) || state.IsBusy(BusyDomain.Tree));
            propsBusy?.SetBusy(state.IsBusy(BusyDomain.Doc) || state.IsBusy(BusyDomain.Fields));
            inspectorBusy?.SetBusy(state.IsBusy(BusyDomain.Unity));
            targetBusy?.SetBusy(state.IsBusy(BusyDomain.Unity));
            previewBusy?.SetBusy(state.IsBusy(BusyDomain.Preview));
            RefreshTopBar();
            Repaint();
        }

        string ResolveExportPrefabPath()
        {
            if (!string.IsNullOrEmpty(targetPane?.HostAssetPath)
                && targetPane.HostAssetPath.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)
                && File.Exists(targetPane.HostAssetPath))
                return targetPane.HostAssetPath;

            var n = treePane?.FocusedNode;
            while (n != null)
            {
                if (!string.IsNullOrEmpty(n.unity))
                {
                    var obj = Apply.Resolve(n.unity);
                    var path = obj != null ? AssetDatabase.GetAssetPath(obj) : null;
                    if (!string.IsNullOrEmpty(path) && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                        return path;
                }
                n = string.IsNullOrEmpty(n.parent) ? null : foldState.FindNode(n.parent);
            }
            return null;
        }

        string ResolvePairedUnityGidForExport()
        {
            var n = treePane?.FocusedNode;
            while (n != null)
            {
                if (!string.IsNullOrEmpty(n.unity))
                {
                    var obj = Apply.Resolve(n.unity);
                    var path = obj != null ? AssetDatabase.GetAssetPath(obj) : null;
                    if (!string.IsNullOrEmpty(path) && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                        return n.unity;
                }
                n = string.IsNullOrEmpty(n.parent) ? null : foldState.FindNode(n.parent);
            }
            return null;
        }

        void OnDirectionChanged(bool reverse)
        {
            reverseStatus = null;
            topBar.ClearResult();
            if (reverse)
            {
                if (!rightPaneVisible) SetRightPaneVisible(true);
                var pairedGid = ResolvePairedUnityGidForExport();
                if (!string.IsNullOrEmpty(pairedGid))
                    JumpToUnityTarget(pairedGid, null, null, focusProperty: false);
                else
                    targetPane?.SetMode(TargetPaneMode.Hierarchy);
                var prefab = ResolveExportPrefabPath();
                if (!string.IsNullOrEmpty(prefab))
                    _ = UpdateReverseStatusAsync(prefab);
            }
            RefreshTopBar();
        }

        async Task UpdateReverseStatusAsync(string prefab)
        {
            var seq = ++reversePlanSeq;
            reverseStatus = $"Checking {Path.GetFileNameWithoutExtension(prefab)}…";
            RefreshTopBar();
            try
            {
                var summary = await PlanExportSummary(prefab, ToolbarPopovers.SuggestedParentSize(prefab), false, false, false, false);
                if (this == null || seq != reversePlanSeq || topBar == null || !topBar.IsReverseMode) return;
                reverseStatus = $"{summary.Split('\n')[0]}";
                RefreshTopBar();
            }
            catch (Exception ex)
            {
                if (this == null || seq != reversePlanSeq || topBar == null || !topBar.IsReverseMode) return;
                reverseStatus = $"{Path.GetFileNameWithoutExtension(prefab)} blocked: {ex.Message}";
                RefreshTopBar();
            }
        }

        void OpenExportPopover(Vector2 anchor)
        {
            if (state.BlockingBusy) return;
            var prefab = ResolveExportPrefabPath();
            if (string.IsNullOrEmpty(prefab)) return;
            popovers.ShowExport(anchor, prefab, (output, viewport, resize, wrap, reportUnused, bundle) =>
            {
                if (state.BlockingBusy) return;
                _ = ExportDesign(prefab, output, viewport, resize, wrap, reportUnused, bundle);
            }, (viewport, resize, wrap, reportUnused, bundle) =>
                PlanExportSummary(prefab, viewport, resize, wrap, reportUnused, bundle));
        }

        Dictionary<string, object> BuildExportPayload(string prefab, Vector2 viewport, bool resize, bool wrap, bool reportUnused, bool bundle, string designFile)
        {
            var dependencies = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            var sprites = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            foreach (var asset in AssetDatabase.GetDependencies(prefab, true))
            {
                if (bundle && RestoreBundleFiles.TrySprite(asset, out var guid, out var id, out var ext))
                    sprites[guid] = new Dictionary<string, object> { ["fileID"] = id, ["extension"] = ext };
                if (asset == prefab || !asset.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)) continue;
                dependencies[AssetDatabase.AssetPathToGUID(asset)] = File.ReadAllText(asset);
            }
            var config = new Dictionary<string, object>
            {
                ["viewport"] = new Dictionary<string, object> { ["x"] = (double)viewport.x, ["y"] = (double)viewport.y },
                ["figma"] = new Dictionary<string, object>
                {
                    ["smallSize"] = resize ? "minimum" : "reject",
                    ["textChildren"] = wrap ? "wrap" : "reject",
                },
            };
            return new Dictionary<string, object>
            {
                ["assetName"] = Path.GetFileNameWithoutExtension(prefab),
                ["guid"] = AssetDatabase.AssetPathToGUID(prefab),
                ["source"] = File.ReadAllText(prefab),
                ["dependencies"] = dependencies,
                ["sprites"] = sprites,
                ["config"] = config,
                ["reportUnused"] = reportUnused,
                ["bundle"] = bundle,
                ["designFile"] = designFile,
            };
        }

        async Task<string> PlanExportSummary(string prefab, Vector2 viewport, bool resize, bool wrap, bool reportUnused, bool bundle)
        {
            var payload = BuildExportPayload(prefab, viewport, resize, wrap, reportUnused, bundle, Path.GetFileNameWithoutExtension(prefab) + ".design.json");
            var answer = await Kernel.Run("plan-export", payload);
            if (!answer.At("ok").Flag())
                throw new InvalidDataException(answer.At("error").Str() ?? "Export plan failed.");
            var report = answer.At("report");
            var nodes = report.At("nodes").Int();
            var omitted = report.At("omitted").Arr().Select(x => x.Str()).Where(x => !string.IsNullOrEmpty(x)).ToList();
            var adj = report.At("adjustments").Arr().Count;
            var unused = report.At("unusedOverrides").Arr().Count;
            var headline = $"{nodes} layers";
            if (bundle) headline += $", {report.At("images").Obj()?.Count ?? 0} standalone sprites";
            if (adj > 0) headline += $"\nAdjustments: {adj}";
            if (unused > 0) headline += $"\nUnused overrides: {unused}";
            return omitted.Count > 0 ? headline + "\nExport limitations: " + string.Join(", ", omitted) : headline;
        }

        void RefreshTopBar()
        {
            var paths = EditorState.PendingRulePaths();
            hasUnsavedChanges = paths.Count > 0;
            saveChangesMessage = "Save changes to these rule tables?\n" + string.Join("\n", paths);
            var canExport = !string.IsNullOrEmpty(ResolveExportPrefabPath());
            topBar?.Refresh(W, foldState.ActiveDoc, treePane, paths, state.BlockingBusy, state.BusyLabel, canExport, reverseStatus);
        }

        public override void SaveChanges()
        {
            if (EditorState.HasRulePending() && actions?.SaveRules() != true) return;
            base.SaveChanges();
        }

        public override void DiscardChanges()
        {
            if (EditorState.HasRulePending()) actions?.DiscardPending();
            base.DiscardChanges();
        }

        void PruneMissingRecentDocs()
        {
            if (W.recentDocs == null || W.recentDocs.Count == 0) return;
            var removed = W.recentDocs.RemoveAll(rp =>
            {
                if (string.IsNullOrEmpty(rp)) return true;
                var abs = Path.IsPathRooted(rp) ? rp : Path.GetFullPath(rp);
                return !File.Exists(abs);
            });
            if (removed > 0) W.Commit();
        }

        internal async Task Reload(bool fresh = false)
        {
            PruneMissingRecentDocs();
            revalidateDirty = false;
            reloadFresh |= fresh;
            Dispatch(EditorCmd.ClearError());

            if (string.IsNullOrEmpty(W.CurrentDoc))
            {
                if (foldState.CurrentDoc != null || foldState.Nodes.Count > 0)
                    Dispatch(EditorCmd.CloseDoc());
                treePane?.SetPages(null);
                treePane?.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
                treePane?.Sketch.Show(null, new List<TreeNode>(), null);
                propsPane?.Clear();
                targetPane?.UnloadRoot();
                lastInspectedTarget = null;
                inspectorPane?.Clear();
                previewPane?.ClearPreview();
                return;
            }

            if (foldState.CurrentDoc != W.CurrentDoc)
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));

            var ticket = state.reloadQ.Next();
            Func<bool> wanted = () => state.reloadQ.Current(ticket);
            RoundtripSettings.MigrateLegacyDocFilesIfNeeded(W.CurrentDoc);

            using var busy = state.EnterBusy("Loading", BusyDomain.Rule, BusyDomain.Doc, BusyDomain.Tree);
            fresh = reloadFresh;
            if (fresh) NativeUi.ClearTargetLabelCache();
            var needStatus = fresh
                || foldState.ActiveDoc == null
                || !string.Equals(foldState.CurrentDoc, W.CurrentDoc, StringComparison.Ordinal)
                || foldState.FigmaKinds.Count == 0;
            if (needStatus)
            {
                var status = await Kernel.Run("status", Req(fresh ? new Dictionary<string, object> { ["refresh"] = true } : null), state.reloadQ, ticket);
                if (!wanted()) return;
                if (!status.At("ok").Flag())
                {
                    if (!status.At("superseded").Flag())
                        Dispatch(EditorCmd.ReportError(status.At("error").Str() ?? "Failed to load status"));
                    return;
                }
                if (fresh) reloadFresh = false;
                var rawDocs = status.At("docs").Arr();
                var docList = rawDocs.ConvertAll(Doc.Read);
                var doc = docList.Count > 0 ? docList[0] : null;
                var statusFileKey = rawDocs.Count > 0 ? rawDocs[0].At("fileKey").Str() : null;
                if (!string.IsNullOrEmpty(statusFileKey))
                {
                    var prevWrite = RoundtripSettings.WriteTargetOf(W.CurrentDoc);
                    var prevRecords = RoundtripSettings.RecordsFile(W.CurrentDoc);
                    RoundtripSettings.RegisterDocFileKey(W.CurrentDoc, statusFileKey);
                    RoundtripSettings.MigrateLegacyDocFilesIfNeeded(W.CurrentDoc);
                    if (!RoundtripSettings.SamePath(prevWrite, RoundtripSettings.WriteTargetOf(W.CurrentDoc))
                        || !RoundtripSettings.SamePath(prevRecords, RoundtripSettings.RecordsFile(W.CurrentDoc)))
                    {
                        W.InvalidateCache();
                        RefreshTopBar();
                    }
                }
                var kinds = status.At("kinds").At("figma") as Dictionary<string, object> ?? new Dictionary<string, object>();
                Dispatch(EditorCmd.LoadStatus(doc, kinds));
                treePane.SetPages(doc);
            }

            var treeAns = await Kernel.Run("tree", Req(null), state.reloadQ, ticket);
            if (!wanted()) return;
            if (!treeAns.At("ok").Flag())
            {
                if (!treeAns.At("superseded").Flag())
                    Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? "Failed to load tree"));
                return;
            }

            popovers.PrefabConflicts = treeAns.At("conflicts").Arr();
            var loadedNodes = TreeNode.ReadAll(treeAns, foldState.ActiveDoc);
            NativeUi.WarmTargetLabels(loadedNodes.Select(x => x.unity).Where(u => !string.IsNullOrEmpty(u)));
            Dispatch(EditorCmd.LoadTree(loadedNodes));

            treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
            treePane.SetNodeFaults(lastKeyFaultDetails);
            targetPane.SetPairingIndex(foldState.ByUnity, foldState.ActiveComponentTypeAddrs);

            var restoreId = !string.IsNullOrEmpty(W.selectedNode) ? W.selectedNode : foldState.SelectedNodeId;
            var sel = foldState.FindNode(restoreId);
            if (sel != null)
            {
                treePane.SelectNode(sel.id, false);
                await HandleNodePicked(sel, jumpRight: !foldState.UserBrowsingTarget);
            }
            else
            {
                propsPane.Clear();
                previewPane.ClearPreview();
            }
        }

        void OnNodeSelected(TreeNode n) => _ = HandleNodePicked(n, jumpRight: true);

        async Task HandleNodePicked(TreeNode n, bool jumpRight, bool showBusy = true, bool refreshPreview = true, bool refreshSketch = true)
        {
            var changed = n?.id != foldState.SelectedNodeId;
            var keepTarget = n == null && foldState.UserBrowsingTarget;
            var ticket = state.fieldsQ.Next();
            Dispatch(EditorCmd.SelectNode(n?.id, jumpRight && !keepTarget));
            if (changed)
            {
                inspectorPane.ClearPager();
                previewPane.ClearPreview();
                if (jumpRight && !keepTarget)
                {
                    lastInspectedTarget = null;
                    inspectorPane.Clear();
                    targetPane.ClearTarget();
                }
            }
            if (n == null)
            {
                propsPane.Clear();
                treePane.Sketch.Show(null, new List<TreeNode>(), null);
                if (keepTarget && targetPane.SelectedGameObject != null)
                    RenderPreviewAsync(null, targetPane.SelectedGameObject);
                RefreshTopBar();
                return;
            }

            propsPane.BeginLoading(n);
            if (refreshSketch)
            {
                var frame = foldState.ActiveDoc?.frames.Find(f => f.id == n.frame);
                var sketch = frame?.sketch ?? treePane.FindNode(n.frame)?.localSketch;
                treePane.Sketch.Show(sketch, foldState.Nodes.Where(x => x.frame == n.frame).ToList(), n.id,
                    W.CurrentDoc, n.frame, foldState.ActiveDoc?.assetDir);
            }

            Func<bool> wanted = () => state.fieldsQ.Current(ticket);
            Dictionary<string, object> fieldsAns;
            if (showBusy)
            {
                if (changed && foldState.Nodes.Count > 1000)
                {
                    var source = await Kernel.Run("fields", Req(new Dictionary<string, object> {
                        ["node"] = n.id, ["projection"] = "source"
                    }), state.fieldsQ, ticket);
                    if (!wanted() || foldState.SelectedNodeId != n.id) return;
                    if (source.At("ok").Flag())
                    {
                        propsPane.ShowFields(n, Field.ReadAll(source), source.At("components"), IsOwnRule, IsWritableRow);
                        // Source properties are readable while Unity binding marks load.
                        // Only the resolved reply below can enable edits for this layer.
                        propsPane.BeginLoading(n);
                    }
                }
                using (state.EnterBusy("Loading", BusyDomain.Fields))
                    fieldsAns = await Kernel.Run("fields", Req(new Dictionary<string, object> { ["node"] = n.id }), state.fieldsQ, ticket);
            }
            else
            {
                fieldsAns = await Kernel.Run("fields", Req(new Dictionary<string, object> { ["node"] = n.id }), state.fieldsQ, ticket);
            }
            if (!wanted() || foldState.SelectedNodeId != n.id) return;
            if (!fieldsAns.At("ok").Flag())
            {
                if (!fieldsAns.At("superseded").Flag())
                {
                    var problem = fieldsAns.At("error").Str() ?? "Unable to read this layer";
                    propsPane.ShowError(n, problem);
                    previewPane.ClearPreview();
                    inspectorPane.ClearPager();
                    Dispatch(EditorCmd.ReportError(problem));
                }
                return;
            }

            var fields = Field.ReadAll(fieldsAns);
            var compsInfo = fieldsAns.At("components");
            var compUnity = compsInfo?.At("unity").Str();
            NativeUi.WarmTargetLabels(fields.SelectMany(f => f.pairs).Select(p => p.Unity)
                .Concat(fields.SelectMany(f => f.refs).SelectMany(r => r.rows).Select(rr => rr.Count >= 3 ? rr[2] as string : null))
                .Concat(string.IsNullOrEmpty(compUnity) ? Array.Empty<string>() : new[] { compUnity }));
            MaterializeFieldLeaves(fields);
            var compTypes = ExtractComponentTypeAddrs(compsInfo);
            var nodeSuppressed = fieldsAns.At("suppressed").Arr().Select(SuppressedEntry.Read).Where(x => x != null).ToList();
            var swapInfo = SwapInfo.Read(fieldsAns.At("swap")) ?? n.swap;
            var componentProps = fieldsAns.At("componentProps");

            Dispatch(EditorCmd.LoadFields(n.id, fields, compsInfo, compTypes));

            targetPane.SetPairingIndex(foldState.ByUnity, foldState.ActiveComponentTypeAddrs);
            propsPane.ShowFields(
                n,
                foldState.ActiveFields,
                foldState.ActiveComponentsInfo,
                IsOwnRule,
                IsWritableRow,
                nodeSuppressed,
                swapInfo,
                componentProps);

            if (jumpRight)
            {
                inspectorPane.ClearPager();
                ProjectRightTarget(focusProperty: false);
            }
            else if (lastInspectedTarget != null) ApplyInspectorMarks(lastInspectedTarget);

            if (refreshPreview)
                RenderPreviewAsync(n, n.unity != null ? null : targetPane.SelectedGameObject);
        }

        void OnFieldSelected(TreeNode n, Field f, int initialIndex = 0)
        {
            if (n == null || f == null || n.id != foldState.SelectedNodeId) return;
            var pairs = propsPane.VisiblePairs(f);
            if (pairs.Count == 0)
            {
                Dispatch(EditorCmd.SelectField(n.id, f.path, Array.Empty<PagerEntry>()));
                inspectorPane.ClearPager();
                return;
            }

            var tables = W.Tables();
            var entries = pairs.Select(l =>
            {
                var declared = l.declared ?? l.pair;
                var target = l.Unity;
                var targetName = target != null && target.StartsWith("type:", StringComparison.Ordinal)
                    ? Apply.TypeName(target)
                    : Apply.Resolve(target)?.name ?? "?";
                var property = string.Join(".", (l.Property ?? "").Split('.').Select(ObjectNames.NicifyVariableName));
                return new PagerEntry(l, target, l.Property, $"{f.label} → {property} ({targetName})", IsWritableRow(declared));
            }).ToList();

            var clampedIndex = entries.Count > 0 ? Mathf.Clamp(initialIndex, 0, entries.Count - 1) : 0;
            Dispatch(EditorCmd.SelectField(n.id, f.path, entries));
            if (clampedIndex > 0)
                Dispatch(EditorCmd.MovePager(clampedIndex));

            var bindings = entries.Select(e =>
            {
                var table = tables.FirstOrDefault(t => W.HasRow(t, e.Leaf.declared ?? e.Leaf.pair));
                return new PagerBinding
                {
                    leaf = e.Leaf,
                    targetKey = e.TargetKey,
                    propertyPath = e.PropertyPath,
                    displayTitle = e.DisplayTitle,
                    ruleTable = table,
                    ruleTitle = RoundtripSettings.IsBuiltinDefault(table) ? "Built-in"
                        : RoundtripSettings.SamePath(table, RoundtripSettings.DocumentRule(W.CurrentDoc)) ? "Document"
                        : Path.GetFileNameWithoutExtension(table),
                    writable = e.Writable,
                };
            }).ToList();

            inspectorPane.SetPager(bindings, clampedIndex);
            ProjectRightTarget(focusProperty: true);
        }

        void OnPagerMoved(PagerBinding item)
        {
            if (item == null || item.leaf == null) return;
            var entries = foldState.PagerItems;
            var idx = -1;
            for (var i = 0; i < entries.Count; i++)
            {
                if (ReferenceEquals(entries[i].Leaf, item.leaf)) { idx = i; break; }
            }
            if (idx < 0) return;
            Dispatch(EditorCmd.MovePager(idx));
            ProjectRightTarget(focusProperty: true);
        }

        void ProjectRightTarget(bool focusProperty) =>
            JumpToUnityTarget(foldState.ActiveTargetKey, foldState.FocusTargetId, foldState.FocusPropertyPath, focusProperty);

        void JumpToUnityTarget(string target, string focusTargetId, string focusPropPath, bool focusProperty)
        {
            if (string.IsNullOrEmpty(target))
            {
                targetPane.ClearTarget();
                lastInspectedTarget = null;
                inspectorPane.Clear();
                return;
            }

            if (target.StartsWith("type:", StringComparison.Ordinal))
            {
                var obj = targetPane.JumpToType(target);
                if (obj != null)
                {
                    lastInspectedTarget = obj;
                    inspectorPane.ShowTarget(obj, null);
                    ApplyInspectorMarks(obj);
                    if (focusProperty && !string.IsNullOrEmpty(focusPropPath))
                        inspectorPane.FocusProperty(focusTargetId ?? target, focusPropPath);
                }
                else
                {
                    targetPane.ClearTarget();
                    lastInspectedTarget = null;
                    inspectorPane.Clear();
                }
                return;
            }

            var jumped = targetPane.JumpToObject(target);
            if (jumped != null)
            {
                var go = jumped as GameObject ?? (jumped as Component)?.gameObject;
                var shown = go ?? jumped;
                lastInspectedTarget = shown;
                inspectorPane.ShowTarget(shown, targetPane.HostAssetPath, targetPane.CachedGidOf);
                ApplyInspectorMarks(shown);
                if (focusProperty && !string.IsNullOrEmpty(focusPropPath))
                {
                    var identity = !string.IsNullOrEmpty(targetPane.HostAssetPath)
                        ? targetPane.CachedGidOf(jumped) ?? focusTargetId ?? target
                        : focusTargetId ?? target;
                    inspectorPane.FocusProperty(identity, focusPropPath);
                }
            }
            else
            {
                targetPane.ClearTarget();
                lastInspectedTarget = null;
                inspectorPane.Clear();
            }
        }

        void OnTargetSelected(Object targetObj, string hostAssetPath)
        {
            var key = targetObj != null ? (targetPane.CachedGidOf(targetObj) ?? Apply.Gid(targetObj)) : null;
            Dispatch(EditorCmd.BrowseTarget(key, hostAssetPath));
            inspectorPane.ClearPager();
            lastInspectedTarget = targetObj;
            inspectorPane.ShowTarget(targetObj, hostAssetPath, targetPane.CachedGidOf);
            ApplyInspectorMarks(targetObj);
            if (targetObj is GameObject go && SelectedNode() == null)
                RenderPreviewAsync(null, go);
        }

        void RenderPreviewAsync(TreeNode n, GameObject go)
        {
            if (!rightPaneVisible) return;
            IDisposable previewScope = null;
            _ = previewPane.RenderAsync(n, go, Req, FigmaKind, isBusy =>
            {
                if (isBusy) previewScope ??= state.EnterBusy(BusyDomain.Preview);
                else { previewScope?.Dispose(); previewScope = null; }
            });
        }

        void ApplyInspectorMarks(Object targetObj)
        {
            var go = targetObj as GameObject ?? (targetObj as Component)?.gameObject;
            if (go == null) return;

            var objs = targetObj is GameObject
                ? new List<Object> { go }.Concat(go.GetComponents<Component>().Where(c => c != null)).ToList()
                : new List<Object> { targetObj };

            var idMap = new Dictionary<string, string>();
            foreach (var o in objs)
            {
                string id;
                if (targetPane.Mode == TargetPaneMode.TypePicker && string.IsNullOrEmpty(targetPane.HostAssetPath))
                    id = Apply.TypeAddr(o);
                else
                    id = !string.IsNullOrEmpty(targetPane.HostAssetPath) ? (targetPane.CachedGidOf(o) ?? Apply.Gid(o)) : Apply.Gid(o);
                if (!string.IsNullOrEmpty(id)) idMap[id] = id;
            }

            var marks = new List<InspectorMark>();
            // A type rule can land on a concrete component. Use the same resolved
            // fields as the source pane, keeping the declaration for unbinding.
            foreach (var field in foldState.ActiveFields)
            foreach (var leaf in propsPane.VisiblePairs(field))
            {
                if (string.IsNullOrEmpty(leaf.Unity) || !idMap.ContainsKey(leaf.Unity)
                    || string.IsNullOrEmpty(leaf.Property)) continue;
                var declared = leaf.declared ?? leaf.pair;
                var shared = string.IsNullOrEmpty(leaf.contributors) ? "" : "\nShared: " + leaf.contributors;
                marks.Add(new InspectorMark
                {
                    targetId = leaf.Unity, propPath = leaf.Property,
                    nodeId = foldState.SelectedNodeId, fieldPath = field.path,
                    ruleKey = declared[0] as string, declared = declared,
                    tooltip = $"{field.label} → {leaf.Property} ({foldState.SelectedNode?.name})" + shared,
                });
            }
            // Keep direct links from other layers and declarations in the type browser.
            var effectiveCount = marks.Count;
            foreach (var table in W.Tables())
            {
                if (RoundtripSettings.IsRecords(table)) continue;
                foreach (var r in W.RowsReadOnlyAt(table))
                {
                    if (r.Count < 4) continue;
                    var rKey = r[0] as string;
                    var rField = r[1] as string;
                    var rUnity = r[2] as string;
                    var rProp = r[3] as string;
                    if (string.IsNullOrEmpty(rProp) || string.IsNullOrEmpty(rUnity) || !idMap.ContainsKey(rUnity)) continue;
                    if (marks.FindIndex(0, effectiveCount, m => Workspace.Same(m.declared, r)) >= 0) continue;
                    marks.Add(new InspectorMark
                    {
                        targetId = rUnity,
                        propPath = rProp,
                        ruleKey = rKey,
                        tooltip = $"{rField} ← {rKey}",
                        declared = r,
                    });
                }
            }
            inspectorPane.ApplyMarks(marks, IsWritableRow);
        }

        void MaterializeFieldLeaves(List<Field> fields)
        {
            var targets = fields.SelectMany(f => f.pairs).ToList();
            if (targets.Count == 0) return;
            var resolved = Apply.ResolveAll(targets.Select(l => l.Unity));
            using var scratch = new Land.Scratch();
            Land.Materialize(targets, FigmaKind, resolved, scratch);
            // Downstream filter owns visibility of template-domain faults (no silent RemoveAll!)
        }

        void OpenAddComponentPicker(TreeNode n, string unusedKey, Vector2 anchor)
        {
            var entries = new List<NativePickerPopup.Entry>();
            foreach (var te in UnityTypeCatalog.GetComponentTypes())
                entries.Add(new NativePickerPopup.Entry(te.shortName, te.groupName, te.icon, te));

            pickerPopup.Show(anchor, entries, picked =>
            {
                string addr = null;
                if (picked.value is TypeEntry te) addr = UnityTypeCatalog.ResolveAddr(te);
                else if (picked.value is string s) addr = s;
                if (string.IsNullOrEmpty(addr)) return;
                var selected = treePane.GetSelectedNodes();
                var multi = selected.Count > 1 && selected.Any(s => s.id == n.id)
                    && selected.All(s => s.type != "SYMBOL" && s.type != "COMPONENT" && !string.IsNullOrEmpty(s.key));
                dragController.ChooseScope(n, anchor, k => _ = actions.AddComponentType(n, k, addr),
                    selectedCount: multi ? selected.Count : 0,
                    applySelected: () => _ = actions.AddComponentTypes(selected.Select(s => (s, s.key)), addr));
            });
        }

        void OpenRefAssetPicker(TreeNode n, string fieldPath, string refKey, VisualElement anchorEl)
        {
            var isFont = fieldPath == "fontName";
            var field = foldState.ActiveFields.FirstOrDefault(f => f.path == fieldPath);
            var tmp = isFont && field?.pairs.Any(l => l.Property == "m_fontAsset") == true;
            var legacy = isFont && field?.pairs.Any(l => l.Property == "m_Font") == true;
            var filter = !isFont ? "t:Sprite" : tmp && !legacy ? "t:TMP_FontAsset" : legacy && !tmp ? "t:Font" : "t:TMP_FontAsset t:Font";
            var doc = W.CurrentDoc;
            var write = RoundtripSettings.WriteTargetOf(doc);
            var family = field?.value.At("family").Str();
            var style = field?.value.At("style").Str();
            var title = !isFont ? "Choose Sprite" : $"Choose font for {family} {style}";
            var selection = treePane.GetSelectedNodes()
                .Where(layer => layer.id == n.id || layer.assetKeys.Contains(refKey)).ToList();
            if (selection.Count == 0) selection.Add(n);
            var selectedKeys = new HashSet<string>(selection.Select(layer => $"ref:{layer.key}/{refKey}"));
            var current = field?.refs.Where(x => x.key == refKey).SelectMany(x => x.rows).ToList();
            var shared = !RoundtripSettings.SamePath(write, RoundtripSettings.DocumentRule(doc));
            var local = selection.Count > 1 || current?.Count > 0;
            var options = new VisualElement();
            options.style.flexDirection = FlexDirection.Row;
            options.style.flexShrink = 0;
            var here = new UnityEditor.UIElements.ToolbarToggle {
                text = selection.Count > 1 ? $"Selected layers ({selection.Count})" : "This layer",
                tooltip = "Change only the selected layers that use this asset."
            };
            var everywhere = new UnityEditor.UIElements.ToolbarToggle {
                text = shared ? "Shared default" : "Document default",
                tooltip = "Change the default for this asset. Layer overrides take priority."
            };
            void Scope(bool single)
            {
                local = single;
                here.SetValueWithoutNotify(local);
                everywhere.SetValueWithoutNotify(!local);
            }
            here.RegisterValueChangedCallback(_ => Scope(true));
            everywhere.RegisterValueChangedCallback(_ => Scope(false));
            options.Add(here);
            options.Add(everywhere);
            Scope(local);
            var entries = new List<NativePickerPopup.Entry>();
            // Metadata-only enumeration: do NOT LoadAllAssetsAtPath synchronously for every asset in Assets/
            foreach (var guid in AssetDatabase.FindAssets(filter, new[] { "Assets" }))
            {
                var p = AssetDatabase.GUIDToAssetPath(guid);
                if (string.IsNullOrEmpty(p)) continue;
                var name = Path.GetFileNameWithoutExtension(p);
                var icon = AssetDatabase.GetCachedIcon(p);
                entries.Add(new NativePickerPopup.Entry(name, p, icon, p));
            }
            // Rank exact family/style matches first, keeping every compatible
            // option available. Never bind a guessed font automatically.
            string Words(string text) => new string((text ?? "").Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
            var key = Words(family);
            var fullKey = key + Words(style);
            int Rank(string name)
            {
                if (key.Length == 0) return 0;
                var token = Words(name);
                if (token == fullKey || token == fullKey + "sdf") return 0;
                if (token.StartsWith(fullKey, StringComparison.Ordinal)) return 1;
                if (token == key || token == key + "sdf") return 2;
                return token.StartsWith(key, StringComparison.Ordinal) ? 3 : 4;
            }
            entries = entries.OrderBy(e => Rank(e.label)).ThenBy(e => e.label, StringComparer.OrdinalIgnoreCase)
                .ThenBy(e => e.detail, StringComparer.Ordinal).ToList();

            var rect = anchorEl.worldBound;
            pickerPopup.Show(new Vector2(rect.xMin, rect.yMax), entries, picked =>
            {
                if (!(picked.value is string assetPath) || string.IsNullOrEmpty(assetPath)) return;
                if (!CanEditRules || foldState.SelectedNodeId != n.id || doc != W.CurrentDoc
                    || !RoundtripSettings.SamePath(write, RoundtripSettings.WriteTargetOf(doc))) return;
                // Load ONLY the single chosen asset lazily
                var assets = AssetDatabase.LoadAllAssetsAtPath(assetPath);
                var chosen = isFont
                    ? assets.FirstOrDefault(a => a != null && ((a is Font && (!tmp || legacy))
                        || (a.GetType().Name == "TMP_FontAsset" && (!legacy || tmp))))
                    : assets.OfType<Sprite>().FirstOrDefault();
                if (chosen == null)
                {
                    Dispatch(EditorCmd.ReportError("No compatible asset found in " + assetPath));
                    return;
                }
                var keys = local ? selectedKeys : new HashSet<string> { refKey };
                var replace = W.RowsAt(write).Where(row => row.Count == 4 && keys.Contains(row[0] as string)
                    && string.IsNullOrEmpty(row[1] as string) && string.IsNullOrEmpty(row[3] as string)).ToList();
                var asset = Apply.Gid(chosen);
                var add = keys.OrderBy(k => k, StringComparer.Ordinal)
                    .Select(k => new List<object> { k, "", asset, "" }).ToList();
                _ = actions.SetRows("Pair Asset", add, replace);
            }, caption: title, options: options);
        }

        void ImportDoc()
        {
            var picked = EditorUtility.OpenFilePanel("Open Figma Document", "", "zip,json");
            if (string.IsNullOrEmpty(picked) || !Workspace.IsDoc(picked)) return;
            OpenDocFromOp(picked);
        }

        void CloseDoc()
        {
            W.CloseDoc();
            Dispatch(EditorCmd.CloseDoc());
            _ = Reload();
        }

        void OpenRecentDoc(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return;
            var abs = Path.IsPathRooted(docPath) ? docPath : Path.GetFullPath(docPath);
            if (!File.Exists(abs))
            {
                PruneMissingRecentDocs();
                RefreshTopBar();
                Dispatch(EditorCmd.ReportError("Missing document: " + docPath));
                return;
            }
            OpenDocFromOp(abs);
        }

        void SetNodeSentinel(TreeNode n, string sentinel, bool on, string resolvedOffKey, string label)
        {
            var key = on ? (n?.names != null && n.names.Count > 0 ? n.names[0] : null) : resolvedOffKey;
            if (string.IsNullOrEmpty(key)) return;
            _ = actions.SetPair(new List<object> { key, "", sentinel, "" }, on, label);
        }

        void ApplyNodeScopeWithChoice(TreeNode n, string targetScope)
        {
            if (!CanEditRules || n == null || n.names == null || n.names.Count == 0) return;
            var isContainer = n.children != null && n.children.Count > 0;
            var effectiveScope = string.Equals(targetScope, "pass", StringComparison.Ordinal) && !isContainer && n.type != "FRAME"
                ? "none"
                : targetScope;
            if (effectiveScope != "pass" && effectiveScope != "none")
            {
                _ = actions.SetNodeScope(n, effectiveScope);
                return;
            }
            var label = effectiveScope == "pass" ? "Pass-through" : "Exclude";
            Func<int, bool> legal = i => i >= n.scopes.Count || !string.Equals(n.scopes[i], "type", StringComparison.Ordinal);
            ChooseScopeOrDirect(n, QuickAnchor(treePane.Root), key =>
            {
                var add = new List<List<object>> { new List<object> { key, "", effectiveScope, "" } };
                var remove = new List<List<object>>();
                if (effectiveScope == "pass" && FigmaTreePane.IsExcluded(n))
                {
                    var prevKey = FigmaTreePane.ResolveExcludeKey(n);
                    var prevRow = !string.IsNullOrEmpty(prevKey) ? new List<object> { prevKey, "", "none", "" } : null;
                    if (prevRow != null && IsWritableRow(prevRow)) remove.Add(prevRow);
                }
                else if (effectiveScope == "none" && FigmaTreePane.IsPassThrough(n))
                {
                    var prevKey = FigmaTreePane.ResolvePassKey(n);
                    var prevRow = !string.IsNullOrEmpty(prevKey) ? new List<object> { prevKey, "", "pass", "" } : null;
                    if (prevRow != null && IsWritableRow(prevRow)) remove.Add(prevRow);
                }
                LogGesture("scope-" + effectiveScope, key);
                _ = actions.SetRows(label, add, remove);
            }, legal);
        }

        Vector2 QuickAnchor(VisualElement paneRoot) =>
            lastPointerPos != Vector2.zero
                ? lastPointerPos
                : (paneRoot != null ? paneRoot.worldBound.center : rootVisualElement.worldBound.center);

        void ChooseScopeOrDirect(TreeNode n, Vector2 at, Action<string> write, Func<int, bool> legal = null)
        {
            if (n == null || n.names == null || n.names.Count == 0 || write == null) return;
            var levels = Enumerable.Range(0, n.names.Count).Where(i => legal == null || legal(i)).ToList();
            if ((n.type == "SYMBOL" || n.type == "COMPONENT") && levels.Any(i => i < n.scopes.Count && n.scopes[i] == "component"))
                levels.RemoveAll(i => i >= n.scopes.Count || TreeScope.Own(n.scopes[i]));
            if (levels.Count == 0) return;
            if (levels.Count == 1)
            {
                write(n.names[levels[0]]);
                return;
            }
            dragController.ChooseScope(n, at, write, legal);
        }

        static string PrefabGuidOf(string gid)
        {
            if (gid == null || !gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal)) return null;
            var parts = gid.Split('-');
            if (parts.Length != 5) return null;
            var path = AssetDatabase.GUIDToAssetPath(parts[2]);
            return path != null && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) ? parts[2] : null;
        }

        static bool RestrictsOwnPrefabScope(TreeNode n, string gid)
        {
            var prefabGuid = PrefabGuidOf(gid);
            return prefabGuid != null
                && n != null
                && n.role != null
                && !(n.unity != null && n.unity.StartsWith("GlobalObjectId_V1-1-" + prefabGuid + "-", StringComparison.Ordinal));
        }

        void OnJumpToBindingRequested(string fieldPath, Leaf leaf)
        {
            var n = foldState.SelectedNode;
            if (n == null) return;
            var field = !string.IsNullOrEmpty(fieldPath)
                ? foldState.ActiveFields?.FirstOrDefault(x => string.Equals(x.path, fieldPath, StringComparison.Ordinal))
                : null;
            var visible = field == null ? null : propsPane.VisiblePairs(field);
            if (visible != null && visible.Count > 0)
            {
                var idx = leaf != null
                    ? visible.FindIndex(l => ReferenceEquals(l, leaf)
                        || (string.Equals(l.Unity, leaf.Unity, StringComparison.Ordinal)
                            && string.Equals(l.Property, leaf.Property, StringComparison.Ordinal)))
                    : 0;
                if (idx >= 0) OnFieldSelected(n, field, idx);
                return;
            }
            if (leaf != null && !string.IsNullOrEmpty(leaf.Unity))
            {
                inspectorPane.ClearPager();
                JumpToUnityTarget(leaf.Unity, leaf.Unity, leaf.Property, focusProperty: !string.IsNullOrEmpty(leaf.Property));
            }
        }

        void OnQuickPairRequested(string gid)
        {
            var n = foldState.SelectedNode;
            if (!CanEditRules || n == null || n.names == null || n.names.Count == 0 || string.IsNullOrEmpty(gid)) return;

            var isAssetGid = gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal);
            var obj = Apply.Resolve(gid);
            var t = obj != null
                ? DragAndScopeController.DropTarget.AtObject(obj, targetPane.HostAssetPath, targetPane)
                : new DragAndScopeController.DropTarget { gid = gid, assetGid = isAssetGid ? gid : null };
            if (string.IsNullOrEmpty(t.gid)) t.gid = gid;
            if (string.IsNullOrEmpty(t.assetGid) && isAssetGid) t.assetGid = gid;

            var restrict = RestrictsOwnPrefabScope(n, gid);
            Func<int, bool> legal = i =>
            {
                var own = i < n.scopes.Count && TreeScope.Own(n.scopes[i]);
                if (restrict && own) return false;
                if (!own && string.IsNullOrEmpty(t.assetGid)) return false;
                return true;
            };

            ChooseScopeOrDirect(n, QuickAnchor(targetPane.Root), key =>
            {
                var idx = n.names.IndexOf(key);
                var own = idx >= 0 && idx < n.scopes.Count && TreeScope.Own(n.scopes[idx]);
                var targetVal = own ? t.gid : t.assetGid;
                if (!string.IsNullOrEmpty(targetVal))
                    _ = actions.SetPair(new List<object> { key, "", targetVal, "" }, true, "Pair");
            }, legal);
        }

        void OnQuickAddComponentRequested(string typeAddr)
        {
            var n = foldState.SelectedNode;
            if (!CanEditRules || n == null || string.IsNullOrEmpty(typeAddr)) return;
            ChooseScopeOrDirect(n, QuickAnchor(targetPane.Root), k => _ = actions.AddComponentType(n, k, typeAddr));
        }

        void OnQuickRemoveComponentRequested(string typeAddr)
        {
            var n = foldState.SelectedNode;
            if (!CanEditRules || n == null || string.IsNullOrEmpty(typeAddr)) return;

            List<object> match = null;
            foreach (var r in foldState.ActiveComponentsInfo.At("rows").Arr())
            {
                var arr = r.Arr();
                if (arr.Count >= 4 && string.Equals(arr[2] as string, typeAddr, StringComparison.Ordinal) && IsWritableRow(arr))
                {
                    match = arr;
                    break;
                }
            }
            if (match == null && n.names != null)
            {
                for (var i = 0; i < n.names.Count; i++)
                {
                    var candidate = new List<object> { n.names[i], "", typeAddr, "" };
                    if (IsWritableRow(candidate))
                    {
                        match = candidate;
                        break;
                    }
                }
            }
            if (match != null)
                _ = actions.RemoveComponentType(match);
        }

        void OnJumpToFigmaBindingRequested(string nodeIdOrRuleKey, string fieldPath)
        {
            if (string.IsNullOrEmpty(nodeIdOrRuleKey)) return;
            var targetNode = foldState.FindNode(nodeIdOrRuleKey);
            if (targetNode == null)
            {
                var cur = foldState.SelectedNode;
                if (cur != null && cur.names.Contains(nodeIdOrRuleKey))
                    targetNode = cur;
                else
                    targetNode = foldState.Nodes.FirstOrDefault(x => TreeScope.Defines(x, nodeIdOrRuleKey))
                        ?? foldState.Nodes.FirstOrDefault(x => x.names.Contains(nodeIdOrRuleKey));
            }
            if (targetNode == null) return;

            if (foldState.SelectedNodeId != targetNode.id)
                treePane.SelectNode(targetNode.id, true);
            if (!string.IsNullOrEmpty(fieldPath))
                propsPane.SelectField(fieldPath, targetNode.id);
        }

        string ResolveBindTargetAddr(TreeNode n, string key, string targetKey)
        {
            if (targetKey.StartsWith("type:", StringComparison.Ordinal))
                return targetKey;
            if (DragAndScopeController.ShouldCollapseToTypeAddr(n, key, targetKey))
            {
                var resolved = Apply.Resolve(targetKey);
                return resolved != null ? Apply.TypeAddr(resolved) : null;
            }
            return targetKey;
        }

        void OnQuickBindRequested(string targetKey, string propPath)
        {
            var n = foldState.SelectedNode;
            var fieldPath = foldState.SelectedFieldPath;
            if (!CanEditRules || n == null || n.names == null || n.names.Count == 0
                || string.IsNullOrEmpty(fieldPath) || string.IsNullOrEmpty(targetKey) || string.IsNullOrEmpty(propPath))
                return;

            if (!inspectorPane.AcceptsActiveField(targetKey, propPath)) return;

            var restrict = RestrictsOwnPrefabScope(n, targetKey);
            Func<int, bool> legal = i =>
            {
                var own = i < n.scopes.Count && TreeScope.Own(n.scopes[i]);
                return !(restrict && own);
            };

            ChooseScopeOrDirect(n, QuickAnchor(inspectorPane.Root), key =>
            {
                var targetAddr = ResolveBindTargetAddr(n, key, targetKey);
                if (string.IsNullOrEmpty(targetAddr)) return;
                _ = actions.SetPair(new List<object> { key, fieldPath, targetAddr, propPath }, true, "Pair");
            }, legal);
        }

        void OpenConstBindPicker(string targetKey, string propPath, SerializedPropertyType propType, string[] enumNames, Vector2 anchor)
        {
            var n = foldState.SelectedNode;
            if (!CanEditRules || n == null || n.names == null || n.names.Count == 0
                || string.IsNullOrEmpty(targetKey) || string.IsNullOrEmpty(propPath))
                return;
            if (!string.IsNullOrEmpty(inspectorPane.GetLockReason(targetKey, propPath)))
                return;

            var entries = new List<NativePickerPopup.Entry>();
            var icon = EditorGUIUtility.IconContent("d_SettingsIcon").image;
            if (propType == SerializedPropertyType.Boolean)
            {
                entries.Add(new NativePickerPopup.Entry("=true", $"Bind {propPath} = true", icon, "=true"));
                entries.Add(new NativePickerPopup.Entry("=false", $"Bind {propPath} = false", icon, "=false"));
            }
            else if (propType == SerializedPropertyType.Enum && enumNames != null)
            {
                foreach (var en in enumNames)
                {
                    if (string.IsNullOrEmpty(en)) continue;
                    var expr = "=" + Json.Write(en);
                    entries.Add(new NativePickerPopup.Entry(expr, $"Bind {propPath} = {en}", icon, expr));
                }
            }
            else if (propType == SerializedPropertyType.Float || propType == SerializedPropertyType.Integer)
            {
                entries.Add(new NativePickerPopup.Entry("=0", $"Bind {propPath} = 0", icon, "=0"));
                entries.Add(new NativePickerPopup.Entry("=1", $"Bind {propPath} = 1", icon, "=1"));
            }
            else if (propType == SerializedPropertyType.String)
            {
                entries.Add(new NativePickerPopup.Entry("=\"\"", $"Bind {propPath} = \"\"", icon, "=\"\""));
            }

            pickerPopup.Show(anchor, entries, picked =>
            {
                if (picked.value is string expr && expr.StartsWith("=", StringComparison.Ordinal) && expr.Length > 1)
                    OnQuickBindConstantRequested(targetKey, propPath, expr, anchor);
            }, q =>
            {
                if (string.IsNullOrWhiteSpace(q)) return null;
                var expr = q.StartsWith("=", StringComparison.Ordinal) ? q : "=" + q;
                return new NativePickerPopup.Entry(expr, $"Custom constant {expr} → {propPath}", icon, expr);
            });
        }

        void OnQuickBindConstantRequested(string targetKey, string propPath, string constExpr, Vector2 anchor)
        {
            var n = foldState.SelectedNode;
            if (!CanEditRules || n == null || n.names == null || n.names.Count == 0
                || string.IsNullOrEmpty(targetKey) || string.IsNullOrEmpty(propPath)
                || string.IsNullOrEmpty(constExpr) || !constExpr.StartsWith("=", StringComparison.Ordinal))
                return;
            if (!string.IsNullOrEmpty(inspectorPane.GetLockReason(targetKey, propPath)))
                return;

            var restrict = RestrictsOwnPrefabScope(n, targetKey);
            Func<int, bool> legal = i =>
            {
                var own = i < n.scopes.Count && TreeScope.Own(n.scopes[i]);
                return !(restrict && own);
            };

            ChooseScopeOrDirect(n, anchor, key =>
            {
                var targetAddr = ResolveBindTargetAddr(n, key, targetKey);
                if (string.IsNullOrEmpty(targetAddr)) return;
                _ = actions.SetPair(new List<object> { key, constExpr, targetAddr, propPath }, true, "Bind Constant");
            }, legal);
        }

        async Task ExportDesign(string prefab, string output, Vector2 viewport, bool resize, bool wrap, bool reportUnused, bool bundle = false)
        {
            using var hold = Hold();
            using var busy = state.EnterBusy("Exporting", BusyDomain.Unity);
            Dispatch(EditorCmd.ClearError());
            try
            {
                output = Path.GetFullPath(output);
                if (!output.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Choose a new .json file.");
                if (File.Exists(output) || File.Exists(output + ".meta"))
                    throw new IOException("This asset already exists. Choose a new file name.");
                var folder = Path.GetDirectoryName(output);
                var manifestPath = bundle ? Path.Combine(folder, "manifest.json") : null;
                if (manifestPath != null && File.Exists(manifestPath))
                    throw new IOException("manifest.json already exists in this folder.");

                var payload = BuildExportPayload(prefab, viewport, resize, wrap, reportUnused, bundle, Path.GetFileName(output));
                var answer = await Kernel.Run("export-design", payload);
                if (this == null || rootVisualElement.panel == null) return;
                var content = answer.At("content").Str();
                if (!answer.At("ok").Flag() || string.IsNullOrEmpty(content))
                    throw new InvalidDataException(answer.At("error").Str() ?? "No design returned.");

                var report = answer.At("report");
                var images = report.At("images").Obj();
                RestoreBundleFiles.Write(output, content, manifestPath, answer.At("manifest"), images, payload.At("sprites").Obj());
                var changes = report.At("adjustments").Arr();
                var unused = report.At("unusedOverrides").Arr();
                var summary = $"Exported {report.At("nodes").Int()} layers to {Path.GetFileName(output)}";
                if (manifestPath != null) summary += $" with manifest and {images?.Count ?? 0} sprites";
                if (changes.Count > 0) summary += $"\nAdjustments: {changes.Count}";
                if (unused.Count > 0) summary += $"\nUnused overrides: {unused.Count}";
                var details = summary + "\n" + output + (manifestPath != null ? "\n" + manifestPath : "")
                    + "\n\nExport limitations\n" + string.Join(", ", report.At("omitted").Arr().Select(x => x.Str()));
                if (changes.Count > 0 || unused.Count > 0)
                {
                    var log = Path.Combine(Kernel.WorkDirectory, "LastExport.json");
                    Directory.CreateDirectory(Kernel.WorkDirectory);
                    try
                    {
                        File.WriteAllText(log, Json.Write(new Dictionary<string, object> { ["output"] = output, ["report"] = report }));
                        details += "\n\nAdjustment report\n" + log;
                    }
                    catch (IOException) { details += "\n\n" + Json.Write(report); }
                }
                exportedFile = output;
                exportDetail = details;
                reverseStatus = null;
                topBar.ShowResult(summary, details, null);
                RefreshTopBar();
            }
            catch (Exception ex)
            {
                Dispatch(EditorCmd.ReportError("Could not export design. " + ex.Message));
            }
        }

        async Task GenerateActiveOrSelected()
        {
            if (state.BlockingBusy || string.IsNullOrEmpty(W.CurrentDoc) || treePane == null) return;
            var selected = treePane.GetSelectedNodes();
            var roots = RoundtripActions.GeneratableRoots(selected, foldState.FindNode);
            if (roots.Count == 0) return;
            try
            {
                if (selected.Count > 1) await actions.GenerateBulk(selected, foldState.FindNode);
                else await GenerateSelected(roots[0]);
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Dispatch(EditorCmd.ReportError("Generation failed. " + ex.Message));
            }
        }

        async Task GenerateSelected(TreeNode n)
        {
            var asset = await actions.GeneratePrefab(n, into: foldState.FindNode(n.parent)?.unity);
            if (treePane == null || !treePane.IsSelected(n.id) || treePane.SelectedCount != 1) return;
            if (asset is GameObject genGo)
            {
                var gid = Apply.Gid(genGo);
                Dispatch(EditorCmd.SelectNode(n.id, jumpRight: false));
                Dispatch(EditorCmd.BrowseTarget(gid, null));
                var obj = targetPane.JumpToObject(gid);
                if (obj != null)
                {
                    lastInspectedTarget = obj;
                    inspectorPane.ShowTarget(obj, targetPane.HostAssetPath);
                    ApplyInspectorMarks(obj);
                }
            }
        }

        TreeNode SelectedNode() => foldState.SelectedNode;

        Dictionary<string, object> Req(Dictionary<string, object> extra = null)
        {
            var request = Kernel.Request(W);
            request["doc"] = 0.0;
            if (extra != null) foreach (var kv in extra) request[kv.Key] = kv.Value;
            return request;
        }

        string FigmaKind(string path) => foldState.FigmaKindOf(path);

        bool IsOwnRule(TreeNode n, string key)
        {
            var i = n != null ? n.names.IndexOf(key) : -1;
            return TreeScope.OwnAt(n, i);
        }

        bool IsWritableRow(List<object> row) => W.IsWritableRow(row);

        static List<string> ExtractComponentTypeAddrs(object comps)
        {
            var outList = new List<string>();
            if (comps == null) return outList;
            foreach (var r in comps.At("rows").Arr())
            {
                var arr = r.Arr();
                if (arr.Count >= 3 && arr[2] is string addr && addr.StartsWith("type:", StringComparison.Ordinal))
                    outList.Add(addr);
            }
            return outList;
        }

        void SetRightPaneVisible(bool visible)
        {
            rightPaneVisible = visible;
            body?.SetPaneVisible(3, visible);
            topBar?.SetRightPaneVisible(visible);
            if (!visible) return;
            var sel = SelectedNode();
            if (sel != null)
                RenderPreviewAsync(sel, sel.unity != null ? null : targetPane.SelectedGameObject);
            else if (targetPane.SelectedGameObject != null)
                RenderPreviewAsync(null, targetPane.SelectedGameObject);
        }

        static bool IsTextInputFocused(VisualElement root)
        {
            var focused = root?.focusController?.focusedElement as VisualElement;
            for (var v = focused; v != null; v = v.parent)
            {
                if (v is TextField || v is UnityEditor.UIElements.ToolbarSearchField) return true;
                if (v.GetType().Name.IndexOf("TextInput", StringComparison.Ordinal) >= 0) return true;
            }
            return false;
        }

        void OnWindowKeyDown(KeyDownEvent e)
        {
            if (e == null) return;
            if ((popovers != null && popovers.IsOpen) || (pickerPopup != null && pickerPopup.IsOpen)) return;
            if (dragController != null && dragController.ScopePendingNodeId != null)
            {
                if (e.keyCode == KeyCode.Escape)
                {
                    dragController.CloseScope();
                    e.StopPropagation();
                }
                return;
            }

            var mod = (e.ctrlKey || e.commandKey) && !e.altKey;
            var textFocused = IsTextInputFocused(rootVisualElement);
            if (mod)
            {
                switch (e.keyCode)
                {
                    case KeyCode.A:
                        if (!e.shiftKey && !textFocused && !string.IsNullOrEmpty(W.CurrentDoc))
                        {
                            treePane?.ApplySelection(SelectionOp.All);
                            e.StopPropagation();
                        }
                        return;
                    case KeyCode.I:
                        if (e.shiftKey && !textFocused && !string.IsNullOrEmpty(W.CurrentDoc))
                        {
                            treePane?.ApplySelection(SelectionOp.Invert);
                            e.StopPropagation();
                        }
                        return;
                    case KeyCode.S:
                        if (!state.BlockingBusy && EditorState.PendingRuleFileCount() > 0)
                        {
                            actions?.SaveRules();
                            e.StopPropagation();
                        }
                        return;
                    case KeyCode.R:
                        if (topBar.IsReverseMode) { e.StopPropagation(); return; }
                        if (!state.BlockingBusy && !string.IsNullOrEmpty(W.CurrentDoc)) _ = actions?.RunSync();
                        e.StopPropagation();
                        return;
                    case KeyCode.G:
                        if (topBar.IsReverseMode) { e.StopPropagation(); return; }
                        _ = GenerateActiveOrSelected();
                        e.StopPropagation();
                        return;
                    case KeyCode.F:
                        treePane?.FocusSearch();
                        e.StopPropagation();
                        return;
                    case KeyCode.Backslash:
                        SetRightPaneVisible(!rightPaneVisible);
                        e.StopPropagation();
                        return;
                }
                return;
            }

            if (e.ctrlKey || e.commandKey || e.altKey || e.shiftKey) return;

            if (e.keyCode == KeyCode.Escape && treePane != null && (treePane.HasSearchQuery || treePane.IsSearchFocused))
            {
                treePane.ExitSearch();
                e.StopPropagation();
                e.PreventDefault();
                return;
            }

            if (e.keyCode == KeyCode.Escape && treePane != null && treePane.SelectedCount > 0)
            {
                treePane.ApplySelection(SelectionOp.None);
                e.StopPropagation();
                return;
            }

            if (textFocused) return;

            if (e.keyCode == KeyCode.Slash || e.character == '/')
            {
                treePane?.FocusSearch();
                e.StopPropagation();
                return;
            }

            switch (e.keyCode)
            {
                case KeyCode.P:
                {
                    if (CanEditRules) treePane?.ToggleSelectedPass();
                    e.StopPropagation();
                    return;
                }
                case KeyCode.X:
                {
                    if (CanEditRules && treePane != null && treePane.SelectedCount > 0)
                    {
                        if (treePane.SelectedCount > 1)
                        {
                            var sel = treePane.GetSelectedNodes();
                            var on = !FigmaTreePane.AreAllSelectedExcluded(sel);
                            _ = actions?.SetBulkWholeRule(sel, "none", on, on ? "Exclude" : "Include", foldState.FindNode);
                        }
                        else
                        {
                            var n = treePane.FocusedNode;
                            if (n != null && n.names.Count > 0)
                            {
                                var on = FigmaTreePane.IsExcluded(n);
                                if (!on) ApplyNodeScopeWithChoice(n, "none");
                                else
                                {
                                    var key = FigmaTreePane.ResolveExcludeKey(n);
                                    if (!string.IsNullOrEmpty(key))
                                        _ = actions?.SetPair(new List<object> { key, "", "none", "" }, false, "Include");
                                }
                            }
                        }
                    }
                    e.StopPropagation();
                    return;
                }
                case KeyCode.O:
                    propsPane?.ToggleOverridesOnly();
                    e.StopPropagation();
                    return;
                case KeyCode.LeftBracket:
                    inspectorPane?.StepPager(-1);
                    e.StopPropagation();
                    return;
                case KeyCode.RightBracket:
                    inspectorPane?.StepPager(1);
                    e.StopPropagation();
                    return;
            }
        }

        internal bool OpenDocFromOp(string path)
        {
            if (!W.OpenDoc(path)) return false;
            RoundtripSettings.MigrateLegacyDocFilesIfNeeded(W.CurrentDoc);
            Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));
            _ = LoadPickedDocument(W.CurrentDoc);
            return true;
        }

        /// <summary>
        /// 打开ZIP时只自动同步已有生成记录的预制体，新建预制体由用户手动触发
        /// </summary>
        async Task LoadPickedDocument(string path)
        {
            try
            {
                await Reload(true);
                if (path != W.CurrentDoc || !path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)
                    || !string.IsNullOrEmpty(CurrentError) || foldState.ActiveDoc == null)
                {
                    return;
                }
                foreach (var frame in foldState.ActiveDoc.frames)
                {
                    var root = foldState.FindNode(frame.id);
                    if (root == null || !W.PrefabRule("prefabExports", root.key).At("auto").Flag())
                    {
                        continue;
                    }
                    if (string.IsNullOrEmpty(root.unity) || Apply.Resolve(root.unity) == null)
                    {
                        continue;
                    }
                    if (W.RowsReadOnlyAt(RoundtripSettings.RecordsFile(path))
                        .Any(row => row[0].Str() == root.key && row[2].Str() == root.unity))
                    {
                        await actions.RunSync(-1, true);
                    }
                    if (path != W.CurrentDoc)
                    {
                        return;
                    }
                }
            }
            catch (Exception ex)
            {
                Dispatch(EditorCmd.ReportError(ex.Message));
                Debug.LogException(ex);
            }
        }

        internal void CloseDocFromOp() => CloseDoc();

        internal bool SelectNodeFromOp(string nodeId)
        {
            var n = foldState.FindNode(nodeId);
            if (n == null) return false;
            treePane.SelectNode(n.id, true);
            return true;
        }

        internal string GenerateFromOp(string keyOrId, string folder = null)
        {
            var n = foldState.FindNode(keyOrId)
                ?? foldState.Nodes.FirstOrDefault(x => x.names.Contains(keyOrId));
            if (n == null) return "no node " + keyOrId;
            _ = actions.GeneratePrefab(n, folder, foldState.FindNode(n.parent)?.unity);
            return null;
        }

        internal void SyncFromOp() => _ = actions.RunSync();

        internal string SnapshotJson() => Json.Write(new Dictionary<string, object>
        {
            ["activeDoc"] = 0.0,
            ["currentDoc"] = foldState.CurrentDoc,
            ["selectedNodeId"] = foldState.SelectedNodeId,
            ["selectedFieldPath"] = foldState.SelectedFieldPath,
            ["activeTargetKey"] = foldState.ActiveTargetKey,
            ["userBrowsingTarget"] = foldState.UserBrowsingTarget,
            ["tick"] = (double)foldState.Tick,
            ["logLength"] = (double)foldLogCount,
            ["writeTarget"] = RoundtripSettings.WriteTargetOf(W.CurrentDoc),
            ["pendingRuleFiles"] = (double)EditorState.PendingRuleFileCount(),
        });
    }
}

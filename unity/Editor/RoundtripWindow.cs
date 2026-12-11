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

        EditorFoldState Dispatch(EditorCmd cmd)
        {
            foldLogCount++;
            foldState = EditorFold.Step(foldState, cmd);
            W.selectedNode = foldState.SelectedNodeId;
            topBar?.SetError(foldState.LastError);
            RefreshTopBar();
            SyncActiveFigmaSelectionToRightPanes();
            return foldState;
        }

        void SyncActiveFigmaSelectionToRightPanes()
        {
            targetPane?.SetActiveFigmaNode(foldState.SelectedNode);
            inspectorPane?.SetActiveFigmaSelection(foldState.SelectedNode, foldState.SelectedFieldPath);
        }

        public void CreateGUI()
        {
    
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

            topBar = new TopBar();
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
            topBar.DiscardRequested += () => actions.DiscardPending();
            topBar.GenerateRequested += () => _ = GenerateActiveOrSelected();
            topBar.SyncRequested += () => _ = actions.RunSync();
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
                    _ = actions.GenerateBulk(treePane.GetSelectedNodes(), foldState.FindNode);
                    return;
                }
                treePane.SelectNode(n.id, true);
                _ = GenerateSelected();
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
                _ = actions.GenerateBulk(nodes, foldState.FindNode);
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

            propsPane.FieldSelected += (n, f) => OnFieldSelected(n, f);
            propsPane.FieldBindingSelected += (n, f, idx) => OnFieldSelected(n, f, idx);
            propsPane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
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
            inspectorPane.JumpToFigmaBindingRequested += OnJumpToFigmaBindingRequested;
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
            targetPane?.Dispose();
            previewPane?.Dispose();
            if (Resources.FindObjectsOfTypeAll<RoundtripWindow>().Length <= 1)
                SketchView.ClearPreviewCache();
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

                    var loadedNodes = TreeNode.ReadAll(treeAns);
                    NativeUi.WarmTargetLabels(loadedNodes.Select(x => x.unity).Where(u => !string.IsNullOrEmpty(u)));
                    Dispatch(EditorCmd.LoadTree(loadedNodes));

                    treePane.SetNodeFaults(lastKeyFaultDetails, refresh: false);
                    treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule, pruneSelection: false);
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

        void RefreshTopBar()
        {
            hasUnsavedChanges = EditorState.PendingRuleFileCount() > 0;
            var canGen = foldState.CanGenerate
                || (treePane != null && treePane.SelectedCount > 1 && treePane.GetSelectedNodes().Any(FigmaTreePane.CanGenerateNode));
            topBar?.Refresh(W, foldState.ActiveDoc, canGen, state.BlockingBusy, state.BusyLabel);
        }

        public override void SaveChanges()
        {
            if (EditorState.HasRulePending()) actions?.SaveRules();
            base.SaveChanges();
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
            var ticket = state.reloadQ.Next();
            Func<bool> wanted = () => state.reloadQ.Current(ticket);
            Dispatch(EditorCmd.ClearError());

            if (string.IsNullOrEmpty(W.CurrentDoc))
            {
                if (foldState.CurrentDoc != null || foldState.Nodes.Count > 0)
                    Dispatch(EditorCmd.CloseDoc());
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
            }

            var treeAns = await Kernel.Run("tree", Req(null), state.reloadQ, ticket);
            if (!wanted()) return;
            if (!treeAns.At("ok").Flag())
            {
                if (!treeAns.At("superseded").Flag())
                    Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? "Failed to load tree"));
                return;
            }

            var loadedNodes = TreeNode.ReadAll(treeAns);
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
            Dispatch(EditorCmd.SelectNode(n?.id, jumpRight));

            if (n == null)
            {
                propsPane.Clear();
                targetPane.ClearTarget();
                lastInspectedTarget = null;
                inspectorPane.Clear();
                previewPane.ClearPreview();
                return;
            }

            if (refreshSketch)
            {
                var frame = foldState.ActiveDoc?.frames.Find(f => f.id == n.frame);
                treePane.Sketch.Show(frame?.sketch, foldState.Nodes.Where(x => x.frame == n.frame).ToList(), n.id, W.CurrentDoc, n.frame);
            }

            var ticket = state.fieldsQ.Next();
            Func<bool> wanted = () => state.fieldsQ.Current(ticket);
            Dictionary<string, object> fieldsAns;
            if (showBusy)
            {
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
                    Dispatch(EditorCmd.ReportError(fieldsAns.At("error").Str()));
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

            if (refreshPreview)
                RenderPreviewAsync(n, n.unity != null ? null : targetPane.SelectedGameObject);
        }

        void OnFieldSelected(TreeNode n, Field f, int initialIndex = 0)
        {
            if (n == null || f == null) return;
            var pairs = f.pairs ?? new List<Leaf>();
            if (pairs.Count == 0)
            {
                Dispatch(EditorCmd.SelectField(n.id, f.path, Array.Empty<PagerEntry>()));
                inspectorPane.ClearPager();
                return;
            }

            var entries = pairs.Select(l =>
            {
                var declared = l.declared ?? l.pair;
                var target = l.Unity;
                var targetName = target != null && target.StartsWith("type:", StringComparison.Ordinal)
                    ? Apply.TypeName(target)
                    : Apply.Resolve(target)?.name ?? "?";
                return new PagerEntry(l, target, l.Property, $"{targetName}.{l.Property}", IsWritableRow(declared));
            }).ToList();

            var clampedIndex = entries.Count > 0 ? Mathf.Clamp(initialIndex, 0, entries.Count - 1) : 0;
            Dispatch(EditorCmd.SelectField(n.id, f.path, entries));
            if (clampedIndex > 0)
                Dispatch(EditorCmd.MovePager(clampedIndex));

            var bindings = entries.Select(e => new PagerBinding
            {
                leaf = e.Leaf,
                targetKey = e.TargetKey,
                propertyPath = e.PropertyPath,
                displayTitle = e.DisplayTitle,
                writable = e.Writable,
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
                    if (string.IsNullOrEmpty(rProp) || !idMap.ContainsKey(rUnity)) continue;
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
                if (!string.IsNullOrEmpty(addr))
                    dragController.ChooseScope(n, anchor, k => _ = actions.AddComponentType(n, k, addr));
            });
        }

        void OpenRefAssetPicker(TreeNode n, string fieldPath, string refKey, VisualElement anchorEl)
        {
            var isFont = fieldPath == "fontName";
            var filter = isFont ? "t:TMP_FontAsset t:Font" : "t:Sprite";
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
            entries.Sort((a, b) => string.Compare(a.label, b.label, StringComparison.OrdinalIgnoreCase));

            var rect = anchorEl.worldBound;
            pickerPopup.Show(new Vector2(rect.xMin, rect.yMax), entries, picked =>
            {
                if (!(picked.value is string assetPath) || string.IsNullOrEmpty(assetPath)) return;
                // Load ONLY the single chosen asset lazily
                var assets = AssetDatabase.LoadAllAssetsAtPath(assetPath);
                var chosen = isFont
                    ? assets.FirstOrDefault(a => a != null && (a is Font || a.GetType().Name.Contains("FontAsset")))
                    : assets.OfType<Sprite>().FirstOrDefault() ?? AssetDatabase.LoadMainAssetAtPath(assetPath);
                if (chosen != null)
                    _ = actions.SetPair(new List<object> { refKey, "", Apply.Gid(chosen), "" }, true, "Pair Asset");
            });
        }

        void ImportDoc()
        {
            var picked = EditorUtility.OpenFilePanel("Open Figma Document", "", "zip,json");
            if (string.IsNullOrEmpty(picked) || !Workspace.IsDoc(picked)) return;
            if (W.OpenDoc(picked))
            {
                RoundtripSettings.MigrateLegacyDocFilesIfNeeded(W.CurrentDoc);
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));
                _ = Reload();
            }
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
            if (W.OpenDoc(abs))
            {
                RoundtripSettings.MigrateLegacyDocFilesIfNeeded(W.CurrentDoc);
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));
                _ = Reload();
            }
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
            if (field != null && field.pairs != null && field.pairs.Count > 0)
            {
                var idx = leaf != null
                    ? field.pairs.FindIndex(l => ReferenceEquals(l, leaf)
                        || (string.Equals(l.Unity, leaf.Unity, StringComparison.Ordinal)
                            && string.Equals(l.Property, leaf.Property, StringComparison.Ordinal)))
                    : 0;
                OnFieldSelected(n, field, idx >= 0 ? idx : 0);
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

            if (!string.IsNullOrEmpty(inspectorPane.GetLockReason(targetKey, propPath)))
                return;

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

        Task GenerateActiveOrSelected()
        {
            if (state.BlockingBusy || string.IsNullOrEmpty(W.CurrentDoc)) return Task.CompletedTask;
            if (treePane != null && treePane.SelectedCount > 1)
                return actions?.GenerateBulk(treePane.GetSelectedNodes(), foldState.FindNode) ?? Task.CompletedTask;
            if (foldState.CanGenerate)
                return GenerateSelected();
            return Task.CompletedTask;
        }

        async Task GenerateSelected()
        {
            var n = SelectedNode();
            if (n == null || !foldState.CanGenerate) return;
            var asset = await actions.GeneratePrefab(n, into: foldState.FindNode(n.parent)?.unity);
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
                        if (!state.BlockingBusy && !string.IsNullOrEmpty(W.CurrentDoc)) _ = actions?.RunSync();
                        e.StopPropagation();
                        return;
                    case KeyCode.G:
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
                    if (CanEditRules)
                    {
                        if (treePane != null && treePane.SelectedCount > 1)
                        {
                            var sel = treePane.GetSelectedNodes();
                            var on = !FigmaTreePane.AreAllSelectedPassThrough(sel);
                            _ = actions?.SetBulkWholeRule(sel, "pass", on, on ? "Pass-through" : "Remove Pass-through", foldState.FindNode);
                        }
                        else
                        {
                            var n = foldState.SelectedNode;
                            if (n != null && n.names.Count > 0)
                            {
                                var on = FigmaTreePane.IsPassThrough(n);
                                if (!on) ApplyNodeScopeWithChoice(n, "pass");
                                else
                                {
                                    var key = FigmaTreePane.ResolvePassKey(n);
                                    if (!string.IsNullOrEmpty(key))
                                        _ = actions?.SetPair(new List<object> { key, "", "pass", "" }, false, "Remove Pass-through");
                                }
                            }
                        }
                    }
                    e.StopPropagation();
                    return;
                }
                case KeyCode.X:
                {
                    if (CanEditRules)
                    {
                        if (treePane != null && treePane.SelectedCount > 1)
                        {
                            var sel = treePane.GetSelectedNodes();
                            var on = !FigmaTreePane.AreAllSelectedExcluded(sel);
                            _ = actions?.SetBulkWholeRule(sel, "none", on, on ? "Exclude" : "Include", foldState.FindNode);
                        }
                        else
                        {
                            var n = foldState.SelectedNode;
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
            _ = Reload();
            return true;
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

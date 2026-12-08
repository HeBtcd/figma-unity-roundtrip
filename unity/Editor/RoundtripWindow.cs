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

        bool reloadFresh;
        bool revalidateDirty;
        bool revalidateScheduled;
        bool revalidateRunning;

        bool CanEditRules => !state.IsBusy(BusyDomain.Unity) && !state.IsBusy(BusyDomain.Doc);

        [MenuItem("Window/Roundtrip")]
        public static void Open()
        {
            var window = GetWindow<RoundtripWindow>();
            window.titleContent = new GUIContent("Roundtrip");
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
            return foldState;
        }

        public void CreateGUI()
        {
            RoundtripSettings.EnsureSeeded();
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
            topBar.CloseDocRequested += CloseDoc;
            topBar.RulesRequested += anchor => popovers.Toggle(ToolbarPopoverKind.Rules, anchor);
            topBar.SaveRequested += () => actions.SaveRules();
            topBar.DiscardRequested += () => actions.DiscardPending();
            topBar.GenerateRequested += () => _ = GenerateSelected();
            topBar.SyncRequested += () => _ = actions.RunSync();
            topBar.RightPaneToggled += SetRightPaneVisible;
            topBar.PathsRequested += anchor => popovers.Toggle(ToolbarPopoverKind.Paths, anchor);
            root.Add(topBar.Root);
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
                var key = on ? (n?.names != null && n.names.Count > 0 ? n.names[0] : null) : FigmaTreePane.ResolvePassKey(n);
                if (string.IsNullOrEmpty(key)) return;
                _ = actions.SetPair(new List<object> { key, "", "pass", "" }, on, on ? "Pass-through" : "Remove Pass-through");
            };
            treePane.ExcludeRequested += (n, on) =>
            {
                var key = on ? (n?.names != null && n.names.Count > 0 ? n.names[0] : null) : FigmaTreePane.ResolveExcludeKey(n);
                if (string.IsNullOrEmpty(key)) return;
                _ = actions.SetPair(new List<object> { key, "", "none", "" }, on, on ? "Exclude" : "Include");
            };
            treePane.GenerateNodeRequested += n =>
            {
                if (n == null || state.AnyBusy) return;
                treePane.SelectNode(n.id, true);
                _ = GenerateSelected();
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
                if (state.AnyBusy || nodes == null || nodes.Count == 0) return;
                _ = actions.GenerateBulk(nodes, foldState.FindNode);
            };
            treePane.BulkUnpairRequested += nodes =>
            {
                if (!CanEditRules || nodes == null || nodes.Count == 0) return;
                _ = actions.UnpairBulk(nodes, IsWritableRow);
            };
            treePane.SelectionChanged += (count, focus) => propsPane?.SetMultiSelection(count, focus);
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
            propsPane.SwapConfirmRequested += (n, swapInfo) =>
            {
                if (n != null) _ = actions.ConfirmSwap(n.id);
            };

            targetPane.TargetSelected += OnTargetSelected;
            targetPane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            targetPane.JumpToFigmaNodeRequested += nodeId => treePane.SelectNode(nodeId, true);

            inspectorPane.PagerMoved += OnPagerMoved;
            inspectorPane.UnbindRequested += row => _ = actions.SetPair(row, false, "Unpair");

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
                RefreshTopBar();
                ScheduleBackgroundRevalidate();
                return;
            }
            _ = Reload();
        }

        static bool HasSpecKey(TreeNode n, string key)
        {
            if (n == null || string.IsNullOrEmpty(key) || n.names == null) return false;
            for (var i = 0; i < n.names.Count; i++)
            {
                if (string.Equals(n.names[i], key, StringComparison.Ordinal))
                    return i >= n.reaches.Count || string.Equals(n.reaches[i], "spec", StringComparison.Ordinal);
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
                                if (string.Equals(nodes[i].skip, key, StringComparison.Ordinal))
                                    nodes[i].skip = null;
                        }
                        else if (string.Equals(target, "pass", StringComparison.Ordinal))
                        {
                            for (var i = 0; i < nodes.Count; i++)
                                if (string.Equals(nodes[i].pass, key, StringComparison.Ordinal))
                                    nodes[i].pass = null;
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
                                if (HasSpecKey(nodes[i], key))
                                    nodes[i].pass = key;
                        }
                    }
                }

                treePane?.RefreshAfterLocalMutation();
            }

            RefreshTopBar();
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
                    if (state.IsBusy(BusyDomain.Doc) || state.IsBusy(BusyDomain.Unity)) break;

                    var capturedVersion = W.WorkspaceVersion;
                    var ticket = state.reloadQ.Next();
                    var treeAns = await Kernel.Run("tree", Req(null), state.reloadQ, ticket);
                    if (!state.reloadQ.Current(ticket) || W.WorkspaceVersion != capturedVersion || revalidateDirty)
                        continue;

                    if (!treeAns.At("ok").Flag())
                    {
                        if (!treeAns.At("superseded").Flag())
                            Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? Json.Write(treeAns)));
                        break;
                    }

                    var loadedNodes = TreeNode.ReadAll(treeAns);
                    NativeUi.WarmTargetLabels(loadedNodes.Select(x => x.unity).Where(u => !string.IsNullOrEmpty(u)));
                    Dispatch(EditorCmd.LoadTree(loadedNodes));

                    treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule, pruneSelection: false);
                    treePane.SetNodeFaults(lastKeyFaultDetails);
                    targetPane.SetPairingIndex(foldState.ByUnity, foldState.ActiveComponentTypeAddrs);
                    RefreshTopBar();

                    var restoreId = !string.IsNullOrEmpty(W.selectedNode) ? W.selectedNode : foldState.SelectedNodeId;
                    var sel = foldState.FindNode(restoreId);
                    if (sel != null)
                        _ = HandleNodePicked(sel, jumpRight: false, showBusy: false);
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
            topBar?.Refresh(W, foldState.ActiveDoc, foldState.CanGenerate, state.AnyBusy, state.BusyLabel);
        }

        public override void SaveChanges()
        {
            if (EditorState.HasRulePending()) actions?.SaveRules();
            base.SaveChanges();
        }

        internal async Task Reload(bool fresh = false)
        {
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
                inspectorPane?.Clear();
                previewPane?.ClearPreview();
                return;
            }

            if (foldState.CurrentDoc != W.CurrentDoc)
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));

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
                        Dispatch(EditorCmd.ReportError(status.At("error").Str() ?? Json.Write(status)));
                    return;
                }
                if (fresh) reloadFresh = false;
                var docList = status.At("docs").Arr().ConvertAll(Doc.Read);
                var doc = docList.Count > 0 ? docList[0] : null;
                var kinds = status.At("kinds").At("figma") as Dictionary<string, object> ?? new Dictionary<string, object>();
                Dispatch(EditorCmd.LoadStatus(doc, kinds));
            }

            var treeAns = await Kernel.Run("tree", Req(null), state.reloadQ, ticket);
            if (!wanted()) return;
            if (!treeAns.At("ok").Flag())
            {
                if (!treeAns.At("superseded").Flag())
                    Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? Json.Write(treeAns)));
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

        async Task HandleNodePicked(TreeNode n, bool jumpRight, bool showBusy = true)
        {
            Dispatch(EditorCmd.SelectNode(n?.id, jumpRight));

            if (n == null)
            {
                propsPane.Clear();
                targetPane.ClearTarget();
                inspectorPane.Clear();
                previewPane.ClearPreview();
                return;
            }

            var frame = foldState.ActiveDoc?.frames.Find(f => f.id == n.frame);
            treePane.Sketch.Show(frame?.sketch, foldState.Nodes.Where(x => x.frame == n.frame).ToList(), n.id, W.CurrentDoc, n.frame);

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

        void ProjectRightTarget(bool focusProperty)
        {
            var target = foldState.ActiveTargetKey;
            if (string.IsNullOrEmpty(target))
            {
                targetPane.ClearTarget();
                inspectorPane.Clear();
                return;
            }

            if (target.StartsWith("type:", StringComparison.Ordinal))
            {
                var obj = targetPane.JumpToType(target);
                if (obj != null)
                {
                    inspectorPane.ShowTarget(obj, null);
                    ApplyInspectorMarks(obj);
                    if (focusProperty && !string.IsNullOrEmpty(foldState.FocusPropertyPath))
                        inspectorPane.FocusProperty(foldState.FocusTargetId ?? target, foldState.FocusPropertyPath);
                }
                else
                {
                    targetPane.ClearTarget();
                    inspectorPane.Clear();
                }
                return;
            }

            var jumped = targetPane.JumpToObject(target);
            if (jumped != null)
            {
                var go = jumped as GameObject ?? (jumped as Component)?.gameObject;
                inspectorPane.ShowTarget(go ?? jumped, targetPane.HostAssetPath, targetPane.CachedGidOf);
                ApplyInspectorMarks(go ?? jumped);
                if (focusProperty && !string.IsNullOrEmpty(foldState.FocusPropertyPath))
                {
                    var identity = !string.IsNullOrEmpty(targetPane.HostAssetPath)
                        ? targetPane.CachedGidOf(jumped) ?? foldState.FocusTargetId ?? target
                        : foldState.FocusTargetId ?? target;
                    inspectorPane.FocusProperty(identity, foldState.FocusPropertyPath);
                }
            }
            else
            {
                targetPane.ClearTarget();
                inspectorPane.Clear();
            }
        }

        void OnTargetSelected(Object targetObj, string hostAssetPath)
        {
            var key = targetObj != null ? (targetPane.CachedGidOf(targetObj) ?? Apply.Gid(targetObj)) : null;
            Dispatch(EditorCmd.BrowseTarget(key, hostAssetPath));
            inspectorPane.ClearPager();
            inspectorPane.ShowTarget(targetObj, hostAssetPath, targetPane.CachedGidOf);
            ApplyInspectorMarks(targetObj);
            if (targetObj is GameObject go && SelectedNode() == null)
                RenderPreviewAsync(null, go);
        }

        void RenderPreviewAsync(TreeNode n, GameObject go)
        {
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
                Dispatch(EditorCmd.ReportError("Missing document: " + docPath));
                return;
            }
            if (W.OpenDoc(abs))
            {
                Dispatch(EditorCmd.OpenDoc(W.CurrentDoc));
                _ = Reload();
            }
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
                        if (!state.AnyBusy && EditorState.PendingRuleFileCount() > 0)
                        {
                            actions?.SaveRules();
                            e.StopPropagation();
                        }
                        return;
                    case KeyCode.R:
                        if (!state.AnyBusy && !string.IsNullOrEmpty(W.CurrentDoc)) _ = actions?.RunSync();
                        e.StopPropagation();
                        return;
                    case KeyCode.G:
                        if (!state.AnyBusy && !string.IsNullOrEmpty(W.CurrentDoc))
                        {
                            if (treePane != null && treePane.SelectedCount > 1)
                                _ = actions?.GenerateBulk(treePane.GetSelectedNodes(), foldState.FindNode);
                            else if (foldState.CanGenerate)
                                _ = GenerateSelected();
                        }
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
                                var key = !on ? n.names[0] : FigmaTreePane.ResolvePassKey(n);
                                if (!string.IsNullOrEmpty(key))
                                    _ = actions?.SetPair(new List<object> { key, "", "pass", "" }, !on, !on ? "Pass-through" : "Remove Pass-through");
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
                                var key = !on ? n.names[0] : FigmaTreePane.ResolveExcludeKey(n);
                                if (!string.IsNullOrEmpty(key))
                                    _ = actions?.SetPair(new List<object> { key, "", "none", "" }, !on, !on ? "Exclude" : "Include");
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

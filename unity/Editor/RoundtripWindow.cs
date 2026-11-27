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

        EditorFoldState foldState = EditorFold.Init;
        EditorLog foldLog = EditorLog.Empty;
        internal EditorFoldState FoldState => foldState;
        internal EditorLog FoldLog => foldLog;

        Workspace W => Workspace.instance;

        TopBar topBar;
        NativePickerPopup pickerPopup;
        ToolbarPopovers popovers;
        IFigmaTreeView treePane;
        IFigmaPropsView propsPane;
        UnityTargetPane targetPane;
        UnityInspectorPane inspectorPane;
        PrefabPreviewPane previewPane;
        BusyOverlay treeBusy, propsBusy, inspectorBusy, targetBusy, previewBusy;
        DragAndScopeController dragController;
        RoundtripActions actions;

        bool reloadFresh;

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
            foldLog = foldLog.Append(cmd);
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
            topBar.PathsRequested += anchor => popovers.Toggle(ToolbarPopoverKind.Paths, anchor);
            root.Add(topBar.Root);

            actions = new RoundtripActions(
                W, state, Req, FigmaKind,
                err => Dispatch(string.IsNullOrEmpty(err) ? EditorCmd.ClearError() : EditorCmd.ReportError(err)),
                Reload,
                leaves =>
                {
                    lastLeaves = leaves;
                    var nextKeys = new Dictionary<string, LeafFault>();
                    if (leaves != null)
                    {
                        foreach (var l in leaves)
                        {
                            if (!Land.VisibleFault(l)) continue;
                            var owner = l.at ?? l.Key;
                            if (!nextKeys.ContainsKey(owner))
                                nextKeys[owner] = l.resolution.fault;
                        }
                    }
                    Dispatch(EditorCmd.UpdateKeyFaults(nextKeys));
                    if (treePane != null && foldState.Nodes.Count > 0)
                        treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
                });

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

            var body = new SplitLayout(true,
                new VisualElement[] { treePane.Root, propsPane.Root, inspectorPane.Root, rightCol },
                new[] { 0.25f, 0.25f, 0.25f, 0.25f });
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

            propsPane.FieldSelected += (n, f) => OnFieldSelected(n, f);
            propsPane.FieldBindingSelected += (n, f, idx) => OnFieldSelected(n, f, idx);
            propsPane.UnpairRequested += (n, pair) => _ = actions.SetPair(pair, false, "Unpair");
            propsPane.AddComponentRequested += OpenAddComponentPicker;
            propsPane.RemoveComponentRequested += (n, row, list) => _ = actions.RemoveComponentType(row);
            propsPane.PickRefAssetRequested += OpenRefAssetPicker;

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

        void OnUndoRedo() => _ = Reload();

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
            var status = await Kernel.Run("status", Req(fresh ? new Dictionary<string, object> { ["refresh"] = true } : null), wanted);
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

            var treeAns = await Kernel.Run("tree", Req(fresh ? new Dictionary<string, object> { ["refresh"] = true } : null), wanted);
            if (!wanted()) return;
            if (!treeAns.At("ok").Flag())
            {
                if (!treeAns.At("superseded").Flag())
                    Dispatch(EditorCmd.ReportError(treeAns.At("error").Str() ?? Json.Write(treeAns)));
                return;
            }

            var loadedNodes = TreeNode.ReadAll(treeAns);
            Dispatch(EditorCmd.LoadTree(loadedNodes));

            treePane.SetNodes(foldState.Nodes, foldState.KeyStates, IsOwnRule);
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

        async Task HandleNodePicked(TreeNode n, bool jumpRight)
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
            using (state.EnterBusy("Loading", BusyDomain.Fields))
            {
                fieldsAns = await Kernel.Run("fields", Req(new Dictionary<string, object> { ["node"] = n.id }), wanted);
            }
            if (!wanted() || foldState.SelectedNodeId != n.id) return;
            if (!fieldsAns.At("ok").Flag())
            {
                if (!fieldsAns.At("superseded").Flag())
                    Dispatch(EditorCmd.ReportError(fieldsAns.At("error").Str()));
                return;
            }

            var fields = Field.ReadAll(fieldsAns);
            MaterializeFieldLeaves(fields);
            var compsInfo = fieldsAns.At("components");
            var compTypes = ExtractComponentTypeAddrs(compsInfo);

            Dispatch(EditorCmd.LoadFields(n.id, fields, compsInfo, compTypes));

            targetPane.SetPairingIndex(foldState.ByUnity, foldState.ActiveComponentTypeAddrs);
            propsPane.ShowFields(
                n,
                foldState.ActiveFields,
                foldState.ActiveComponentsInfo,
                IsOwnRule,
                IsWritableRow);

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
                inspectorPane.ShowTarget(go ?? jumped, targetPane.HostAssetPath);
                ApplyInspectorMarks(go ?? jumped);
                if (focusProperty && !string.IsNullOrEmpty(foldState.FocusPropertyPath))
                {
                    var identity = !string.IsNullOrEmpty(targetPane.HostAssetPath)
                        ? Apply.GidInAsset(jumped, targetPane.HostAssetPath) ?? foldState.FocusTargetId ?? target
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
            var key = targetObj != null ? Apply.Gid(targetObj) : null;
            Dispatch(EditorCmd.BrowseTarget(key, hostAssetPath));
            inspectorPane.ClearPager();
            inspectorPane.ShowTarget(targetObj, hostAssetPath);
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
                    id = !string.IsNullOrEmpty(targetPane.HostAssetPath) ? (Apply.GidInAsset(o, targetPane.HostAssetPath) ?? Apply.Gid(o)) : Apply.Gid(o);
                if (!string.IsNullOrEmpty(id)) idMap[id] = id;
            }

            var marks = new List<InspectorMark>();
            foreach (var table in W.Tables())
            {
                if (RoundtripSettings.IsRecords(table)) continue;
                foreach (var r in W.RowsAt(table))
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
            foreach (var f in fields)
                f.pairs.RemoveAll(l =>
                    l.resolution != null && l.resolution.fault == LeafFault.Domain && Land.IsTemplateRow(l));
        }

        void OpenAddComponentPicker(TreeNode n, string unusedKey, Vector2 anchor)
        {
            var entries = new List<NativePickerPopup.Entry>();
            foreach (var t in Apply.BuiltinTypes)
            {
                var addr = Apply.TypeAddr(t);
                entries.Add(new NativePickerPopup.Entry(t.Name, "Unity", EditorGUIUtility.ObjectContent(null, t).image, addr));
            }
            foreach (var guid in AssetDatabase.FindAssets("t:MonoScript"))
            {
                var script = AssetDatabase.LoadAssetAtPath<MonoScript>(AssetDatabase.GUIDToAssetPath(guid));
                var c = script != null ? script.GetClass() : null;
                if (c == null || c.IsAbstract || c.IsGenericTypeDefinition || !typeof(MonoBehaviour).IsAssignableFrom(c)) continue;
                if ((c.Namespace ?? "").StartsWith("UnityEditor", StringComparison.Ordinal) || c.Assembly.GetName().Name.Contains("Editor")) continue;
                var icon = EditorGUIUtility.ObjectContent(null, c).image ?? EditorGUIUtility.IconContent("cs Script Icon").image;
                entries.Add(new NativePickerPopup.Entry(c.Name, c.Namespace ?? "", icon, "type:114:" + guid));
            }
            entries.Sort((a, b) => string.Compare(a.label, b.label, StringComparison.OrdinalIgnoreCase));

            pickerPopup.Show(anchor, entries, picked =>
            {
                if (picked.value is string addr)
                    dragController.ChooseScope(n, anchor, k => _ = actions.AddComponentType(n, k, addr));
            });
        }

        void OpenRefAssetPicker(TreeNode n, string fieldPath, string refKey, VisualElement anchorEl)
        {
            var isFont = fieldPath == "fontName";
            var filter = isFont ? "t:TMP_FontAsset t:Font" : "t:Sprite";
            var entries = new List<NativePickerPopup.Entry>();
            foreach (var guid in AssetDatabase.FindAssets(filter, new[] { "Assets" }))
            {
                var p = AssetDatabase.GUIDToAssetPath(guid);
                var assets = AssetDatabase.LoadAllAssetsAtPath(p);
                var pickedObj = isFont
                    ? assets.FirstOrDefault(a => a != null && (a is Font || a.GetType().Name.Contains("FontAsset")))
                    : assets.OfType<Sprite>().FirstOrDefault() ?? AssetDatabase.LoadMainAssetAtPath(p);
                if (pickedObj == null) continue;
                entries.Add(new NativePickerPopup.Entry(pickedObj.name, p, EditorGUIUtility.ObjectContent(pickedObj, pickedObj.GetType()).image, pickedObj));
            }
            entries.Sort((a, b) => string.Compare(a.label, b.label, StringComparison.OrdinalIgnoreCase));

            var rect = anchorEl.worldBound;
            pickerPopup.Show(new Vector2(rect.xMin, rect.yMax), entries, picked =>
            {
                if (picked.value is Object asset)
                    _ = actions.SetPair(new List<object> { refKey, "", Apply.Gid(asset), "" }, true, "Pair Asset");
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
            var asset = await actions.GeneratePrefab(n);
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
            var scope = i >= 0 && i < n.scopes.Count ? n.scopes[i] : "own";
            return scope == "own" || scope == "only";
        }

        bool IsWritableRow(List<object> row)
        {
            if (row == null || row.Count != 4) return false;
            var wt = RoundtripSettings.WriteTargetOf(W.CurrentDoc);
            if (string.IsNullOrEmpty(wt)) return false;
            return W.RowsAt(wt).Any(r => Workspace.Same(r, row));
        }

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
            _ = actions.GeneratePrefab(n, folder);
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
            ["logLength"] = (double)foldLog.Count,
            ["writeTarget"] = RoundtripSettings.WriteTargetOf(W.CurrentDoc),
            ["pendingRuleFiles"] = (double)EditorState.PendingRuleFileCount(),
        });
    }
}

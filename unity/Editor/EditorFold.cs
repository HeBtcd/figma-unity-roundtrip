using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Linq;

namespace F2U
{
    internal enum EditorCmdKind
    {
        DocOpened,
        DocClosed,
        StatusLoaded,
        TreeLoaded,
        NodeSelected,
        FieldsLoaded,
        FieldSelected,
        PagerMoved,
        TargetBrowsed,
        KeyFaultsUpdated,
        ErrorReported,
        ErrorCleared,
    }

    internal sealed class PagerEntry
    {
        public readonly Leaf Leaf;
        public readonly string TargetKey;
        public readonly string PropertyPath;
        public readonly string DisplayTitle;
        public readonly bool Writable;

        public PagerEntry(Leaf leaf, string targetKey, string propertyPath, string displayTitle, bool writable)
        {
            Leaf = leaf;
            TargetKey = targetKey;
            PropertyPath = propertyPath;
            DisplayTitle = displayTitle;
            Writable = writable;
        }
    }

    internal sealed class EditorCmd
    {
        public readonly EditorCmdKind Kind;
        public readonly string DocPath;
        public readonly Doc Doc;
        public readonly Dictionary<string, object> FigmaKinds;
        public readonly IReadOnlyList<TreeNode> Nodes;
        public readonly string NodeId;
        public readonly bool JumpRight;
        public readonly IReadOnlyList<Field> Fields;
        public readonly object ComponentsInfo;
        public readonly IReadOnlyList<string> ComponentTypeAddrs;
        public readonly string FieldPath;
        public readonly IReadOnlyList<PagerEntry> PagerItems;
        public readonly int PagerIndex;
        public readonly string TargetKey;
        public readonly string HostAssetPath;
        public readonly IReadOnlyDictionary<string, LeafFault> KeyStates;
        public readonly string Error;

        EditorCmd(
            EditorCmdKind kind,
            string docPath = null,
            Doc doc = null,
            Dictionary<string, object> figmaKinds = null,
            IReadOnlyList<TreeNode> nodes = null,
            string nodeId = null,
            bool jumpRight = false,
            IReadOnlyList<Field> fields = null,
            object componentsInfo = null,
            IReadOnlyList<string> componentTypeAddrs = null,
            string fieldPath = null,
            IReadOnlyList<PagerEntry> pagerItems = null,
            int pagerIndex = 0,
            string targetKey = null,
            string hostAssetPath = null,
            IReadOnlyDictionary<string, LeafFault> keyStates = null,
            string error = null)
        {
            Kind = kind;
            DocPath = docPath;
            Doc = doc;
            FigmaKinds = figmaKinds;
            Nodes = nodes;
            NodeId = nodeId;
            JumpRight = jumpRight;
            Fields = fields;
            ComponentsInfo = componentsInfo;
            ComponentTypeAddrs = componentTypeAddrs;
            FieldPath = fieldPath;
            PagerItems = pagerItems;
            PagerIndex = pagerIndex;
            TargetKey = targetKey;
            HostAssetPath = hostAssetPath;
            KeyStates = keyStates;
            Error = error;
        }

        public static EditorCmd OpenDoc(string docPath)
            => new EditorCmd(EditorCmdKind.DocOpened, docPath: docPath);

        public static EditorCmd CloseDoc()
            => new EditorCmd(EditorCmdKind.DocClosed);

        public static EditorCmd LoadStatus(Doc doc, Dictionary<string, object> figmaKinds)
            => new EditorCmd(EditorCmdKind.StatusLoaded, doc: doc, figmaKinds: figmaKinds);

        public static EditorCmd LoadTree(IReadOnlyList<TreeNode> nodes)
            => new EditorCmd(EditorCmdKind.TreeLoaded, nodes: nodes);

        public static EditorCmd SelectNode(string nodeId, bool jumpRight)
            => new EditorCmd(EditorCmdKind.NodeSelected, nodeId: nodeId, jumpRight: jumpRight);

        public static EditorCmd LoadFields(string nodeId, IReadOnlyList<Field> fields, object componentsInfo, IReadOnlyList<string> componentTypeAddrs)
            => new EditorCmd(EditorCmdKind.FieldsLoaded, nodeId: nodeId, fields: fields, componentsInfo: componentsInfo, componentTypeAddrs: componentTypeAddrs);

        public static EditorCmd SelectField(string nodeId, string fieldPath, IReadOnlyList<PagerEntry> pagerItems)
            => new EditorCmd(EditorCmdKind.FieldSelected, nodeId: nodeId, fieldPath: fieldPath, pagerItems: pagerItems);

        public static EditorCmd MovePager(int index)
            => new EditorCmd(EditorCmdKind.PagerMoved, pagerIndex: index);

        public static EditorCmd BrowseTarget(string targetKey, string hostAssetPath)
            => new EditorCmd(EditorCmdKind.TargetBrowsed, targetKey: targetKey, hostAssetPath: hostAssetPath);

        public static EditorCmd UpdateKeyFaults(IReadOnlyDictionary<string, LeafFault> keyStates)
            => new EditorCmd(EditorCmdKind.KeyFaultsUpdated, keyStates: keyStates);

        public static EditorCmd ReportError(string error)
            => new EditorCmd(EditorCmdKind.ErrorReported, error: error);

        public static EditorCmd ClearError()
            => new EditorCmd(EditorCmdKind.ErrorCleared);
    }

    internal sealed class EditorFoldState
    {
        public readonly int Tick;
        public readonly string CurrentDoc;
        public readonly Doc ActiveDoc;
        public readonly IReadOnlyDictionary<string, object> FigmaKinds;
        public readonly IReadOnlyList<TreeNode> Nodes;
        public readonly IReadOnlyDictionary<string, TreeNode> ById;
        public readonly IReadOnlyDictionary<string, List<TreeNode>> ByUnity;
        public readonly string SelectedNodeId;
        public readonly string SelectedFieldPath;
        public readonly IReadOnlyList<Field> ActiveFields;
        public readonly object ActiveComponentsInfo;
        public readonly IReadOnlyList<string> ActiveComponentTypeAddrs;
        public readonly IReadOnlyList<PagerEntry> PagerItems;
        public readonly int PagerIndex;
        public readonly bool UserBrowsingTarget;
        public readonly string ActiveTargetKey;
        public readonly string ActiveHostAssetPath;
        public readonly string FocusTargetId;
        public readonly string FocusPropertyPath;
        public readonly IReadOnlyDictionary<string, LeafFault> KeyStates;
        public readonly string LastError;

        public EditorFoldState(
            int tick,
            string currentDoc,
            Doc activeDoc,
            IReadOnlyDictionary<string, object> figmaKinds,
            IReadOnlyList<TreeNode> nodes,
            IReadOnlyDictionary<string, TreeNode> byId,
            IReadOnlyDictionary<string, List<TreeNode>> byUnity,
            string selectedNodeId,
            string selectedFieldPath,
            IReadOnlyList<Field> activeFields,
            object activeComponentsInfo,
            IReadOnlyList<string> activeComponentTypeAddrs,
            IReadOnlyList<PagerEntry> pagerItems,
            int pagerIndex,
            bool userBrowsingTarget,
            string activeTargetKey,
            string activeHostAssetPath,
            string focusTargetId,
            string focusPropertyPath,
            IReadOnlyDictionary<string, LeafFault> keyStates,
            string lastError)
        {
            Tick = tick;
            CurrentDoc = currentDoc;
            ActiveDoc = activeDoc;
            FigmaKinds = figmaKinds;
            Nodes = nodes;
            ById = byId;
            ByUnity = byUnity;
            SelectedNodeId = selectedNodeId;
            SelectedFieldPath = selectedFieldPath;
            ActiveFields = activeFields;
            ActiveComponentsInfo = activeComponentsInfo;
            ActiveComponentTypeAddrs = activeComponentTypeAddrs;
            PagerItems = pagerItems;
            PagerIndex = pagerIndex;
            UserBrowsingTarget = userBrowsingTarget;
            ActiveTargetKey = activeTargetKey;
            ActiveHostAssetPath = activeHostAssetPath;
            FocusTargetId = focusTargetId;
            FocusPropertyPath = focusPropertyPath;
            KeyStates = keyStates;
            LastError = lastError;
        }

        public TreeNode SelectedNode =>
            !string.IsNullOrEmpty(SelectedNodeId) && ById.TryGetValue(SelectedNodeId, out var n) ? n : null;

        public bool CanGenerate =>
            SelectedNode != null
            && string.IsNullOrEmpty(SelectedNode.unity)
            && SelectedNode.state != "paired"
            && SelectedNode.skip == null;

        public PagerEntry CurrentPagerItem =>
            PagerIndex >= 0 && PagerIndex < PagerItems.Count ? PagerItems[PagerIndex] : null;

        public TreeNode FindNode(string id) =>
            !string.IsNullOrEmpty(id) && ById.TryGetValue(id, out var n) ? n : null;

        public string FigmaKindOf(string path) =>
            path != null && FigmaKinds.TryGetValue(path, out var k) ? k.Str() ?? "any" : "any";

        internal EditorFoldState With(
            int tick,
            string currentDoc = null,
            bool setCurrentDoc = false,
            Doc activeDoc = null,
            bool setActiveDoc = false,
            IReadOnlyDictionary<string, object> figmaKinds = null,
            IReadOnlyList<TreeNode> nodes = null,
            IReadOnlyDictionary<string, TreeNode> byId = null,
            IReadOnlyDictionary<string, List<TreeNode>> byUnity = null,
            string selectedNodeId = null,
            bool setSelectedNodeId = false,
            string selectedFieldPath = null,
            bool setSelectedFieldPath = false,
            IReadOnlyList<Field> activeFields = null,
            object activeComponentsInfo = null,
            bool setActiveComponentsInfo = false,
            IReadOnlyList<string> activeComponentTypeAddrs = null,
            IReadOnlyList<PagerEntry> pagerItems = null,
            int? pagerIndex = null,
            bool? userBrowsingTarget = null,
            string activeTargetKey = null,
            bool setActiveTargetKey = false,
            string activeHostAssetPath = null,
            bool setActiveHostAssetPath = false,
            string focusTargetId = null,
            bool setFocusTargetId = false,
            string focusPropertyPath = null,
            bool setFocusPropertyPath = false,
            IReadOnlyDictionary<string, LeafFault> keyStates = null,
            string lastError = null,
            bool setLastError = false)
        {
            return new EditorFoldState(
                tick: tick,
                currentDoc: setCurrentDoc ? currentDoc : CurrentDoc,
                activeDoc: setActiveDoc ? activeDoc : ActiveDoc,
                figmaKinds: figmaKinds ?? FigmaKinds,
                nodes: nodes ?? Nodes,
                byId: byId ?? ById,
                byUnity: byUnity ?? ByUnity,
                selectedNodeId: setSelectedNodeId ? selectedNodeId : SelectedNodeId,
                selectedFieldPath: setSelectedFieldPath ? selectedFieldPath : SelectedFieldPath,
                activeFields: activeFields ?? ActiveFields,
                activeComponentsInfo: setActiveComponentsInfo ? activeComponentsInfo : ActiveComponentsInfo,
                activeComponentTypeAddrs: activeComponentTypeAddrs ?? ActiveComponentTypeAddrs,
                pagerItems: pagerItems ?? PagerItems,
                pagerIndex: pagerIndex ?? PagerIndex,
                userBrowsingTarget: userBrowsingTarget ?? UserBrowsingTarget,
                activeTargetKey: setActiveTargetKey ? activeTargetKey : ActiveTargetKey,
                activeHostAssetPath: setActiveHostAssetPath ? activeHostAssetPath : ActiveHostAssetPath,
                focusTargetId: setFocusTargetId ? focusTargetId : FocusTargetId,
                focusPropertyPath: setFocusPropertyPath ? focusPropertyPath : FocusPropertyPath,
                keyStates: keyStates ?? KeyStates,
                lastError: setLastError ? lastError : LastError);
        }
    }

    internal sealed class EditorLog : IReadOnlyList<EditorCmd>
    {
        public static readonly EditorLog Empty = new EditorLog(null, null, 0);

        readonly EditorLog previous;
        readonly EditorCmd last;

        EditorLog(EditorLog previous, EditorCmd last, int count)
        {
            this.previous = previous;
            this.last = last;
            Count = count;
        }

        public int Count { get; }

        public EditorCmd this[int tick]
        {
            get
            {
                if (tick < 0 || tick >= Count) throw new ArgumentOutOfRangeException(nameof(tick));
                return Prefix(tick + 1).last;
            }
        }

        public EditorLog Append(EditorCmd cmd)
        {
            if (cmd == null) throw new ArgumentNullException(nameof(cmd));
            return new EditorLog(this, cmd, Count + 1);
        }

        public EditorLog Prefix(int tick)
        {
            if (tick < 0 || tick > Count) throw new ArgumentOutOfRangeException(nameof(tick));
            var log = this;
            while (log.Count > tick) log = log.previous;
            return log;
        }

        public EditorFoldState Seek(int tick)
        {
            if (tick < 0 || tick > Count) throw new ArgumentOutOfRangeException(nameof(tick));
            var state = EditorFold.Init;
            var at = 0;
            foreach (var cmd in this)
            {
                if (at++ == tick) break;
                state = EditorFold.Step(state, cmd);
            }
            return state;
        }

        public (bool Ok, int FirstDivergentTick, EditorFoldState Final) Synctest()
        {
            var first = Trace(this);
            var second = Trace(this);
            var half = Count / 2;
            var resumed = Seek(half);
            var tick = 0;
            if (!EditorFold.Same(first[0], second[0])) return (false, 0, first[Count]);
            foreach (var cmd in this)
            {
                if (tick >= half) resumed = EditorFold.Step(resumed, cmd);
                tick++;
                if (!EditorFold.Same(first[tick], second[tick])) return (false, tick, first[Count]);
                if (tick > half && !EditorFold.Same(first[tick], resumed)) return (false, tick, first[Count]);
            }
            return (true, -1, first[Count]);
        }

        static EditorFoldState[] Trace(EditorLog log)
        {
            var states = new EditorFoldState[log.Count + 1];
            states[0] = EditorFold.Init;
            var tick = 0;
            foreach (var cmd in log)
            {
                states[tick + 1] = EditorFold.Step(states[tick], cmd);
                tick++;
            }
            return states;
        }

        public IEnumerator<EditorCmd> GetEnumerator()
        {
            var cmds = new EditorCmd[Count];
            for (var log = this; log.Count > 0; log = log.previous) cmds[log.Count - 1] = log.last;
            return ((IEnumerable<EditorCmd>)cmds).GetEnumerator();
        }

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }

    internal static class EditorFold
    {
        static readonly IReadOnlyDictionary<string, object> EmptyKinds =
            new ReadOnlyDictionary<string, object>(new Dictionary<string, object>());
        static readonly IReadOnlyList<TreeNode> EmptyNodes = Array.Empty<TreeNode>();
        static readonly IReadOnlyDictionary<string, TreeNode> EmptyById =
            new ReadOnlyDictionary<string, TreeNode>(new Dictionary<string, TreeNode>());
        static readonly IReadOnlyDictionary<string, List<TreeNode>> EmptyByUnity =
            new ReadOnlyDictionary<string, List<TreeNode>>(new Dictionary<string, List<TreeNode>>());
        static readonly IReadOnlyList<Field> EmptyFields = Array.Empty<Field>();
        static readonly IReadOnlyList<string> EmptyStrings = Array.Empty<string>();
        static readonly IReadOnlyList<PagerEntry> EmptyPager = Array.Empty<PagerEntry>();
        static readonly IReadOnlyDictionary<string, LeafFault> EmptyKeyFaults =
            new ReadOnlyDictionary<string, LeafFault>(new Dictionary<string, LeafFault>());

        public static readonly EditorFoldState Init = new EditorFoldState(
            tick: 0,
            currentDoc: null,
            activeDoc: null,
            figmaKinds: EmptyKinds,
            nodes: EmptyNodes,
            byId: EmptyById,
            byUnity: EmptyByUnity,
            selectedNodeId: null,
            selectedFieldPath: null,
            activeFields: EmptyFields,
            activeComponentsInfo: null,
            activeComponentTypeAddrs: EmptyStrings,
            pagerItems: EmptyPager,
            pagerIndex: 0,
            userBrowsingTarget: false,
            activeTargetKey: null,
            activeHostAssetPath: null,
            focusTargetId: null,
            focusPropertyPath: null,
            keyStates: EmptyKeyFaults,
            lastError: null);

        public static EditorFoldState Step(EditorFoldState s, EditorCmd cmd)
        {
            if (s == null) throw new ArgumentNullException(nameof(s));
            if (cmd == null) throw new ArgumentNullException(nameof(cmd));
            var nextTick = s.Tick + 1;

            switch (cmd.Kind)
            {
                case EditorCmdKind.DocOpened:
                    return ResetDoc(nextTick, cmd.DocPath, s.KeyStates);

                case EditorCmdKind.DocClosed:
                    return ResetDoc(nextTick, null, EmptyKeyFaults);

                case EditorCmdKind.StatusLoaded:
                    return s.With(
                        tick: nextTick,
                        activeDoc: cmd.Doc, setActiveDoc: true,
                        figmaKinds: CopyDict(cmd.FigmaKinds, EmptyKinds),
                        lastError: null, setLastError: true);

                case EditorCmdKind.TreeLoaded:
                {
                    var nodeList = CopyList(cmd.Nodes, EmptyNodes);
                    var byId = new Dictionary<string, TreeNode>(nodeList.Count);
                    var byUnity = new Dictionary<string, List<TreeNode>>();
                    foreach (var n in nodeList)
                    {
                        if (n == null || string.IsNullOrEmpty(n.id)) continue;
                        byId[n.id] = n;
                        if (n.unity == null) continue;
                        if (!byUnity.TryGetValue(n.unity, out var list))
                            byUnity[n.unity] = list = new List<TreeNode>();
                        list.Add(n);
                    }
                    var selExists = !string.IsNullOrEmpty(s.SelectedNodeId) && byId.ContainsKey(s.SelectedNodeId);
                    return s.With(
                        tick: nextTick,
                        nodes: nodeList,
                        byId: new ReadOnlyDictionary<string, TreeNode>(byId),
                        byUnity: new ReadOnlyDictionary<string, List<TreeNode>>(byUnity),
                        selectedNodeId: selExists ? s.SelectedNodeId : null, setSelectedNodeId: true,
                        selectedFieldPath: selExists ? s.SelectedFieldPath : null, setSelectedFieldPath: true,
                        activeFields: selExists ? s.ActiveFields : EmptyFields,
                        activeComponentsInfo: selExists ? s.ActiveComponentsInfo : null, setActiveComponentsInfo: true,
                        activeComponentTypeAddrs: selExists ? s.ActiveComponentTypeAddrs : EmptyStrings,
                        pagerItems: selExists ? s.PagerItems : EmptyPager,
                        pagerIndex: selExists ? s.PagerIndex : 0,
                        focusTargetId: selExists ? s.FocusTargetId : null, setFocusTargetId: true,
                        focusPropertyPath: selExists ? s.FocusPropertyPath : null, setFocusPropertyPath: true);
                }

                case EditorCmdKind.NodeSelected:
                {
                    if (string.IsNullOrEmpty(cmd.NodeId))
                    {
                        return s.With(
                            tick: nextTick,
                            selectedNodeId: null, setSelectedNodeId: true,
                            selectedFieldPath: null, setSelectedFieldPath: true,
                            activeFields: EmptyFields,
                            activeComponentsInfo: null, setActiveComponentsInfo: true,
                            activeComponentTypeAddrs: EmptyStrings,
                            pagerItems: EmptyPager,
                            pagerIndex: 0,
                            userBrowsingTarget: cmd.JumpRight ? false : s.UserBrowsingTarget,
                            activeTargetKey: null, setActiveTargetKey: true,
                            activeHostAssetPath: null, setActiveHostAssetPath: true,
                            focusTargetId: null, setFocusTargetId: true,
                            focusPropertyPath: null, setFocusPropertyPath: true);
                    }

                    var picked = s.FindNode(cmd.NodeId);
                    var jump = cmd.JumpRight;
                    return s.With(
                        tick: nextTick,
                        selectedNodeId: cmd.NodeId, setSelectedNodeId: true,
                        selectedFieldPath: null, setSelectedFieldPath: true,
                        activeFields: EmptyFields,
                        activeComponentsInfo: null, setActiveComponentsInfo: true,
                        activeComponentTypeAddrs: EmptyStrings,
                        pagerItems: EmptyPager,
                        pagerIndex: 0,
                        userBrowsingTarget: jump ? false : s.UserBrowsingTarget,
                        activeTargetKey: jump ? (picked != null ? picked.unity : null) : s.ActiveTargetKey, setActiveTargetKey: jump,
                        activeHostAssetPath: jump ? null : s.ActiveHostAssetPath, setActiveHostAssetPath: jump,
                        focusTargetId: null, setFocusTargetId: true,
                        focusPropertyPath: null, setFocusPropertyPath: true);
                }

                case EditorCmdKind.FieldsLoaded:
                {
                    if (cmd.NodeId != s.SelectedNodeId)
                        return s.With(tick: nextTick);

                    var fields = CopyList(cmd.Fields, EmptyFields);
                    var compTypes = CopyList(cmd.ComponentTypeAddrs, EmptyStrings);
                    var sel = s.SelectedNode;
                    var nextTarget = s.ActiveTargetKey;
                    var nextHost = s.ActiveHostAssetPath;
                    var setTarget = false;

                    if (!s.UserBrowsingTarget && (sel == null || sel.unity == null))
                    {
                        nextTarget = compTypes.Count > 0
                            ? (compTypes.FirstOrDefault(t => t != "type:224") ?? compTypes[0])
                            : null;
                        nextHost = null;
                        setTarget = true;
                    }

                    return s.With(
                        tick: nextTick,
                        activeFields: fields,
                        activeComponentsInfo: cmd.ComponentsInfo, setActiveComponentsInfo: true,
                        activeComponentTypeAddrs: compTypes,
                        activeTargetKey: nextTarget, setActiveTargetKey: setTarget,
                        activeHostAssetPath: nextHost, setActiveHostAssetPath: setTarget);
                }

                case EditorCmdKind.FieldSelected:
                {
                    var items = CopyList(cmd.PagerItems, EmptyPager);
                    if (items.Count == 0)
                    {
                        return s.With(
                            tick: nextTick,
                            selectedFieldPath: cmd.FieldPath, setSelectedFieldPath: true,
                            pagerItems: EmptyPager,
                            pagerIndex: 0,
                            focusTargetId: null, setFocusTargetId: true,
                            focusPropertyPath: null, setFocusPropertyPath: true);
                    }
                    var first = items[0];
                    return s.With(
                        tick: nextTick,
                        selectedFieldPath: cmd.FieldPath, setSelectedFieldPath: true,
                        pagerItems: items,
                        pagerIndex: 0,
                        userBrowsingTarget: false,
                        activeTargetKey: first.TargetKey, setActiveTargetKey: true,
                        activeHostAssetPath: null, setActiveHostAssetPath: true,
                        focusTargetId: first.TargetKey, setFocusTargetId: true,
                        focusPropertyPath: first.PropertyPath, setFocusPropertyPath: true);
                }

                case EditorCmdKind.PagerMoved:
                {
                    if (s.PagerItems.Count == 0)
                        return s.With(tick: nextTick);
                    var idx = Math.Max(0, Math.Min(s.PagerItems.Count - 1, cmd.PagerIndex));
                    var entry = s.PagerItems[idx];
                    return s.With(
                        tick: nextTick,
                        pagerIndex: idx,
                        userBrowsingTarget: false,
                        activeTargetKey: entry.TargetKey, setActiveTargetKey: true,
                        activeHostAssetPath: null, setActiveHostAssetPath: true,
                        focusTargetId: entry.TargetKey, setFocusTargetId: true,
                        focusPropertyPath: entry.PropertyPath, setFocusPropertyPath: true);
                }

                case EditorCmdKind.TargetBrowsed:
                    return s.With(
                        tick: nextTick,
                        userBrowsingTarget: true,
                        activeTargetKey: cmd.TargetKey, setActiveTargetKey: true,
                        activeHostAssetPath: cmd.HostAssetPath, setActiveHostAssetPath: true,
                        pagerItems: EmptyPager,
                        pagerIndex: 0,
                        focusTargetId: null, setFocusTargetId: true,
                        focusPropertyPath: null, setFocusPropertyPath: true);

                case EditorCmdKind.KeyFaultsUpdated:
                    return s.With(
                        tick: nextTick,
                        keyStates: CopyDict(cmd.KeyStates, EmptyKeyFaults));

                case EditorCmdKind.ErrorReported:
                    return s.With(tick: nextTick, lastError: cmd.Error, setLastError: true);

                case EditorCmdKind.ErrorCleared:
                    return s.With(tick: nextTick, lastError: null, setLastError: true);

                default:
                    throw new ArgumentOutOfRangeException(nameof(cmd.Kind));
            }
        }

        static EditorFoldState ResetDoc(
            int tick,
            string docPath,
            IReadOnlyDictionary<string, LeafFault> keyStates)
        {
            return new EditorFoldState(
                tick: tick,
                currentDoc: docPath,
                activeDoc: null,
                figmaKinds: EmptyKinds,
                nodes: EmptyNodes,
                byId: EmptyById,
                byUnity: EmptyByUnity,
                selectedNodeId: null,
                selectedFieldPath: null,
                activeFields: EmptyFields,
                activeComponentsInfo: null,
                activeComponentTypeAddrs: EmptyStrings,
                pagerItems: EmptyPager,
                pagerIndex: 0,
                userBrowsingTarget: false,
                activeTargetKey: null,
                activeHostAssetPath: null,
                focusTargetId: null,
                focusPropertyPath: null,
                keyStates: keyStates ?? EmptyKeyFaults,
                lastError: null);
        }

        static IReadOnlyList<T> CopyList<T>(IReadOnlyList<T> src, IReadOnlyList<T> empty)
        {
            if (src == null || src.Count == 0) return empty;
            var arr = new T[src.Count];
            for (var i = 0; i < src.Count; i++) arr[i] = src[i];
            return Array.AsReadOnly(arr);
        }

        static IReadOnlyDictionary<string, T> CopyDict<T>(IReadOnlyDictionary<string, T> src, IReadOnlyDictionary<string, T> empty)
        {
            if (src == null || src.Count == 0) return empty;
            var copy = new Dictionary<string, T>(src.Count, StringComparer.Ordinal);
            foreach (var kv in src) copy[kv.Key] = kv.Value;
            return new ReadOnlyDictionary<string, T>(copy);
        }

        public static bool Same(EditorFoldState a, EditorFoldState b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null) return false;
            return a.Tick == b.Tick
                && string.Equals(a.CurrentDoc, b.CurrentDoc, StringComparison.Ordinal)
                && string.Equals(a.ActiveDoc?.id, b.ActiveDoc?.id, StringComparison.Ordinal)
                && string.Equals(a.ActiveDoc?.name, b.ActiveDoc?.name, StringComparison.Ordinal)
                && string.Equals(a.SelectedNodeId, b.SelectedNodeId, StringComparison.Ordinal)
                && string.Equals(a.SelectedFieldPath, b.SelectedFieldPath, StringComparison.Ordinal)
                && a.PagerIndex == b.PagerIndex
                && a.UserBrowsingTarget == b.UserBrowsingTarget
                && string.Equals(a.ActiveTargetKey, b.ActiveTargetKey, StringComparison.Ordinal)
                && string.Equals(a.ActiveHostAssetPath, b.ActiveHostAssetPath, StringComparison.Ordinal)
                && string.Equals(a.FocusTargetId, b.FocusTargetId, StringComparison.Ordinal)
                && string.Equals(a.FocusPropertyPath, b.FocusPropertyPath, StringComparison.Ordinal)
                && string.Equals(a.LastError, b.LastError, StringComparison.Ordinal)
                && a.Nodes.Count == b.Nodes.Count
                && SameNodeIds(a.Nodes, b.Nodes)
                && a.ActiveFields.Count == b.ActiveFields.Count
                && SameFieldPaths(a.ActiveFields, b.ActiveFields)
                && SameStringList(a.ActiveComponentTypeAddrs, b.ActiveComponentTypeAddrs)
                && SamePager(a.PagerItems, b.PagerItems)
                && SameDict(a.KeyStates, b.KeyStates)
                && a.FigmaKinds.Count == b.FigmaKinds.Count;
        }

        static bool SameNodeIds(IReadOnlyList<TreeNode> a, IReadOnlyList<TreeNode> b)
        {
            for (var i = 0; i < a.Count; i++)
            {
                if (!string.Equals(a[i]?.id, b[i]?.id, StringComparison.Ordinal)
                    || !string.Equals(a[i]?.unity, b[i]?.unity, StringComparison.Ordinal))
                    return false;
            }
            return true;
        }

        static bool SameFieldPaths(IReadOnlyList<Field> a, IReadOnlyList<Field> b)
        {
            for (var i = 0; i < a.Count; i++)
                if (!string.Equals(a[i]?.path, b[i]?.path, StringComparison.Ordinal))
                    return false;
            return true;
        }

        static bool SameStringList(IReadOnlyList<string> a, IReadOnlyList<string> b)
        {
            if (a.Count != b.Count) return false;
            for (var i = 0; i < a.Count; i++)
                if (!string.Equals(a[i], b[i], StringComparison.Ordinal))
                    return false;
            return true;
        }

        static bool SamePager(IReadOnlyList<PagerEntry> a, IReadOnlyList<PagerEntry> b)
        {
            if (a.Count != b.Count) return false;
            for (var i = 0; i < a.Count; i++)
            {
                if (!string.Equals(a[i].TargetKey, b[i].TargetKey, StringComparison.Ordinal)
                    || !string.Equals(a[i].PropertyPath, b[i].PropertyPath, StringComparison.Ordinal)
                    || a[i].Writable != b[i].Writable)
                    return false;
            }
            return true;
        }

        static bool SameDict<T>(IReadOnlyDictionary<string, T> a, IReadOnlyDictionary<string, T> b)
        {
            if (a.Count != b.Count) return false;
            foreach (var kv in a)
                if (!b.TryGetValue(kv.Key, out var v) || !EqualityComparer<T>.Default.Equals(kv.Value, v))
                    return false;
            return true;
        }
    }
}

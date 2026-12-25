using System;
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

        EditorCmd(EditorCmdKind kind, string docPath = null, Doc doc = null, Dictionary<string, object> figmaKinds = null,
            IReadOnlyList<TreeNode> nodes = null, string nodeId = null, bool jumpRight = false, IReadOnlyList<Field> fields = null,
            object componentsInfo = null, IReadOnlyList<string> componentTypeAddrs = null, string fieldPath = null,
            IReadOnlyList<PagerEntry> pagerItems = null, int pagerIndex = 0, string targetKey = null,
            string hostAssetPath = null, IReadOnlyDictionary<string, LeafFault> keyStates = null, string error = null)
        {
            Kind = kind; DocPath = docPath; Doc = doc; FigmaKinds = figmaKinds; Nodes = nodes;
            NodeId = nodeId; JumpRight = jumpRight; Fields = fields; ComponentsInfo = componentsInfo;
            ComponentTypeAddrs = componentTypeAddrs; FieldPath = fieldPath; PagerItems = pagerItems;
            PagerIndex = pagerIndex; TargetKey = targetKey; HostAssetPath = hostAssetPath;
            KeyStates = keyStates; Error = error;
        }

        public static EditorCmd OpenDoc(string docPath) => new EditorCmd(EditorCmdKind.DocOpened, docPath: docPath);
        public static EditorCmd CloseDoc() => new EditorCmd(EditorCmdKind.DocClosed);
        public static EditorCmd LoadStatus(Doc doc, Dictionary<string, object> figmaKinds) => new EditorCmd(EditorCmdKind.StatusLoaded, doc: doc, figmaKinds: figmaKinds);
        public static EditorCmd LoadTree(IReadOnlyList<TreeNode> nodes) => new EditorCmd(EditorCmdKind.TreeLoaded, nodes: nodes);
        public static EditorCmd SelectNode(string nodeId, bool jumpRight) => new EditorCmd(EditorCmdKind.NodeSelected, nodeId: nodeId, jumpRight: jumpRight);
        public static EditorCmd LoadFields(string nodeId, IReadOnlyList<Field> fields, object componentsInfo, IReadOnlyList<string> componentTypeAddrs) =>
            new EditorCmd(EditorCmdKind.FieldsLoaded, nodeId: nodeId, fields: fields, componentsInfo: componentsInfo, componentTypeAddrs: componentTypeAddrs);
        public static EditorCmd SelectField(string nodeId, string fieldPath, IReadOnlyList<PagerEntry> pagerItems) =>
            new EditorCmd(EditorCmdKind.FieldSelected, nodeId: nodeId, fieldPath: fieldPath, pagerItems: pagerItems);
        public static EditorCmd MovePager(int index) => new EditorCmd(EditorCmdKind.PagerMoved, pagerIndex: index);
        public static EditorCmd BrowseTarget(string targetKey, string hostAssetPath) => new EditorCmd(EditorCmdKind.TargetBrowsed, targetKey: targetKey, hostAssetPath: hostAssetPath);
        public static EditorCmd UpdateKeyFaults(IReadOnlyDictionary<string, LeafFault> keyStates) => new EditorCmd(EditorCmdKind.KeyFaultsUpdated, keyStates: keyStates);
        public static EditorCmd ReportError(string error) => new EditorCmd(EditorCmdKind.ErrorReported, error: error);
        public static EditorCmd ClearError() => new EditorCmd(EditorCmdKind.ErrorCleared);
    }

    internal sealed class EditorFoldState
    {
        public int Tick { get; internal set; }
        public string CurrentDoc { get; internal set; }
        public Doc ActiveDoc { get; internal set; }
        public IReadOnlyDictionary<string, object> FigmaKinds { get; internal set; }
        public IReadOnlyList<TreeNode> Nodes { get; internal set; }
        public IReadOnlyDictionary<string, TreeNode> ById { get; internal set; }
        public IReadOnlyDictionary<string, List<TreeNode>> ByUnity { get; internal set; }
        public string SelectedNodeId { get; internal set; }
        public string SelectedFieldPath { get; internal set; }
        public IReadOnlyList<Field> ActiveFields { get; internal set; }
        public object ActiveComponentsInfo { get; internal set; }
        public IReadOnlyList<string> ActiveComponentTypeAddrs { get; internal set; }
        public IReadOnlyList<PagerEntry> PagerItems { get; internal set; }
        public int PagerIndex { get; internal set; }
        public bool UserBrowsingTarget { get; internal set; }
        public string ActiveTargetKey { get; internal set; }
        public string ActiveHostAssetPath { get; internal set; }
        public string FocusTargetId { get; internal set; }
        public string FocusPropertyPath { get; internal set; }
        public IReadOnlyDictionary<string, LeafFault> KeyStates { get; internal set; }
        public string LastError { get; internal set; }

        public EditorFoldState Clone() => (EditorFoldState)MemberwiseClone();

        public TreeNode SelectedNode =>
            !string.IsNullOrEmpty(SelectedNodeId) && ById.TryGetValue(SelectedNodeId, out var n) ? n : null;

        public bool CanGenerate =>
            SelectedNode != null && string.IsNullOrEmpty(SelectedNode.unity) && SelectedNode.state != "paired" && SelectedNode.skip == null && SelectedNode.pass == null;

        public PagerEntry CurrentPagerItem =>
            PagerIndex >= 0 && PagerIndex < PagerItems.Count ? PagerItems[PagerIndex] : null;

        public TreeNode FindNode(string id) =>
            !string.IsNullOrEmpty(id) && ById.TryGetValue(id, out var n) ? n : null;

        // Status contains fixed declarations only. Dynamic paths can also arrive
        // in a preview or sync before the selected layer's fields have loaded.
        public string FigmaKindOf(string path)
        {
            if (path == null) return "any";
            if (FigmaKinds.TryGetValue(path, out var k)) return k.Str() ?? "any";
            if (path.StartsWith("componentProperties.", StringComparison.Ordinal))
            {
                if (path.EndsWith(".value", StringComparison.Ordinal)) return "string";
                if (path.EndsWith(".fillPaints", StringComparison.Ordinal)) return "paints";
            }
            if (System.Text.RegularExpressions.Regex.IsMatch(path, @"^(fillPaints|strokePaints)\.[0-9]+$")) return "paints";
            if (System.Text.RegularExpressions.Regex.IsMatch(path, @"^effects\.[0-9]+$")) return "effects";
            return "any";
        }
    }

    internal static class EditorFold
    {
        static readonly IReadOnlyDictionary<string, object> EmptyKinds = new ReadOnlyDictionary<string, object>(new Dictionary<string, object>());
        static readonly IReadOnlyList<TreeNode> EmptyNodes = Array.Empty<TreeNode>();
        static readonly IReadOnlyDictionary<string, TreeNode> EmptyById = new ReadOnlyDictionary<string, TreeNode>(new Dictionary<string, TreeNode>());
        static readonly IReadOnlyDictionary<string, List<TreeNode>> EmptyByUnity = new ReadOnlyDictionary<string, List<TreeNode>>(new Dictionary<string, List<TreeNode>>());
        static readonly IReadOnlyList<Field> EmptyFields = Array.Empty<Field>();
        static readonly IReadOnlyList<string> EmptyStrings = Array.Empty<string>();
        static readonly IReadOnlyList<PagerEntry> EmptyPager = Array.Empty<PagerEntry>();
        static readonly IReadOnlyDictionary<string, LeafFault> EmptyKeyFaults = new ReadOnlyDictionary<string, LeafFault>(new Dictionary<string, LeafFault>());

        public static readonly EditorFoldState Init = ResetDoc(0, null, EmptyKeyFaults);

        public static EditorFoldState Step(EditorFoldState s, EditorCmd cmd)
        {
            if (s == null) throw new ArgumentNullException(nameof(s));
            if (cmd == null) throw new ArgumentNullException(nameof(cmd));
            var nextTick = s.Tick + 1;

            switch (cmd.Kind)
            {
                case EditorCmdKind.DocOpened:
                    return ResetDoc(nextTick, cmd.DocPath, EmptyKeyFaults);
                case EditorCmdKind.DocClosed:
                    return ResetDoc(nextTick, null, EmptyKeyFaults);
                case EditorCmdKind.StatusLoaded:
                {
                    var n = s.Clone();
                    n.Tick = nextTick; n.ActiveDoc = cmd.Doc; n.FigmaKinds = CopyDict(cmd.FigmaKinds, EmptyKinds); n.LastError = null;
                    return n;
                }
                case EditorCmdKind.TreeLoaded:
                {
                    var nodeList = CopyList(cmd.Nodes, EmptyNodes);
                    var byId = new Dictionary<string, TreeNode>(nodeList.Count);
                    var byUnity = new Dictionary<string, List<TreeNode>>();
                    foreach (var node in nodeList)
                    {
                        if (node == null || string.IsNullOrEmpty(node.id)) continue;
                        byId[node.id] = node;
                        if (node.unity == null) continue;
                        if (!byUnity.TryGetValue(node.unity, out var list))
                            byUnity[node.unity] = list = new List<TreeNode>();
                        list.Add(node);
                    }
                    var n = s.Clone();
                    n.Tick = nextTick;
                    n.Nodes = nodeList;
                    n.ById = new ReadOnlyDictionary<string, TreeNode>(byId);
                    n.ByUnity = new ReadOnlyDictionary<string, List<TreeNode>>(byUnity);
                    if (string.IsNullOrEmpty(s.SelectedNodeId) || !byId.ContainsKey(s.SelectedNodeId))
                    {
                        n.SelectedNodeId = null;
                        ClearSelectionFields(n);
                    }
                    return n;
                }
                case EditorCmdKind.NodeSelected:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    ClearSelectionFields(n);
                    if (string.IsNullOrEmpty(cmd.NodeId))
                    {
                        n.SelectedNodeId = null;
                        if (cmd.JumpRight || !s.UserBrowsingTarget)
                        {
                            n.UserBrowsingTarget = false;
                            n.ActiveTargetKey = null;
                            n.ActiveHostAssetPath = null;
                        }
                        return n;
                    }
                    n.SelectedNodeId = cmd.NodeId;
                    if (cmd.JumpRight)
                    {
                        n.UserBrowsingTarget = false;
                        n.ActiveTargetKey = s.FindNode(cmd.NodeId)?.unity;
                        n.ActiveHostAssetPath = null;
                    }
                    return n;
                }
                case EditorCmdKind.FieldsLoaded:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    if (cmd.NodeId != s.SelectedNodeId) return n;
                    n.ActiveFields = CopyList(cmd.Fields, EmptyFields);
                    n.ActiveComponentsInfo = cmd.ComponentsInfo;
                    n.ActiveComponentTypeAddrs = CopyList(cmd.ComponentTypeAddrs, EmptyStrings);
                    var sel = s.SelectedNode;
                    if (!s.UserBrowsingTarget && (sel == null || sel.unity == null))
                    {
                        var compUnity = n.ActiveComponentsInfo.At("unity").Str();
                        n.ActiveTargetKey = n.ActiveComponentTypeAddrs.Count > 0
                            ? (n.ActiveComponentTypeAddrs.FirstOrDefault(t => t != "type:224") ?? n.ActiveComponentTypeAddrs[0])
                            : (!string.IsNullOrEmpty(compUnity) ? compUnity : null);
                        n.ActiveHostAssetPath = null;
                    }
                    return n;
                }
                case EditorCmdKind.FieldSelected:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    n.SelectedFieldPath = cmd.FieldPath;
                    var items = CopyList(cmd.PagerItems, EmptyPager);
                    n.PagerItems = items;
                    n.PagerIndex = 0;
                    if (items.Count == 0)
                    {
                        n.FocusTargetId = null;
                        n.FocusPropertyPath = null;
                        return n;
                    }
                    var first = items[0];
                    n.UserBrowsingTarget = false;
                    n.ActiveTargetKey = first.TargetKey;
                    n.ActiveHostAssetPath = null;
                    n.FocusTargetId = first.TargetKey;
                    n.FocusPropertyPath = first.PropertyPath;
                    return n;
                }
                case EditorCmdKind.PagerMoved:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    if (s.PagerItems.Count == 0) return n;
                    var idx = Math.Max(0, Math.Min(s.PagerItems.Count - 1, cmd.PagerIndex));
                    var entry = s.PagerItems[idx];
                    n.PagerIndex = idx;
                    n.UserBrowsingTarget = false;
                    n.ActiveTargetKey = entry.TargetKey;
                    n.ActiveHostAssetPath = null;
                    n.FocusTargetId = entry.TargetKey;
                    n.FocusPropertyPath = entry.PropertyPath;
                    return n;
                }
                case EditorCmdKind.TargetBrowsed:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    n.UserBrowsingTarget = true;
                    n.ActiveTargetKey = cmd.TargetKey;
                    n.ActiveHostAssetPath = cmd.HostAssetPath;
                    n.PagerItems = EmptyPager;
                    n.PagerIndex = 0;
                    n.FocusTargetId = null;
                    n.FocusPropertyPath = null;
                    return n;
                }
                case EditorCmdKind.KeyFaultsUpdated:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    n.KeyStates = CopyDict(cmd.KeyStates, EmptyKeyFaults);
                    return n;
                }
                case EditorCmdKind.ErrorReported:
                case EditorCmdKind.ErrorCleared:
                {
                    var n = s.Clone();
                    n.Tick = nextTick;
                    n.LastError = cmd.Kind == EditorCmdKind.ErrorReported ? cmd.Error : null;
                    return n;
                }
                default:
                    throw new ArgumentOutOfRangeException(nameof(cmd.Kind));
            }
        }

        static void ClearSelectionFields(EditorFoldState n)
        {
            n.SelectedFieldPath = null;
            n.ActiveFields = EmptyFields;
            n.ActiveComponentsInfo = null;
            n.ActiveComponentTypeAddrs = EmptyStrings;
            n.PagerItems = EmptyPager;
            n.PagerIndex = 0;
            n.FocusTargetId = null;
            n.FocusPropertyPath = null;
        }

        static EditorFoldState ResetDoc(int tick, string docPath, IReadOnlyDictionary<string, LeafFault> keyStates) =>
            new EditorFoldState
            {
                Tick = tick,
                CurrentDoc = docPath,
                ActiveDoc = null,
                FigmaKinds = EmptyKinds,
                Nodes = EmptyNodes,
                ById = EmptyById,
                ByUnity = EmptyByUnity,
                SelectedNodeId = null,
                SelectedFieldPath = null,
                ActiveFields = EmptyFields,
                ActiveComponentsInfo = null,
                ActiveComponentTypeAddrs = EmptyStrings,
                PagerItems = EmptyPager,
                PagerIndex = 0,
                UserBrowsingTarget = false,
                ActiveTargetKey = null,
                ActiveHostAssetPath = null,
                FocusTargetId = null,
                FocusPropertyPath = null,
                KeyStates = keyStates ?? EmptyKeyFaults,
                LastError = null,
            };

        static IReadOnlyList<T> CopyList<T>(IReadOnlyList<T> src, IReadOnlyList<T> empty) =>
            src == null || src.Count == 0 ? empty : Array.AsReadOnly(src.ToArray());

        static IReadOnlyDictionary<string, T> CopyDict<T>(IReadOnlyDictionary<string, T> src, IReadOnlyDictionary<string, T> empty) =>
            src == null || src.Count == 0 ? empty : new ReadOnlyDictionary<string, T>(new Dictionary<string, T>(src, StringComparer.Ordinal));
    }
}

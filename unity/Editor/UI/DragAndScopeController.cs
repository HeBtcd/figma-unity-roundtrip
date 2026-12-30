using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed class DragAndScopeController
    {
        public enum PayloadKind { Node, Leaf }
        public enum Verdict { None, Reject, Pair }

        public struct DropTarget
        {
            public Object obj;
            public string gid;
            public string assetGid;
            public string typeAddr;
            public Type typeHint;
            public string prop;

            public static DropTarget AtObject(Object o, string hostAssetPath, UnityTargetPane tp = null)
            {
                var t = new DropTarget { obj = o };
                if (o == null) return t;
                t.gid = tp != null
                    ? tp.CachedGidOf(o)
                    : (!string.IsNullOrEmpty(hostAssetPath) ? (Apply.GidInAsset(o, hostAssetPath) ?? Apply.Gid(o)) : Apply.Gid(o));
                if (PrefabGuid(t.gid) != null || EditorUtility.IsPersistent(o))
                {
                    t.assetGid = t.gid;
                    return t;
                }
                if (!string.IsNullOrEmpty(hostAssetPath))
                {
                    t.assetGid = t.gid;
                    return t;
                }
                var go = o as GameObject ?? (o as Component)?.gameObject;
                if (go != null && PrefabUtility.IsPartOfPrefabInstance(go))
                    t.assetGid = Apply.Gid(PrefabUtility.GetCorrespondingObjectFromSource(PrefabUtility.GetOutermostPrefabInstanceRoot(go)));
                return t;
            }

            public static DropTarget AtType(string addr, Type typeHint = null) => new DropTarget { typeAddr = addr, typeHint = typeHint };

            public static DropTarget AtProp(string gidOrType, string path)
            {
                if (gidOrType != null && gidOrType.StartsWith("type:", StringComparison.Ordinal))
                    return new DropTarget { typeAddr = gidOrType, prop = path };
                return new DropTarget { gid = gidOrType, prop = path };
            }
        }

        readonly VisualElement root;
        readonly Func<string, TreeNode> nodeLookup;
        readonly Func<IReadOnlyList<TreeNode>> allNodes;
        readonly Func<string, string> figmaKindOf;
        readonly Func<UnityTargetPane> targetPane;
        readonly Func<UnityInspectorPane> inspectorPane;
        readonly Func<Workspace> workspace;

        readonly Dictionary<string, bool?> ephemeralAccepts = new Dictionary<string, bool?>(StringComparer.Ordinal);
        readonly Dictionary<string, bool> ephemeralRefs = new Dictionary<string, bool>(StringComparer.Ordinal);
        readonly Dictionary<string, Object> dragResolved = new Dictionary<string, Object>(StringComparer.Ordinal);
        readonly Dictionary<(string key, string target), string> dragAddresses = new Dictionary<(string, string), string>();
        string activeDragSessionKey;
        VisualElement scopeVeil;

        public string ScopePendingNodeId { get; private set; }

        public event Action<string> LitKeyChanged;
        internal Action<TreeNode,string,string,string,Vector2> BindProperty;
        public event Action<List<object>> PairWriteRequested;
        public event Action<TreeNode, string, string> AddComponentTypeRequested;

        public DragAndScopeController(
            VisualElement root,
            Func<string, TreeNode> nodeLookup,
            Func<IReadOnlyList<TreeNode>> allNodes,
            Func<string, string> figmaKindOf,
            Func<UnityTargetPane> targetPane,
            Func<UnityInspectorPane> inspectorPane,
            Func<Workspace> workspace)
        {
            this.root = root;
            this.nodeLookup = nodeLookup;
            this.allNodes = allNodes;
            this.figmaKindOf = figmaKindOf;
            this.targetPane = targetPane;
            this.inspectorPane = inspectorPane;
            this.workspace = workspace;

            root.RegisterCallback<DragUpdatedEvent>(OnWindowDragUpdated, TrickleDown.TrickleDown);
            root.RegisterCallback<DragPerformEvent>(OnWindowDragPerform, TrickleDown.TrickleDown);
            root.RegisterCallback<DragExitedEvent>(_ => ClearDragFeedback(), TrickleDown.TrickleDown);
        }

        public void WireDropSurfaces(UnityTargetPane tp, UnityInspectorPane ip)
        {
            tp.Root.RegisterCallback<DragUpdatedEvent>(e => HandleTargetPaneDrag(e.target as VisualElement, e.mousePosition, e, false));
            tp.Root.RegisterCallback<DragPerformEvent>(e => HandleTargetPaneDrag(e.target as VisualElement, e.mousePosition, e, true));
            ip.Root.RegisterCallback<DragUpdatedEvent>(e => HandleInspectorDrag(e.target as VisualElement, e.mousePosition, e, false));
            ip.Root.RegisterCallback<DragPerformEvent>(e => HandleInspectorDrag(e.target as VisualElement, e.mousePosition, e, true));
        }

        public void CloseScope()
        {
            scopeVeil?.RemoveFromHierarchy();
            scopeVeil = null;
            ScopePendingNodeId = null;
            LitKeyChanged?.Invoke(null);
        }

        void OnWindowDragUpdated(DragUpdatedEvent e)
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            var leaf = DragAndDrop.GetGenericData(FigmaDragHelper.LeafDrag) as string[];
            var tp = targetPane();
            var ip = inspectorPane();
            var ws = workspace();

            string sessionKey;
            if (leaf != null && leaf.Length >= 3)
                sessionKey = $"L:{leaf[1]}:{leaf[2]}:{tp?.TargetVersion ?? 0}:{ip?.InspectorVersion ?? 0}:{ws?.WorkspaceVersion ?? 0}";
            else if (node != null && node.Length >= 2)
                sessionKey = $"N:{node[1]}:{tp?.TargetVersion ?? 0}:{ip?.InspectorVersion ?? 0}:{ws?.WorkspaceVersion ?? 0}";
            else
                sessionKey = null;

            if (string.Equals(sessionKey, activeDragSessionKey, StringComparison.Ordinal))
                return;

            if (activeDragSessionKey != null) ClearDragFeedback();
            if (sessionKey == null) return;
            activeDragSessionKey = sessionKey;
            LightDrops(node, leaf, tp, ip, ws);
        }

        void OnWindowDragPerform(DragPerformEvent e) => ClearDragFeedback();

        void ClearDragFeedback()
        {
            activeDragSessionKey = null;
            ephemeralAccepts.Clear();
            ephemeralRefs.Clear();
            dragResolved.Clear();
            dragAddresses.Clear();
            var tp = targetPane();
            if (tp != null)
            {
                foreach (var row in tp.HierarchyRows()) { row.RemoveFromClassList("f2u-droplit"); row.RemoveFromClassList("f2u-dropdim"); }
                foreach (var row in tp.TypeRows()) { row.RemoveFromClassList("f2u-droplit"); row.RemoveFromClassList("f2u-dropdim"); }
            }
            var ip = inspectorPane();
            if (ip != null)
            {
                foreach (var pf in ip.PropertyFields())
                {
                    pf.parent.RemoveFromClassList("f2u-droplit");
                    pf.parent.RemoveFromClassList("f2u-dropdim");
                }
            }
        }

        void LightDrops(string[] node, string[] leaf, UnityTargetPane tp, UnityInspectorPane ip, Workspace ws)
        {
            var active = node != null || leaf != null;
            var n = active ? nodeLookup((leaf ?? node)[1]) : null;
            var wt = n != null ? EditorState.CurrentWriteTarget(ws, out _) : null;

            if (tp != null)
            {
                foreach (var row in tp.HierarchyRows())
                {
                    var ok = false;
                    if (wt != null && node != null && n != null && row.userData is GameObject go && go != null)
                    {
                        var t = DropTarget.AtObject(go, tp.HostAssetPath, tp);
                        ok = Judge(PayloadKind.Node, n, null, t) == Verdict.Pair
                            && HasFreshScope(n, t, "", "", ws, wt);
                    }
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
                foreach (var row in tp.TypeRows())
                {
                    var ok = false;
                    if (wt != null && node != null && n != null)
                    {
                        if (row.userData is TypeEntry te)
                        {
                            ok = te.type != typeof(GameObject) && !string.Equals(te.addr, "type:1", StringComparison.Ordinal);
                        }
                        else if (row.userData is string addr && !string.IsNullOrEmpty(addr))
                        {
                            ok = Judge(PayloadKind.Node, n, null, DropTarget.AtType(addr)) == Verdict.Pair;
                        }
                    }
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
            }

            if (ip != null)
            {
                foreach (var pf in ip.PropertyFields())
                {
                    var ok = false;
                    if (wt != null && n != null && pf.userData is string idOrType)
                    {
                        var t = DropTarget.AtProp(idOrType, pf.bindingPath);
                        ok = Judge(leaf != null ? PayloadKind.Leaf : PayloadKind.Node, n, leaf, t) == Verdict.Pair
                            && HasFreshScope(n, t, leaf != null ? leaf[2] : "", pf.bindingPath, ws, wt);
                    }
                    var row = pf.parent;
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
            }
        }

        void HandleTargetPaneDrag(VisualElement hit, Vector2 mousePos, EventBase ev, bool perform)
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            if (node == null) return;
            var n = nodeLookup(node[1]);
            if (n == null) return;

            var tp = targetPane();
            var hRow = FindAncestorWithClass(hit, "f2u-urow");
            if (hRow != null && hRow.userData is GameObject go)
            {
                var t = DropTarget.AtObject(go, tp.HostAssetPath, tp);
                ApplyDropVerdict(PayloadKind.Node, n, null, t, mousePos, ev, perform);
                return;
            }

            var tRow = FindAncestorWithClass(hit, "f2u-trow");
            if (tRow != null)
            {
                if (tRow.userData is TypeEntry te)
                {
                    if (te.type == typeof(GameObject) || string.Equals(te.addr, "type:1", StringComparison.Ordinal))
                    {
                        DragAndDrop.visualMode = DragAndDropVisualMode.Rejected;
                        ev.StopPropagation();
                        return;
                    }
                    var addr = perform ? UnityTypeCatalog.ResolveAddr(te) : (te.addr ?? "type:pending");
                    if (string.IsNullOrEmpty(addr))
                    {
                        DragAndDrop.visualMode = DragAndDropVisualMode.Rejected;
                        ev.StopPropagation();
                        return;
                    }
                    ApplyDropVerdict(PayloadKind.Node, n, null, DropTarget.AtType(addr, te.type), mousePos, ev, perform);
                    return;
                }
                if (tRow.userData is string addrStr && !string.IsNullOrEmpty(addrStr))
                {
                    var t = DropTarget.AtType(addrStr);
                    ApplyDropVerdict(PayloadKind.Node, n, null, t, mousePos, ev, perform);
                }
            }
        }

        void HandleInspectorDrag(VisualElement hit, Vector2 mousePos, EventBase ev, bool perform)
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            var leaf = DragAndDrop.GetGenericData(FigmaDragHelper.LeafDrag) as string[];
            if (node == null && leaf == null) return;

            var n = nodeLookup((leaf ?? node)[1]);
            if (n == null) { DragAndDrop.visualMode = DragAndDropVisualMode.Rejected; ev.StopPropagation(); return; }

            var (idOrType, propPath) = PropertyAt(hit);
            if (idOrType == null)
            {
                DragAndDrop.visualMode = DragAndDropVisualMode.Rejected;
                ev.StopPropagation();
                return;
            }

            var ip = inspectorPane();
            var lockReason = ip?.GetLockReason(idOrType, propPath);
            if (!string.IsNullOrEmpty(lockReason))
            {
                DragAndDrop.visualMode = DragAndDropVisualMode.Rejected;
                ev.StopPropagation();
                if (perform) Debug.LogWarning($"Figma Unity Roundtrip: cannot bind '{propPath}' — locked by {lockReason}");
                return;
            }

            var t = DropTarget.AtProp(idOrType, propPath);
            ApplyDropVerdict(leaf != null ? PayloadKind.Leaf : PayloadKind.Node, n, leaf, t, mousePos, ev, perform);
        }

        void ApplyDropVerdict(PayloadKind p, TreeNode n, string[] leaf, DropTarget t, Vector2 at, EventBase ev, bool perform)
        {
            var v = Judge(p, n, leaf, t);
            if (v != Verdict.Pair)
            {
                DragAndDrop.visualMode = v == Verdict.Reject ? DragAndDropVisualMode.Rejected : DragAndDropVisualMode.None;
                ev.StopPropagation();
                return;
            }
            DragAndDrop.visualMode = DragAndDropVisualMode.Link;
            ev.StopPropagation();
            if (!perform) return;

            DragAndDrop.AcceptDrag();
            ClearDragFeedback();

            if (t.typeAddr != null && t.prop == null)
            {
                var addr = t.typeAddr == "type:pending" && t.typeHint != null
                    ? UnityTypeCatalog.ResolveAddr(t.typeHint)
                    : t.typeAddr;
                if (string.IsNullOrEmpty(addr)) return;
                ChooseScope(n, at, key => AddComponentTypeRequested?.Invoke(n, key, addr));
                return;
            }

            if (t.prop != null)
            {
                if (leaf != null && BindProperty != null)
                {
                    BindProperty(n,leaf[2],t.typeAddr ?? t.gid,t.prop,at);
                    return;
                }
                ChooseScope(n, at, key =>
                {
                    var targetAddr = ResolvePropertyAddress(n, key, t.typeAddr ?? t.gid);
                    if (targetAddr == null) return;
                    var field = leaf != null ? leaf[2] : "";
                    PairWriteRequested?.Invoke(new List<object> { key, field, targetAddr, t.prop });
                }, LegalScopes(n, t));
                return;
            }

            if (t.obj != null)
            {
                ChooseScope(n, at, key =>
                {
                    var i = n.names.IndexOf(key);
                    var own = i >= 0 && i < n.scopes.Count && TreeScope.Own(n.scopes[i]);
                    PairWriteRequested?.Invoke(new List<object> { key, "", own ? t.gid : t.assetGid, "" });
                }, LegalScopes(n, t));
            }
        }

        Object ResolveCached(string gid)
        {
            if (string.IsNullOrEmpty(gid)) return null;
            if (!dragResolved.TryGetValue(gid, out var obj))
                dragResolved[gid] = obj = ResolvePropertyObject(gid);
            return obj;
        }

        static Object ResolvePropertyObject(string gid)
        {
            var obj = Apply.Resolve(gid);
            // Nested prefab members may be addressed by their folded file ID.
            if (!obj && PrefabGuid(gid) != null) Apply.ResolveAll(new[] { gid }).TryGetValue(gid, out obj);
            return obj;
        }

        internal static bool ShouldCollapseToTypeAddr(TreeNode n, string key, string gid)
        {
            if (n == null || string.IsNullOrEmpty(key) || string.IsNullOrEmpty(gid)) return false;
            if (gid.StartsWith("type:", StringComparison.Ordinal)) return false;
            var i = n.names != null ? n.names.IndexOf(key) : -1;
            var scope = i >= 0 && n.scopes != null && i < n.scopes.Count ? n.scopes[i] : null;
            if (string.Equals(scope, "type", StringComparison.Ordinal)) return true;
            if (TreeScope.Defines(n, key)) return false;
            if (string.Equals(scope, "component", StringComparison.Ordinal)
                && gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal)
                && GlobalObjectId.TryParse(gid, out var parsed))
            {
                var path = AssetDatabase.GUIDToAssetPath(parsed.assetGUID);
                if (!string.IsNullOrEmpty(path) && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                {
                    var genDir = (RoundtripSettings.Generated ?? "").Replace('\\', '/').TrimEnd('/');
                    if (string.IsNullOrEmpty(genDir) || !path.StartsWith(genDir + "/", StringComparison.OrdinalIgnoreCase))
                        return false;
                }
            }
            return true;
        }

        public Func<int, bool> PropertyScopes(TreeNode n, string targetKey) =>
            i => ResolvePropertyAddress(n, n.names[i], targetKey) != null;

        // Quick bind, constants, and drag must name the same serialized member.
        // Cache by identity only for the duration of the current drag.
        public string ResolvePropertyAddress(TreeNode n, string key, string targetKey)
        {
            if (n == null || string.IsNullOrEmpty(key) || string.IsNullOrEmpty(targetKey)) return null;
            if (targetKey.StartsWith("type:", StringComparison.Ordinal)) return targetKey;
            if (activeDragSessionKey == null) return PropertyAddress(n, key, targetKey, ResolvePropertyObject);
            if (!dragAddresses.TryGetValue((key, targetKey), out var address))
                dragAddresses[(key, targetKey)] = address = PropertyAddress(n, key, targetKey, ResolveCached);
            return address;
        }

        bool UsesTemplate(TreeNode n, int i, GameObject root)
        {
            var w = workspace();
            var gid = Apply.Gid(root);
            if (w == null || string.IsNullOrEmpty(gid)) return false;
            bool Mapped(string key)
            {
                var row = new List<object> { key, "", gid, "" };
                return w.Tables().Any(t => w.IsEffectiveRow(t, row))
                    || w.GeneratedBindings().Any(group => group.Any(r => r is List<object> p && p.SequenceEqual(row)));
            }
            // An all-variants property can apply through each variant's root.
            if (i < n.scopeLabels.Count && n.scopeLabels[i].kind == "set")
                return n.names.Where((_, j) => j < n.scopeLabels.Count && n.scopeLabels[j].kind == "variant").Any(Mapped);
            return Mapped(n.names[i]);
        }

        string PropertyAddress(TreeNode n, string key, string targetKey, Func<string, Object> resolve)
        {
            var i = n.names.IndexOf(key);
            if (i < 0) return null;
            var prefab = PrefabGuid(targetKey);
            var external = ExternalPrefab(n, prefab);
            if (TreeScope.OwnAt(n, i)) return external ? null : targetKey;

            var target = resolve(targetKey);
            if (target == null) return null;
            var go = target as GameObject ?? (target as Component)?.gameObject;
            if (go && n.role == "instance")
            {
                // Before generation the inspector displays the template itself.
                // After generation it can display a copy nested in a host prefab.
                var owner = resolve(n.unity) as GameObject;
                var placed = owner && PrefabUtility.IsAnyPrefabInstanceRoot(owner) && go.transform.IsChildOf(owner.transform);
                if (placed || external)
                {
                    var root = placed ? PrefabUtility.GetCorrespondingObjectFromSource(owner) : go.transform.root.gameObject;
                    if (!root) return null;
                    if (TreeScope.At(n, i) == "component")
                    {
                        if (!UsesTemplate(n, i, root)) return null;
                        return placed ? Apply.Gid(PrefabUtility.GetCorrespondingObjectFromSourceAtPath(target, AssetDatabase.GetAssetPath(root))) : targetKey;
                    }
                    // A type rule is evaluated on the layer root. It cannot
                    // address a component selected on a child of the template.
                    if (go != (placed ? owner : root)) return null;
                }
            }
            return ShouldCollapseToTypeAddr(n, key, targetKey) ? Apply.TypeAddr(target) : targetKey;
        }

        Verdict Judge(PayloadKind p, TreeNode n, string[] leaf, DropTarget t)
        {
            if (t.prop != null)
            {
                var ip = inspectorPane();
                if (!string.IsNullOrEmpty(ip?.GetLockReason(t.gid ?? t.typeAddr, t.prop)))
                    return Verdict.Reject;
                if (!AnyLegal(n, t)) return Verdict.Reject;
                var obj = !string.IsNullOrEmpty(t.typeAddr) ? ResolveEphemeralForAccepts(t.typeAddr) : ResolveCached(t.gid);
                if (p == PayloadKind.Leaf)
                    return Accepts(leaf[2], t.gid ?? t.typeAddr, obj, t.prop) == true ? Verdict.Pair : Verdict.Reject;
                return IsReference(t.gid ?? t.typeAddr, obj, t.prop) ? Verdict.Pair : Verdict.Reject;
            }
            if (t.typeAddr != null)
                return p == PayloadKind.Node && t.typeAddr != "type:1" ? Verdict.Pair : Verdict.Reject;
            if (t.obj != null)
            {
                if (p == PayloadKind.Leaf) return Verdict.Reject;
                return Apply.Named(t.gid) && AnyLegal(n, t) ? Verdict.Pair : Verdict.Reject;
            }
            return Verdict.None;
        }

        Object ResolveEphemeralForAccepts(string typeAddr)
        {
            var tp = targetPane();
            return tp != null ? tp.JumpToTypeQuietCheck(typeAddr) : null;
        }

        bool? Accepts(string figmaPath, string targetKey, Object obj, string propPath)
        {
            if (obj == null) return false;
            var cacheKey = figmaPath + "|" + targetKey + "|" + propPath;
            if (!ephemeralAccepts.TryGetValue(cacheKey, out var ok))
                ephemeralAccepts[cacheKey] = ok = Land.Accepts(string.IsNullOrEmpty(figmaPath) ? null : figmaKindOf(figmaPath), obj, propPath);
            return ok;
        }

        bool IsReference(string targetKey, Object o, string path)
        {
            if (o == null || string.IsNullOrEmpty(path)) return false;
            var key = (targetKey ?? "") + "|" + path;
            if (ephemeralRefs.TryGetValue(key, out var hit)) return hit;
            using var so = new SerializedObject(o);
            var isRef = so.FindProperty(path)?.propertyType == SerializedPropertyType.ObjectReference;
            ephemeralRefs[key] = isRef;
            return isRef;
        }

        static (string idOrType, string path) PropertyAt(VisualElement e)
        {
            string part = null;
            for (var x = e; x != null; x = x.parent)
            {
                if (part == null && x is BaseField<float> f && x.parent?.parent != null && x.parent.parent.GetType().Name.StartsWith("Vector", StringComparison.Ordinal))
                    part = f.label?.ToLowerInvariant();
                if (x is PropertyField pf && pf.userData is string idOrType)
                    return (idOrType, part != null && part.Length == 1 && "xyzw".Contains(part) ? pf.bindingPath + "." + part : pf.bindingPath);
            }
            return (null, null);
        }

        static VisualElement FindAncestorWithClass(VisualElement el, string cls)
        {
            for (var x = el; x != null; x = x.parent)
                if (x.ClassListContains(cls)) return x;
            return null;
        }

        public void ChooseScope(TreeNode n, Vector2 at, Action<string> write, Func<int, bool> legal = null,
            int selectedCount = 0, Action applySelected = null)
        {
            if (n == null || n.names.Count == 0) return;
            var levels = Enumerable.Range(0, n.names.Count).Where(i => legal == null || legal(i)).ToList();
            if ((n.type == "SYMBOL" || n.type == "COMPONENT") && levels.Any(i => i < n.scopes.Count && n.scopes[i] == "component"))
                levels.RemoveAll(i => i >= n.scopes.Count || TreeScope.Own(n.scopes[i]));
            if (levels.Count == 0) return;

            CloseScope();
            ScopePendingNodeId = n.id;

            var veil = new VisualElement { focusable = true };
            veil.AddToClassList("f2u-veil");
            veil.RegisterCallback<PointerDownEvent>(e => { if (e.target == veil) CloseScope(); });
            veil.RegisterCallback<DetachFromPanelEvent>(_ => { if (scopeVeil == veil) CloseScope(); });

            var box = new VisualElement { name = "f2u-scope-box" };
            box.AddToClassList("f2u-scopes");
            box.style.flexDirection = FlexDirection.Column;
            veil.Add(box);

            var local = root.WorldToLocal(at);
            box.style.left = local.x;
            box.style.top = local.y;
            box.RegisterCallback<GeometryChangedEvent>(_ =>
            {
                var r = root.contentRect;
                if (float.IsNaN(r.width) || float.IsNaN(box.layout.width)) return;
                box.style.left = Mathf.Clamp(local.x, r.xMin, Mathf.Max(r.xMin, r.xMax - box.layout.width));
                box.style.top = Mathf.Clamp(local.y, r.yMin, Mathf.Max(r.yMin, r.yMax - box.layout.height));
            });

            var nodes = allNodes();
            if (selectedCount > 1 && applySelected != null)
            {
                var selected = new Button(() => { CloseScope(); applySelected(); })
                {
                    text = $"Selected layers ({selectedCount})",
                    tooltip = "Add to these layers only. Other instances keep their existing rules.",
                };
                selected.AddToClassList("f2u-scope");
                selected.style.height = 25;
                selected.style.unityTextAlign = TextAnchor.MiddleLeft;
                box.Add(selected);
            }
            var order = levels
                .Select(i => (
                    key: n.names[i],
                    index: i,
                    component: i < n.scopes.Count && n.scopes[i] == "component",
                    type: i < n.scopes.Count && n.scopes[i] == "type",
                    count: nodes.Count(x => x.names.Contains(n.names[i]))))
                .OrderBy(c => c.count)
                .ToList();

            foreach (var c in order)
            {
                var key = c.key;
                var info = c.index < n.scopeLabels.Count ? n.scopeLabels[c.index] : default;
                var caption = c.type ? "All " + key.ToLowerInvariant() + " layers" :
                    !c.component ? "This layer" :
                    info.kind == "set" ? "All variants" :
                    info.kind == "variant" ? "This variant" : "This component";
                var subject = c.component ? (string.IsNullOrEmpty(info.label) ? ComponentOf(nodes, key) : info.label) : null;
                var chip = new Button(() => { CloseScope(); write(key); })
                {
                    name = "f2u-scope-" + (c.component ? "comp" : c.type ? "type" : "own") + "-" + key,
                    tooltip = (subject ?? (c.type ? NativeUi.OptionLabel(key) : n.name)) + "\n" + c.count +
                        (c.count == 1 ? " matching layer in this document" : " matching layers in this document"),
                };
                chip.AddToClassList("f2u-scope");
                chip.Add(NativeUi.Icon(c.component ? "Prefab Icon" : c.type ? "FilterByType" : "GameObject Icon"));
                var title = new Label(caption);
                title.style.minWidth = 108;
                title.style.unityTextAlign = TextAnchor.MiddleLeft;
                chip.Add(title);
                var detail = new Label(subject ?? "");
                detail.style.flexGrow = 1;
                detail.style.flexShrink = 1;
                detail.style.maxWidth = 220;
                detail.style.overflow = Overflow.Hidden;
                detail.style.textOverflow = TextOverflow.Ellipsis;
                detail.style.unityTextAlign = TextAnchor.MiddleLeft;
                chip.Add(detail);
                var linked = nodes.Count(x => !string.IsNullOrEmpty(x.unity) && x.names.Contains(key));
                if (linked > 0 && linked < c.count)
                {
                    var status = new Label($"{linked} linked");
                    status.AddToClassList("f2u-muted");
                    chip.Add(status);
                }
                var count = new Label(c.count.ToString());
                count.tooltip = $"{linked} linked to Unity out of {c.count} matching layers in this document";
                count.style.minWidth = 36;
                count.style.unityTextAlign = TextAnchor.MiddleRight;
                chip.Add(count);
                chip.style.justifyContent = Justify.FlexStart;
                chip.style.height = 25;
                chip.RegisterCallback<PointerEnterEvent>(_ => LitKeyChanged?.Invoke(key));
                chip.RegisterCallback<PointerLeaveEvent>(_ => LitKeyChanged?.Invoke(null));
                box.Add(chip);
            }

            veil.RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.Escape) { CloseScope(); e.StopPropagation(); }
            });

            root.Add(veil);
            scopeVeil = veil;
            veil.Focus();
        }

        static bool ExternalPrefab(TreeNode n, string prefab) => prefab != null && n?.role != null
            && (n.unity == null || !n.unity.StartsWith("GlobalObjectId_V1-1-" + prefab + "-", StringComparison.Ordinal));

        public Func<int, bool> LegalScopes(TreeNode n, DropTarget t)
        {
            if (t.prop != null) return PropertyScopes(n, t.typeAddr ?? t.gid);
            var prefab = PrefabGuid(t.assetGid ?? t.gid);
            var restrict = ExternalPrefab(n, prefab);
            return i =>
            {
                var own = i < n.scopes.Count && TreeScope.Own(n.scopes[i]);
                if (restrict && own) return false;
                if (!own && t.assetGid == null) return false;
                if (prefab != null && !own && (TreeScope.At(n, i) == "type"
                    || (i < n.scopeLabels.Count && n.scopeLabels[i].kind == "set"))) return false;
                return true;
            };
        }

        bool AnyLegal(TreeNode n, DropTarget t) => Enumerable.Range(0, n.names.Count).Any(LegalScopes(n, t));

        bool HasFreshScope(TreeNode nn, DropTarget t, string field, string prop, Workspace ws, string wt)
        {
            if (ws == null || string.IsNullOrEmpty(wt)) return false;
            var legal = LegalScopes(nn, t);
            var probe = new List<object>(4) { null, field, null, prop };
            for (var i = 0; i < nn.names.Count; i++)
            {
                if (!legal(i)) continue;
                string g;
                if (!string.IsNullOrEmpty(t.typeAddr))
                {
                    g = t.typeAddr;
                }
                else if (t.prop == null)
                {
                    g = i < nn.scopes.Count && TreeScope.Own(nn.scopes[i]) ? t.gid : t.assetGid;
                }
                else
                {
                    g = ResolvePropertyAddress(nn, nn.names[i], t.gid);
                }
                if (g == null) continue;
                probe[0] = nn.names[i];
                probe[2] = g;
                if (!ws.IsEffectiveRow(wt, probe)) return true;
            }
            return false;
        }

        static string PrefabGuid(string gid)
        {
            if (gid == null || !gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal)) return null;
            var parts = gid.Split('-');
            if (parts.Length != 5) return null;
            var path = AssetDatabase.GUIDToAssetPath(parts[2]);
            return path != null && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) ? parts[2] : null;
        }

        static string ComponentOf(IReadOnlyList<TreeNode> nodes, string key)
        {
            var token = key.Split('/')[0];
            for (var i = 0; i < nodes.Count; i++)
                if (nodes[i].names.Contains(token)) return nodes[i].name;
            return "Component";
        }
    }
}

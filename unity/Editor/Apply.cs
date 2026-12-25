using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static partial class Apply
    {
        public static string Gid(Object o)
        {
            if (o == null) return null;
            var go = o as GameObject ?? (o as Component)?.gameObject;
            if (go != null && EditorSceneManager.IsPreviewScene(go.scene))
            {
                var root = go.transform.root.gameObject;
                var hostPath = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(root);
                if (!string.IsNullOrEmpty(hostPath))
                {
                    var inHost = GidInAsset(o, hostPath);
                    if (!string.IsNullOrEmpty(inHost)) return inHost;
                }
                var src = PrefabUtility.GetCorrespondingObjectFromSource(o);
                if (src != null) return Text(GlobalObjectId.GetGlobalObjectIdSlow(src));
            }
            var stage = go != null ? PrefabStageUtility.GetPrefabStage(go) : null;
            if (stage == null) return Text(GlobalObjectId.GetGlobalObjectIdSlow(o));
            var id = GlobalObjectId.GetGlobalObjectIdSlow(o);
            if (id.identifierType == 0) return Unnamed;
            return Gids.Asset(AssetDatabase.AssetPathToGUID(stage.assetPath), id.targetObjectId, id.targetPrefabId);
        }

        public static string GidInAsset(Object o, string hostAssetPath)
        {
            if (o == null || string.IsNullOrEmpty(hostAssetPath)) return null;
            var direct = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(o, hostAssetPath);
            if (direct != null) return Text(GlobalObjectId.GetGlobalObjectIdSlow(direct));
            var go = o as GameObject ?? (o as Component)?.gameObject;
            if (go == null) return null;
            var hostRoot = AssetDatabase.LoadAssetAtPath<GameObject>(hostAssetPath);
            if (hostRoot == null) return null;
            var counterpart = Counterpart(go.transform.root, go.transform, hostRoot.transform);
            if (counterpart == null) return null;
            Object target = null;
            if (o is GameObject) target = counterpart.gameObject;
            else if (o is Component comp)
            {
                var srcComps = go.GetComponents<Component>();
                var dstComps = counterpart.GetComponents<Component>();
                var compType = comp.GetType();
                var ordinal = 0;
                for (var i = 0; i < srcComps.Length; i++)
                {
                    if (srcComps[i] == comp) break;
                    if (srcComps[i] != null && srcComps[i].GetType() == compType) ordinal++;
                }
                var seen = 0;
                for (var i = 0; i < dstComps.Length; i++)
                {
                    if (dstComps[i] != null && dstComps[i].GetType() == compType)
                    {
                        if (seen == ordinal) { target = dstComps[i]; break; }
                        seen++;
                    }
                }
            }
            if (target == null) return null;
            var id = GlobalObjectId.GetGlobalObjectIdSlow(target);
            if (id.identifierType == 0) return null;
            if (id.identifierType == 1 && id.targetPrefabId != 0)
                return Gids.Asset(AssetDatabase.AssetPathToGUID(hostAssetPath), id.targetObjectId, id.targetPrefabId);
            return id.ToString();
        }

        const string Unnamed = "GlobalObjectId_V1-0-00000000000000000000000000000000-0-0";

        public static bool Unsaved(string gid) => gid == Unnamed;

        const string Q = "\"";

        static ulong Fold(ulong a, ulong b) => Gids.Fold(a, b);

        static string Text(GlobalObjectId id) =>
            id.identifierType == 1 && id.targetPrefabId != 0 ? Gids.Asset(id.assetGUID.ToString(), id.targetObjectId, id.targetPrefabId) : id.ToString();

        static bool Parse(string gid, out int type, out string guid, out ulong file, out ulong prefab)
        {
            type = 0; guid = null; file = prefab = 0;
            var f = gid?.Split('-');
            if (f == null || f.Length != 5) return false;
            guid = f[2];
            return int.TryParse(f[1], out type) && ulong.TryParse(f[3], out file) && ulong.TryParse(f[4], out prefab);
        }

        static ulong SourceId(Object o)
        {
            var s = PrefabUtility.GetCorrespondingObjectFromSource(o);
            if (s == null) return 0;
            var id = GlobalObjectId.GetGlobalObjectIdSlow(s);
            return Gids.FileId(id.targetObjectId, id.targetPrefabId);
        }

        static IEnumerable<Object> Parts(GameObject root) =>
            root.GetComponentsInChildren<Transform>(true).SelectMany(t => new Object[] { t.gameObject }.Concat(t.GetComponents<Component>().Where(c => c != null)));

        static Object Staged(string gid, Dictionary<string, Dictionary<string, Object>> stages)
        {
            if (!Parse(gid, out var type, out var guid, out var file, out var prefab) || type != 1 || prefab != 0) return null;
            var stage = PrefabStageUtility.GetCurrentPrefabStage();
            if (stage == null || AssetDatabase.AssetPathToGUID(stage.assetPath) != guid) return null;
            if (!stages.TryGetValue(guid, out var map))
            {
                stages[guid] = map = new Dictionary<string, Object>();
                foreach (var o in Parts(stage.prefabContentsRoot)) { var g = Gid(o); if (g != Unnamed) map[g] = o; }
            }
            return map.TryGetValue(gid, out var found) ? found : null;
        }

        public static bool IsOverridden(Object o, string path)
        {
            var source = PrefabUtility.GetCorrespondingObjectFromSource(o);
            var mods = PrefabUtility.GetPropertyModifications(o);
            return source != null && mods != null && mods.Any(m => m.target == source && Under(m.propertyPath, path));
        }

        public static bool Under(string propertyPath, string path) =>
            propertyPath == path || propertyPath.StartsWith(path + ".", System.StringComparison.Ordinal);

        public static Object Resolve(string gid)
        {
            if (string.IsNullOrEmpty(gid) || !GlobalObjectId.TryParse(gid, out var id)) return null;
            return Staged(gid, new Dictionary<string, Dictionary<string, Object>>()) ?? GlobalObjectId.GlobalObjectIdentifierToObjectSlow(id);
        }

        public static bool DeadGid(string gid) =>
            gid != null && gid.StartsWith("GlobalObjectId_V1-") && gid.Contains("-00000000000000000000000000000000-");

        static readonly Dictionary<string, (long stamp, Dictionary<string, Object> map)> MemberMapsByGuid =
            new Dictionary<string, (long, Dictionary<string, Object>)>(System.StringComparer.Ordinal);
        static bool memberMapHooksRegistered;

        static void ClearMemberMapCache() => MemberMapsByGuid.Clear();

        public static void InvalidateMemberCache(IEnumerable<string> paths)
        {
            if (paths == null || MemberMapsByGuid.Count == 0) return;
            foreach (var p in paths)
            {
                if (string.IsNullOrEmpty(p) || !p.EndsWith(".prefab", System.StringComparison.OrdinalIgnoreCase)) continue;
                var guid = AssetDatabase.AssetPathToGUID(p);
                if (!string.IsNullOrEmpty(guid)) MemberMapsByGuid.Remove(guid);
            }
        }

        static Dictionary<string, Object> MemberMap(string guid)
        {
            var path = AssetDatabase.GUIDToAssetPath(guid);
            if (string.IsNullOrEmpty(path) || !path.EndsWith(".prefab", System.StringComparison.OrdinalIgnoreCase))
                return new Dictionary<string, Object>();

            long stamp = 0;
            try { if (System.IO.File.Exists(path)) stamp = System.IO.File.GetLastWriteTimeUtc(path).Ticks; }
            catch { }

            if (stamp != 0 && MemberMapsByGuid.TryGetValue(guid, out var cached) && cached.stamp == stamp)
                return cached.map;

            var map = new Dictionary<string, Object>();
            var root = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (root == null) return map;

            var parts = Parts(root).ToArray();
            if (parts.Length > 0)
            {
                var ids = new GlobalObjectId[parts.Length];
                GlobalObjectId.GetGlobalObjectIdsSlow(parts, ids);
                for (var i = 0; i < parts.Length; i++)
                {
                    var id = ids[i];
                    if (id.identifierType != 1 || id.targetPrefabId == 0) continue;
                    var o = parts[i];
                    map[$"{id.targetObjectId}/{id.targetPrefabId}"] = o;
                    map[$"f{Fold(id.targetPrefabId, id.targetObjectId)}"] = o;
                }
            }

            if (!memberMapHooksRegistered)
            {
                memberMapHooksRegistered = true;
                AssemblyReloadEvents.beforeAssemblyReload += ClearMemberMapCache;
            }
            if (stamp != 0) MemberMapsByGuid[guid] = (stamp, map);
            return map;
        }

        public static Dictionary<string, Object> ResolveAll(IEnumerable<string> gids)
        {
            var list = gids.Where(g => g != null).Distinct().ToList();
            var ids = new List<GlobalObjectId>();
            var named = new List<string>();
            var out_ = new Dictionary<string, Object>();
            var stages = new Dictionary<string, Dictionary<string, Object>>();
            var maps = new Dictionary<string, Dictionary<string, Object>>();
            foreach (var g in list)
            {
                var staged = Staged(g, stages);
                if (staged != null) { out_[g] = staged; continue; }
                if (Parse(g, out var mtype, out var mguid, out var mfile, out var mprefab) && mtype == 1)
                {
                    if (!maps.TryGetValue(mguid, out var map)) maps[mguid] = map = MemberMap(mguid);
                    var key = mprefab != 0 ? $"{mfile}/{mprefab}" : $"f{mfile}";
                    if (map.TryGetValue(key, out var member)) { out_[g] = member; continue; }
                    if (mprefab != 0 && map.TryGetValue($"f{Fold(mprefab, mfile)}", out member)) { out_[g] = member; continue; }
                    if (mprefab != 0) continue;
                }
                if (GlobalObjectId.TryParse(g, out var id)) { ids.Add(id); named.Add(g); }
            }
            var objects = new Object[ids.Count];
            if (ids.Count > 0) GlobalObjectId.GlobalObjectIdentifiersToObjectsSlow(ids.ToArray(), objects);
            var retry = new List<string>();
            for (var i = 0; i < named.Count; i++)
            {
                if (objects[i] != null) { out_[named[i]] = objects[i]; continue; }
                retry.Add(named[i]);
            }
            foreach (var g in retry)
            {
                if (!Parse(g, out var type, out var guid, out var file, out var prefab) || type != 1) continue;
                if (!maps.TryGetValue(guid, out var map)) maps[guid] = map = MemberMap(guid);
                var key = prefab != 0 ? $"{file}/{prefab}" : $"f{file}";
                if (map.TryGetValue(key, out var member)) out_[g] = member;
                else if (prefab != 0 && map.TryGetValue($"f{Fold(prefab, file)}", out member)) out_[g] = member;
            }
            return out_;
        }

        public static Dictionary<string, object> Objects(Dictionary<string, Object> resolved)
        {
            var out_ = new Dictionary<string, object>();
            foreach (var kv in resolved)
            {
                if (kv.Value == null)
                {
                    out_[kv.Key] = null;
                    continue;
                }
                var go = kv.Value as GameObject ?? (kv.Value as Component)?.gameObject;
                var parent = go != null && go.transform.parent != null ? go.transform.parent.gameObject : null;
                var fact = new Dictionary<string, object> { ["parent"] = Gid(parent) };
                var outer = go != null ? PrefabUtility.GetOutermostPrefabInstanceRoot(go) : null;
                var asset = outer != null ? PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(outer) : null;
                if (!string.IsNullOrEmpty(asset)) fact["source"] = AssetDatabase.AssetPathToGUID(asset);
                if (go != null)
                {
                    fact["name"] = go.name;
                    fact["active"] = go.activeSelf;
                    fact["siblingIndex"] = (double)go.transform.GetSiblingIndex();

                    var isPartOfPrefab = PrefabUtility.IsPartOfPrefabInstance(go);
                    string prefabKind;
                    if (!isPartOfPrefab) prefabKind = "plain";
                    else if (PrefabUtility.IsAddedGameObjectOverride(go)) prefabKind = "added-in-prefab";
                    else if (PrefabUtility.IsAnyPrefabInstanceRoot(go)) prefabKind = "prefab-root";
                    else prefabKind = "prefab-member";

                    var nearestRoot = isPartOfPrefab ? PrefabUtility.GetNearestPrefabInstanceRoot(go) : null;
                    var nearestPath = nearestRoot != null ? PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(nearestRoot) : null;
                    var nearestGuid = !string.IsNullOrEmpty(nearestPath) ? AssetDatabase.AssetPathToGUID(nearestPath) : null;

                    var goSrcChain = SourceChain(go);
                    fact["prefab"] = new Dictionary<string, object>
                    {
                        ["kind"] = prefabKind,
                        ["instRoot"] = nearestRoot != null ? Gid(nearestRoot) : null,
                        ["assetGuid"] = nearestGuid,
                        ["srcChain"] = goSrcChain.Select(Gid).Where(g => !string.IsNullOrEmpty(g)).Cast<object>().ToList(),
                    };

                    var sourceTargets = new HashSet<Object>(goSrcChain);
                    var rawComps = go.GetComponents<Component>();
                    var typeOrdinals = new Dictionary<string, int>(System.StringComparer.Ordinal);
                    var compsList = new List<object>();
                    var claimsList = new List<object>();

                    AppendClaims(go, claimsList);
                    foreach (var c in rawComps)
                    {
                        if (c == null) continue;
                        var cid = GlobalObjectId.GetGlobalObjectIdSlow(c);
                        var objId = cid.identifierType == 1 && cid.targetPrefabId != 0
                            ? Fold(cid.targetPrefabId, cid.targetObjectId)
                            : cid.targetObjectId;
                        var scriptGuid = c is MonoBehaviour mb
                            ? (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(MonoScript.FromMonoBehaviour(mb), out var sg, out long _) ? sg : null)
                            : null;
                        var baseType = TypeAddr(c.GetType(), scriptGuid);
                        var ordKey = baseType ?? c.GetType().FullName ?? c.GetType().Name;
                        typeOrdinals.TryGetValue(ordKey, out var ordinal);
                        typeOrdinals[ordKey] = ordinal + 1;

                        var cSrcChain = SourceChain(c);
                        foreach (var cs in cSrcChain) sourceTargets.Add(cs);
                        var cSrc = cSrcChain.Count > 0 ? cSrcChain[0] : null;

                        compsList.Add(new Dictionary<string, object>
                        {
                            ["cls"] = (double)ClassIdOf(c.GetType()),
                            ["type"] = baseType,
                            ["object"] = objId.ToString(CultureInfo.InvariantCulture),
                            ["gid"] = Gid(c),
                            ["script"] = scriptGuid,
                            ["ordinal"] = (double)ordinal,
                            ["added"] = isPartOfPrefab && PrefabUtility.IsAddedComponentOverride(c),
                            ["srcId"] = cSrc != null ? Gid(cSrc) : null,
                        });
                        AppendClaims(c, claimsList);
                    }
                    fact["comps"] = compsList;
                    if (claimsList.Count > 0) fact["claims"] = claimsList;

                    if (isPartOfPrefab && PrefabUtility.IsAnyPrefabInstanceRoot(go))
                    {
                        var removedGos = PrefabUtility.GetRemovedGameObjects(go);
                        if (removedGos != null && removedGos.Count > 0)
                        {
                            var list = removedGos
                                .Where(r => r != null && r.assetGameObject != null)
                                .Select(r => (object)Gid(r.assetGameObject))
                                .Where(g => g != null)
                                .ToList();
                            if (list.Count > 0) fact["removedGOs"] = list;
                        }
                        var removedComps = PrefabUtility.GetRemovedComponents(go);
                        if (removedComps != null && removedComps.Count > 0)
                        {
                            var list = removedComps
                                .Where(r => r != null && r.assetComponent != null)
                                .Select(r => (object)Gid(r.assetComponent))
                                .Where(g => g != null)
                                .ToList();
                            if (list.Count > 0) fact["removedComps"] = list;
                        }
                    }

                    if (isPartOfPrefab && sourceTargets.Count > 0)
                    {
                        var mods = PrefabUtility.GetPropertyModifications(go);
                        if (mods != null && mods.Length > 0)
                        {
                            var modKeys = new List<object>();
                            foreach (var m in mods)
                            {
                                if (m == null || m.target == null || !sourceTargets.Contains(m.target)) continue;
                                var tgtGid = Gid(m.target);
                                if (string.IsNullOrEmpty(tgtGid)) continue;
                                modKeys.Add(new Dictionary<string, object>
                                {
                                    ["target"] = tgtGid,
                                    ["prop"] = m.propertyPath ?? "",
                                });
                            }
                            if (modKeys.Count > 0) fact["modKeys"] = modKeys;
                        }
                    }

                    if (go.transform is RectTransform rt)
                    {
                        var r = rt.rect;
                        fact["rect"] = new Dictionary<string, object>
                        {
                            ["anchorMin"] = new List<object> { (double)rt.anchorMin.x, (double)rt.anchorMin.y },
                            ["anchorMax"] = new List<object> { (double)rt.anchorMax.x, (double)rt.anchorMax.y },
                            ["pivot"] = new List<object> { (double)rt.pivot.x, (double)rt.pivot.y },
                            ["rect"] = new List<object> { (double)r.x, (double)r.y, (double)r.width, (double)r.height },
                        };
                    }
                }
                out_[kv.Key] = fact;
            }
            return out_;
        }

        static List<Object> SourceChain(Object o)
        {
            var chain = new List<Object>();
            var seen = new HashSet<Object>();
            var cur = o;
            for (var depth = 0; depth < 16 && cur != null; depth++)
            {
                var next = PrefabUtility.GetCorrespondingObjectFromSource(cur);
                if (next == null || !seen.Add(next)) break;
                chain.Add(next);
                cur = next;
            }
            return chain;
        }

        static void AppendClaims(Object part, List<object> claimsList)
        {
            var locks = RoundtripCompanions.CollectLocksWithReason(part, null);
            if (locks.Count == 0) return;
            var gid = Gid(part);
            if (string.IsNullOrEmpty(gid)) return;
            foreach (var (prop, reason) in locks)
            {
                claimsList.Add(new Dictionary<string, object>
                {
                    ["target"] = gid,
                    ["prop"] = prop,
                    ["reason"] = reason,
                });
            }
        }

        public static bool Named(string gid) => gid != null && !gid.Contains("-00000000000000000000000000000000-");

        public static object Read(SerializedProperty p)
        {
            switch (p.propertyType)
            {
                case SerializedPropertyType.Float: return (double)p.floatValue;
                case SerializedPropertyType.Integer:
                case SerializedPropertyType.LayerMask: return (double)p.longValue;
                case SerializedPropertyType.Enum:
                case SerializedPropertyType.Character: return (double)p.intValue;
                case SerializedPropertyType.Boolean: return p.boolValue ? 1.0 : 0.0;
                case SerializedPropertyType.String: return p.stringValue;
                case SerializedPropertyType.Color:
                    var c = p.colorValue;
                    return new Dictionary<string, object> { ["r"] = (double)c.r, ["g"] = (double)c.g, ["b"] = (double)c.b, ["a"] = (double)c.a };
                case SerializedPropertyType.Vector2:
                    var v2 = p.vector2Value;
                    return new Dictionary<string, object> { ["x"] = (double)v2.x, ["y"] = (double)v2.y };
                case SerializedPropertyType.Vector3:
                    var v3 = p.vector3Value;
                    return new Dictionary<string, object> { ["x"] = (double)v3.x, ["y"] = (double)v3.y, ["z"] = (double)v3.z };
                case SerializedPropertyType.Vector4:
                    var v4 = p.vector4Value;
                    return new Dictionary<string, object> { ["x"] = (double)v4.x, ["y"] = (double)v4.y, ["z"] = (double)v4.z, ["w"] = (double)v4.w };
                case SerializedPropertyType.Quaternion:
                    var q = p.quaternionValue;
                    return new Dictionary<string, object> { ["x"] = (double)q.x, ["y"] = (double)q.y, ["z"] = (double)q.z, ["w"] = (double)q.w };
                case SerializedPropertyType.Rect:
                    var r = p.rectValue;
                    return new Dictionary<string, object> { ["x"] = (double)r.x, ["y"] = (double)r.y, ["width"] = (double)r.width, ["height"] = (double)r.height };
                case SerializedPropertyType.Bounds:
                    var b = p.boundsValue;
                    return new Dictionary<string, object>
                    {
                        ["center"] = new Dictionary<string, object> { ["x"] = (double)b.center.x, ["y"] = (double)b.center.y, ["z"] = (double)b.center.z },
                        ["size"] = new Dictionary<string, object> { ["x"] = (double)b.size.x, ["y"] = (double)b.size.y, ["z"] = (double)b.size.z },
                    };
                case SerializedPropertyType.Vector2Int:
                    var v2i = p.vector2IntValue;
                    return new Dictionary<string, object> { ["x"] = (double)v2i.x, ["y"] = (double)v2i.y };
                case SerializedPropertyType.Vector3Int:
                    var v3i = p.vector3IntValue;
                    return new Dictionary<string, object> { ["x"] = (double)v3i.x, ["y"] = (double)v3i.y, ["z"] = (double)v3i.z };
                case SerializedPropertyType.RectInt:
                    var ri = p.rectIntValue;
                    return new Dictionary<string, object> { ["x"] = (double)ri.x, ["y"] = (double)ri.y, ["width"] = (double)ri.width, ["height"] = (double)ri.height };
                case SerializedPropertyType.BoundsInt:
                    var bi = p.boundsIntValue;
                    return new Dictionary<string, object>
                    {
                        ["position"] = new Dictionary<string, object> { ["x"] = (double)bi.position.x, ["y"] = (double)bi.position.y, ["z"] = (double)bi.position.z },
                        ["size"] = new Dictionary<string, object> { ["x"] = (double)bi.size.x, ["y"] = (double)bi.size.y, ["z"] = (double)bi.size.z },
                    };
                case SerializedPropertyType.ObjectReference:
                    var o = p.objectReferenceValue;
                    if (o == null) return new Dictionary<string, object> { ["$ref"] = "0" };
                    if (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(o, out var guid, out long fid))
                        return new Dictionary<string, object> { ["$ref"] = fid.ToString(CultureInfo.InvariantCulture), ["guid"] = guid, ["type"] = 3.0 };
                    return new Dictionary<string, object> { ["$ref"] = Gid(o) };
            }
            if (p.isArray)
            {
                var arr = new List<object>();
                for (var i = 0; i < p.arraySize; i++)
                    arr.Add(Read(p.GetArrayElementAtIndex(i)));
                return arr;
            }
            if (!p.hasChildren) return null;
            var d = new Dictionary<string, object>();
            var depth = p.depth;
            var it = p.Copy();
            var end = p.GetEndProperty();
            if (it.Next(true))
                while (!SerializedProperty.EqualContents(it, end))
                {
                    if (it.depth == depth + 1)
                        d[it.name] = Read(it);
                    if (!it.Next(false)) break;
                }
            return d;
        }

        public sealed class PropertySlot : IMirrorSlot
        {
            static readonly string[] XY = { "x", "y" }, XYZ = { "x", "y", "z" }, XYZW = { "x", "y", "z", "w" };
            readonly SerializedProperty p;

            public PropertySlot(SerializedProperty p) { this.p = p; }

            public MirrorShape Shape
            {
                get
                {
                    switch (p.propertyType)
                    {
                        case SerializedPropertyType.Float: return MirrorShape.Number;
                        case SerializedPropertyType.Integer: return MirrorShape.Integer;
                        case SerializedPropertyType.Boolean: return MirrorShape.Bool;
                        case SerializedPropertyType.String: return MirrorShape.String;
                        case SerializedPropertyType.Enum: return MirrorShape.Enum;
                        case SerializedPropertyType.Color: return MirrorShape.Color;
                        case SerializedPropertyType.ObjectReference: return MirrorShape.Reference;
                        case SerializedPropertyType.Vector2: case SerializedPropertyType.Vector3: case SerializedPropertyType.Vector4: return MirrorShape.Vector;
                        case SerializedPropertyType.Generic: return p.isArray ? MirrorShape.List : MirrorShape.Struct;
                        default: return MirrorShape.Other;
                    }
                }
            }

            public IReadOnlyList<string> Names
            {
                get
                {
                    switch (p.propertyType)
                    {
                        case SerializedPropertyType.Enum: return p.enumNames;
                        case SerializedPropertyType.Vector2: return XY;
                        case SerializedPropertyType.Vector3: return XYZ;
                        case SerializedPropertyType.Vector4: return XYZW;
                    }
                    var names = new List<string>();
                    var it = p.Copy();
                    var end = p.GetEndProperty();
                    if (it.NextVisible(true))
                        while (!SerializedProperty.EqualContents(it, end))
                        {
                            names.Add(it.name);
                            if (!it.NextVisible(false)) break;
                        }
                    return names;
                }
            }

            public IMirrorSlot Field(string name) => new PropertySlot(p.FindPropertyRelative(name));
            public bool SetReference(object value)
            {
                if (value == null) { p.objectReferenceValue = null; return true; }
                if (string.IsNullOrEmpty(value.At("guid").Str()) || value.At("$ref") == null) return false;
                var asset = Asset(value);
                if (asset == null) return false;
                p.objectReferenceValue = asset;
                return p.objectReferenceValue == asset;
            }
            public IMirrorSlot Element(int index) => new PropertySlot(p.GetArrayElementAtIndex(index));
            public void Resize(int count) => p.arraySize = count;
            public void SetNumber(double value) { if (p.propertyType == SerializedPropertyType.Integer) p.longValue = (long)value; else p.doubleValue = value; }
            public void SetBool(bool value) => p.boolValue = value;
            public void SetString(string value) => p.stringValue = value;
            public void SetMember(int index) => p.enumValueIndex = index;
            public void SetColor(double r, double g, double b, double a) => p.colorValue = new Color((float)r, (float)g, (float)b, (float)a);

            public void SetVector(double[] c)
            {
                switch (p.propertyType)
                {
                    case SerializedPropertyType.Vector2: p.vector2Value = new Vector2((float)c[0], (float)c[1]); break;
                    case SerializedPropertyType.Vector3: p.vector3Value = new Vector3((float)c[0], (float)c[1], (float)c[2]); break;
                    default: p.vector4Value = new Vector4((float)c[0], (float)c[1], (float)c[2], (float)c[3]); break;
                }
            }
        }

        public static bool Write(SerializedProperty p, object v)
        {
            switch (p.propertyType)
            {
                case SerializedPropertyType.Float: p.floatValue = (float)Num(v); return true;
                case SerializedPropertyType.Integer:
                case SerializedPropertyType.LayerMask: p.longValue = (long)System.Math.Round(Num(v)); return true;
                case SerializedPropertyType.Enum:
                case SerializedPropertyType.Character: p.intValue = (int)System.Math.Round(Num(v)); return true;
                case SerializedPropertyType.Boolean: p.boolValue = v is bool b ? b : Num(v) != 0; return true;
                case SerializedPropertyType.String: p.stringValue = v as string ?? ""; return true;
                case SerializedPropertyType.Color:
                    var c = p.colorValue;
                    p.colorValue = new Color(Part(v, "r", c.r), Part(v, "g", c.g), Part(v, "b", c.b), Part(v, "a", c.a));
                    return true;
                case SerializedPropertyType.Vector2:
                    var v2 = p.vector2Value;
                    p.vector2Value = new Vector2(Part(v, "x", v2.x), Part(v, "y", v2.y));
                    return true;
                case SerializedPropertyType.Vector3:
                    var v3 = p.vector3Value;
                    p.vector3Value = new Vector3(Part(v, "x", v3.x), Part(v, "y", v3.y), Part(v, "z", v3.z));
                    return true;
                case SerializedPropertyType.Vector4:
                    var v4 = p.vector4Value;
                    p.vector4Value = new Vector4(Part(v, "x", v4.x), Part(v, "y", v4.y), Part(v, "z", v4.z), Part(v, "w", v4.w));
                    return true;
                case SerializedPropertyType.Quaternion:
                    var q = p.quaternionValue;
                    p.quaternionValue = new Quaternion(Part(v, "x", q.x), Part(v, "y", q.y), Part(v, "z", q.z), Part(v, "w", q.w));
                    return true;
                case SerializedPropertyType.Rect:
                    var r = p.rectValue;
                    p.rectValue = new Rect(Part(v, "x", r.x), Part(v, "y", r.y), Part(v, "width", r.width), Part(v, "height", r.height));
                    return true;
                case SerializedPropertyType.Bounds:
                    var bnd = p.boundsValue;
                    var ctr = v.At("center") ?? v.At("m_Center");
                    var sz = v.At("size");
                    var ext = v.At("m_Extent");
                    var nextCenter = ctr != null
                        ? new Vector3(Part(ctr, "x", bnd.center.x), Part(ctr, "y", bnd.center.y), Part(ctr, "z", bnd.center.z))
                        : bnd.center;
                    var nextSize = sz != null
                        ? new Vector3(Part(sz, "x", bnd.size.x), Part(sz, "y", bnd.size.y), Part(sz, "z", bnd.size.z))
                        : ext != null
                            ? new Vector3(Part(ext, "x", bnd.extents.x) * 2f, Part(ext, "y", bnd.extents.y) * 2f, Part(ext, "z", bnd.extents.z) * 2f)
                            : bnd.size;
                    p.boundsValue = new Bounds(nextCenter, nextSize);
                    return true;
                case SerializedPropertyType.Vector2Int:
                    var v2i = p.vector2IntValue;
                    p.vector2IntValue = new Vector2Int(PartInt(v, "x", v2i.x), PartInt(v, "y", v2i.y));
                    return true;
                case SerializedPropertyType.Vector3Int:
                    var v3i = p.vector3IntValue;
                    p.vector3IntValue = new Vector3Int(PartInt(v, "x", v3i.x), PartInt(v, "y", v3i.y), PartInt(v, "z", v3i.z));
                    return true;
                case SerializedPropertyType.RectInt:
                    var ri = p.rectIntValue;
                    p.rectIntValue = new RectInt(PartInt(v, "x", ri.x), PartInt(v, "y", ri.y), PartInt(v, "width", ri.width), PartInt(v, "height", ri.height));
                    return true;
                case SerializedPropertyType.BoundsInt:
                    var bi = p.boundsIntValue;
                    var pos = v.At("position") ?? v.At("m_Position");
                    var bsz = v.At("size") ?? v.At("m_Size");
                    var nextPos = pos != null
                        ? new Vector3Int(PartInt(pos, "x", bi.position.x), PartInt(pos, "y", bi.position.y), PartInt(pos, "z", bi.position.z))
                        : bi.position;
                    var nextBsz = bsz != null
                        ? new Vector3Int(PartInt(bsz, "x", bi.size.x), PartInt(bsz, "y", bi.size.y), PartInt(bsz, "z", bi.size.z))
                        : bi.size;
                    p.boundsIntValue = new BoundsInt(nextPos, nextBsz);
                    return true;
                case SerializedPropertyType.ObjectReference:
                    if (v.At("$ref").Str() is string gid && gid.StartsWith("GlobalObjectId"))
                    {
                        var target = Resolve(gid);
                        p.objectReferenceValue = target;
                        if (p.objectReferenceValue == null && target is GameObject go)
                            foreach (var comp in go.GetComponents<Component>())
                            {
                                p.objectReferenceValue = comp;
                                if (p.objectReferenceValue != null) break;
                            }
                        return target == null || p.objectReferenceValue != null;
                    }
                    p.objectReferenceValue = Asset(v);
                    return true;
            }
            if (p.isArray && v is List<object> arr)
            {
                p.arraySize = arr.Count;
                var allOk = true;
                for (var i = 0; i < arr.Count; i++)
                    allOk &= Write(p.GetArrayElementAtIndex(i), arr[i]);
                return allOk;
            }
            if (!(v is Dictionary<string, object> parts)) return false;
            var ok = true;
            foreach (var kv in parts)
            {
                var child = p.FindPropertyRelative(kv.Key);
                ok &= child != null && Write(child, kv.Value);
            }
            return ok;
        }

        static double Num(object v) => v is double d ? d : v is bool b ? (b ? 1 : 0)
            : double.TryParse(v as string, NumberStyles.Float, CultureInfo.InvariantCulture, out var x) ? x : 0;

        static float Part(object v, string key, float fallback) => v.At(key) is double d ? (float)d : fallback;
        static int PartInt(object v, string key, int fallback) => v.At(key) is double d ? (int)System.Math.Round(d) : fallback;

        internal static Object Asset(object v)
        {
            var guid = v.At("guid").Str();
            var id = v.At("$ref") is double n ? ((long)n).ToString(CultureInfo.InvariantCulture) : v.At("$ref").Str();
            if (string.IsNullOrEmpty(guid) || id == null || id == "0") return null;
            foreach (var o in AssetDatabase.LoadAllAssetsAtPath(AssetDatabase.GUIDToAssetPath(guid)))
                if (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(o, out _, out long fid) && fid.ToString(CultureInfo.InvariantCulture) == id) return o;
            return null;
        }

        public class Batch : System.IDisposable
        {
            readonly Dictionary<Object, SerializedObject> objects = new Dictionary<Object, SerializedObject>();
            readonly Dictionary<string, Object> resolved;
            readonly bool useUndo;
            bool disposed;

            public Batch(Dictionary<string, Object> resolved = null, bool useUndo = true)
            {
                this.resolved = resolved;
                this.useUndo = useUndo;
            }

            void ApplyModified(SerializedObject so)
            {
                if (useUndo) so.ApplyModifiedProperties();
                else so.ApplyModifiedPropertiesWithoutUndo();
            }

            public SerializedProperty Find(string gid, string path)
            {
                var o = resolved != null ? (resolved.TryGetValue(gid, out var r) ? r : null) : Resolve(gid);
                if (o == null) return null;
                if (EditorUtility.IsPersistent(o) && AssetDatabase.GetAssetPath(o).StartsWith("Packages/", System.StringComparison.Ordinal)) return null;
                if (!objects.TryGetValue(o, out var so)) objects[o] = so = new SerializedObject(o);
                return so.FindProperty(path);
            }

            public void Flush(Object o)
            {
                if (o != null && objects.TryGetValue(o, out var so)) ApplyModified(so);
            }

            public void Done()
            {
                foreach (var so in objects.Values)
                {
                    ApplyModified(so);
                    so.Dispose();
                }
                objects.Clear();
            }

            public void Dispose()
            {
                if (disposed) return;
                disposed = true;
                foreach (var so in objects.Values) so.Dispose();
                objects.Clear();
            }
        }

        public static bool Revert(string gid, string path, Dictionary<string, Object> resolved = null, bool useUndo = true)
        {
            var o = resolved != null && resolved.TryGetValue(gid, out var r) ? r : Resolve(gid);
            if (o == null) return false;
            if (!PrefabUtility.IsPartOfPrefabInstance(o)) return true;
            using (var so = new SerializedObject(o))
            {
                var p = so.FindProperty(path);
                if (p == null) return false;
                if (p.prefabOverride)
                    PrefabUtility.RevertPropertyOverride(p, useUndo ? InteractionMode.UserAction : InteractionMode.AutomatedAction);
                return true;
            }
        }

        public static bool Driven(Object o, string property) => RoundtripCompanions.IsLocked(o, property);

        static System.Type uiGraphicType;
        static bool uiGraphicLookedUp;

        internal static bool IsUiGraphic(System.Type t)
        {
            if (t == null) return false;
            if (!uiGraphicLookedUp)
            {
                uiGraphicLookedUp = true;
                uiGraphicType = System.Type.GetType("UnityEngine.UI.Graphic, UnityEngine.UI");
            }
            return uiGraphicType != null && uiGraphicType.IsAssignableFrom(t);
        }

        internal static Component AddComponentSafe(GameObject go, System.Type t)
        {
            if (go == null || t == null) return null;
            if (IsUiGraphic(t) && go.GetComponent<CanvasRenderer>() == null)
                go.AddComponent<CanvasRenderer>();
            return go.AddComponent(t);
        }

        static readonly System.Type[] PointerHandlers =
        {
            typeof(UnityEngine.EventSystems.IPointerClickHandler),
            typeof(UnityEngine.EventSystems.IPointerDownHandler),
            typeof(UnityEngine.EventSystems.IDragHandler),
            typeof(UnityEngine.EventSystems.IScrollHandler),
            typeof(UnityEngine.EventSystems.IPointerEnterHandler)
        };

        internal static bool IsInputOnly(System.Type type) =>
            type != null && !IsUiGraphic(type) && (typeof(UnityEngine.UI.Selectable).IsAssignableFrom(type)
                || PointerHandlers.Any(handler => handler.IsAssignableFrom(type)));

        // A decorative stroke in front of a control must not steal its clicks.
        // For generated objects only, make the explicit handler's rectangle
        // the hit target, even when all the visible art is on children.
        internal static void ConfigureGeneratedInput(GameObject go, bool newObject, bool optionalGraphic = false)
        {
            var selectable = go.GetComponent<UnityEngine.UI.Selectable>();
            var interactive = selectable != null;
            foreach (var handler in PointerHandlers)
            {
                if (interactive) break;
                interactive = go.GetComponent(handler) != null;
            }
            var graphic = go.GetComponent<UnityEngine.UI.Graphic>();
            if (!interactive)
            {
                if (newObject && graphic != null) graphic.raycastTarget = false;
                return;
            }
            if (graphic == null)
            {
                if (optionalGraphic) return;
                var image = go.AddComponent<UnityEngine.UI.Image>();
                image.color = Color.clear;
                graphic = image;
            }
            if (!graphic.raycastTarget)
            {
                graphic.raycastTarget = true;
                if (!newObject && PrefabUtility.GetCorrespondingObjectFromSource(graphic) != null)
                    PrefabUtility.RecordPrefabInstancePropertyModifications(graphic);
            }
            if (selectable != null && selectable.targetGraphic == null) selectable.targetGraphic = graphic;
        }

        static int ClassIdOf(System.Type t)
        {
            if (t == typeof(GameObject)) return 1;
            if (t == typeof(Transform)) return 4;
            if (t == typeof(RectTransform)) return 224;
            if (t == typeof(Canvas)) return 223;
            if (t == typeof(CanvasRenderer)) return 222;
            if (t == typeof(CanvasGroup)) return 225;
            return typeof(MonoBehaviour).IsAssignableFrom(t) ? 114 : 0;
        }

        static readonly Dictionary<int, System.Type> KnownNumericBuiltin = new Dictionary<int, System.Type>
        {
            [1] = typeof(GameObject),
            [4] = typeof(Transform),
            [222] = typeof(CanvasRenderer),
            [223] = typeof(Canvas),
            [224] = typeof(RectTransform),
            [225] = typeof(CanvasGroup),
        };

        static Dictionary<string, System.Type> builtinByName;
        static List<System.Type> builtinTypeList;

        static void EnsureBuiltinCache()
        {
            if (builtinByName != null) return;
            builtinByName = new Dictionary<string, System.Type>(System.StringComparer.Ordinal);
            builtinTypeList = new List<System.Type>();
            foreach (var t in TypeCache.GetTypesDerivedFrom<Component>())
            {
                if (t == null || t.IsAbstract || t.IsGenericTypeDefinition || !t.IsPublic) continue;
                if (typeof(MonoBehaviour).IsAssignableFrom(t)) continue;
                if (string.IsNullOrEmpty(t.FullName)) continue;
                if ((t.Namespace ?? "").StartsWith("UnityEditor", System.StringComparison.Ordinal)) continue;
                if (!builtinByName.ContainsKey(t.FullName))
                    builtinByName[t.FullName] = t;
                if (t != typeof(RectTransform) && t != typeof(Transform))
                    builtinTypeList.Add(t);
            }
            builtinTypeList.Sort((a, b) => string.Compare(a.Name, b.Name, System.StringComparison.OrdinalIgnoreCase));
        }

        public static IEnumerable<System.Type> BuiltinTypes
        {
            get
            {
                EnsureBuiltinCache();
                return builtinTypeList;
            }
        }

        public static string TypeAddr(System.Type t, string script = null, int ordinal = 0)
        {
            if (t == null) return null;
            if (typeof(MonoBehaviour).IsAssignableFrom(t))
                return script != null ? TypeAddrPure.Format(114, script: script, ordinal: ordinal) : null;
            var cls = ClassIdOf(t);
            if (cls != 0)
                return TypeAddrPure.Format(cls, ordinal: ordinal);
            if (typeof(Component).IsAssignableFrom(t) && !string.IsNullOrEmpty(t.FullName))
                return TypeAddrPure.Format(0, builtin: t.FullName, ordinal: ordinal);
            return null;
        }

        public static string TypeAddr(Object o)
        {
            if (o is GameObject) return "type:1";
            var c = o as Component;
            if (c == null) return null;
            if (c is MonoBehaviour mb)
            {
                var script = MonoScript.FromMonoBehaviour(mb);
                var guid = script != null ? AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(script)) : null;
                return string.IsNullOrEmpty(guid) ? null : "type:114:" + guid;
            }
            return TypeAddr(c.GetType());
        }

        public static string TypeName(string addr) => TypeOf(addr)?.Name ?? addr;

        public static int TypeOrdinalOf(string addr) =>
            TypeAddrPure.TryParse(addr, out _, out _, out _, out var ord) ? ord : 0;

        public static System.Type TypeOf(string addr)
        {
            if (!TypeAddrPure.TryParse(addr, out var cls, out var script, out var builtin, out _)) return null;
            if (!string.IsNullOrEmpty(builtin))
            {
                EnsureBuiltinCache();
                if (builtinByName.TryGetValue(builtin, out var found)) return found;
                foreach (var asm in System.AppDomain.CurrentDomain.GetAssemblies())
                {
                    var t = asm.GetType(builtin, false);
                    if (t != null && typeof(Component).IsAssignableFrom(t))
                    {
                        builtinByName[builtin] = t;
                        return t;
                    }
                }
                return null;
            }
            if (cls == 114 && !string.IsNullOrEmpty(script))
            {
                var mono = AssetDatabase.LoadAssetAtPath<MonoScript>(AssetDatabase.GUIDToAssetPath(script));
                return mono != null ? mono.GetClass() : null;
            }
            return KnownNumericBuiltin.TryGetValue(cls, out var known) ? known : null;
        }

        public static Object GetPartByAddr(GameObject go, string addr)
        {
            if (go == null || string.IsNullOrEmpty(addr)) return null;
            if (addr.StartsWith("src:", System.StringComparison.Ordinal))
            {
                var srcObj = Resolve(addr.Substring(4));
                if (srcObj == null) return null;
                foreach (var part in Parts(go))
                {
                    if (part == srcObj || SourceChain(part).Contains(srcObj))
                        return part;
                }
                return null;
            }
            var t = TypeOf(addr);
            if (t == null) return null;
            if (t == typeof(GameObject)) return go;
            if (t == typeof(Transform)) return go.transform;
            var ordinal = TypeOrdinalOf(addr);
            var comps = go.GetComponents(t);
            return ordinal >= 0 && ordinal < comps.Length ? comps[ordinal] : null;
        }

        public static Transform Counterpart(Transform srcRoot, Transform srcPart, Transform copyRoot)
        {
            var path = new List<int>();
            for (var t = srcPart; t != srcRoot; t = t.parent)
            {
                if (t == null) return null;
                path.Add(t.GetSiblingIndex());
            }
            var c = copyRoot;
            for (var i = path.Count - 1; i >= 0; i--)
            {
                if (path[i] >= c.childCount) return null;
                c = c.GetChild(path[i]);
            }
            return c;
        }

        // Instance-only rules can add a handler to the root or to one of the
        // inherited children. Never modify the source prefab or duplicate an
        // existing component on a bound object.
        internal static void AddParts(GameObject go, List<object> parts, bool inherited, System.Action<string> warn, bool optionalGraphic = false)
        {
            var addedHandler = false;
            foreach (var addr in parts ?? Enumerable.Empty<object>())
            {
                var type = TypeOf(addr.Str());
                if (type == null || type == typeof(RectTransform) || type == typeof(Transform) || type == typeof(GameObject)) continue;
                if (inherited && go.GetComponent(type) != null) continue;
                try
                {
                    if (AddComponentSafe(go, type) == null) warn($"Component {addr} not added on {go.name}");
                    else addedHandler |= typeof(UnityEngine.EventSystems.IEventSystemHandler).IsAssignableFrom(type);
                }
                catch (System.Exception e) { warn($"Component {addr} not added on {go.name}: {e.Message}"); }
            }
            if (!inherited || addedHandler) ConfigureGeneratedInput(go, !inherited, optionalGraphic);
        }

        public static string Add(Dictionary<string, object> answer, string records, Transform holder, out List<GameObject> made, out List<string> kernels, out string problem, Dictionary<string, GameObject> known = null, Dictionary<string, GameObject> created = null)
        {
            made = new List<GameObject>();
            kernels = new List<string>();
            var problems = new List<string>();
            var byKernel = created ?? (known != null ? new Dictionary<string, GameObject>(known) : new Dictionary<string, GameObject>());
            // Nested prefab members use folded file ids. ResolveAll indexes
            // those ids in the host asset as well as ordinary Unity ids.
            var entries = answer.At("added").Arr();
            var sources = ResolveAll(entries.SelectMany(e => e.At("places").Arr().Concat(e.At("members").Arr())
                .Concat(e.At("removals").Arr())
                .Select(p => p.At("source").Str()).Append(e.At("planned").Str())));
            var references = new List<Redirect>();
            GameObject Source(string id) => id != null && sources.TryGetValue(id, out var o) ? o as GameObject : null;
            foreach (var entry in entries)
            {
                var parentGid = entry.At("parent").Str();
                GameObject parent;
                if (byKernel.TryGetValue(parentGid ?? "", out var m)) parent = m;
                else if (parentGid == Holder) parent = holder.gameObject;
                else if (Resolve(parentGid) is GameObject existing) parent = existing;
                else { problems.Add($"{entry.At("key").Str()}: its parent {parentGid} was not made; not made"); continue; }
                GameObject go;
                var template = entry.At("template").Str();
                var copy = entry.At("copy").Str();
                if (copy != null)
                {
                    var src = Resolve(copy) as GameObject;
                    if (src == null) { problems.Add($"{entry.At("key").Str()}: the object to copy does not exist; not made"); continue; }
                    go = Object.Instantiate(src, parent.transform, false);
                    go.name = entry.At("name").Str() ?? src.name;
                    foreach (var member in entry.At("members").Arr())
                    {
                        var part = Source(member.At("source").Str());
                        var mine = part != null ? Counterpart(src.transform, part.transform, go.transform) : null;
                        if (mine == null) { problems.Add($"{member.At("key").Str()}: no counterpart in the copy; not made"); continue; }
                        AddParts(mine.gameObject, member.At("components") as List<object>, true, problems.Add);
                        made.Add(mine.gameObject);
                        kernels.Add(member.At("unity").Str());
                        byKernel[member.At("unity").Str()] = mine.gameObject;
                    }
                }
                else if (template != null)
                {
                    var src = AssetDatabase.LoadAssetAtPath<GameObject>(AssetDatabase.GUIDToAssetPath(template));
                    if (src == null) { problems.Add($"{entry.At("key").Str()}: template {template} does not exist; not made"); continue; }
                    go = (GameObject)PrefabUtility.InstantiatePrefab(src, parent.transform);
                    var planned = entry.At("planned").Str();
                    var at = Source(planned);
                    if (at != null && at != src && PrefabUtility.IsPartOfPrefabInstance(at))
                    {
                        var why = CopyOverrides(at, src, go);
                        if (why != null) problems.Add($"{entry.At("key").Str()}: {why}");
                    }
                    var places = entry.At("places").Arr();
                    var members = places.Count == 0 ? null : MembersOf(go);
                    foreach (var place in places)
                    {
                        var part = Source(place.At("source").Str());
                        // A planned nested instance may live in a different
                        // asset. Project its member onto the instantiated
                        // template before looking it up in this instance.
                        if (part != null && at != null && at != src && IsUnder(part, at))
                            part = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(part, AssetDatabase.GetAssetPath(src));
                        if (part != null && members.TryGetValue(part, out var mine))
                        {
                            AddParts(mine, place.At("components") as List<object>, true, problems.Add);
                            byKernel[place.At("unity").Str()] = mine;
                        }
                        else if (place.At("components").Arr().Count > 0)
                            problems.Add($"{place.At("key").Str()}: no counterpart in the prefab for its components");
                    }
                    if (entry.At("removals").Arr().Count > 0)
                        RemoveDefaults(go, entry, sources, references);
                }
                else
                {
                    go = new GameObject(entry.At("name").Str() ?? "node", typeof(RectTransform));
                    go.transform.SetParent(parent.transform, false);
                }
                // Added children of a prefab instance otherwise land after
                // all inherited siblings, changing draw and input order.
                var index = TargetOp.SiblingIndex(entry);
                if (index >= 0 && go.transform.GetSiblingIndex() != index) go.transform.SetSiblingIndex(index);
                AddParts(go, entry.At("components") as List<object>, template != null || copy != null, problems.Add, entry.At("optionalGraphic").Flag());
                var kernelId = entry.At("unity").Str();
                byKernel[kernelId] = go;
                made.Add(go);
                kernels.Add(kernelId);
            }
            foreach (var removal in entries.SelectMany(e => e.At("removals").Arr()))
                if (removal.At("replacement").Str() is string id &&
                    (!byKernel.TryGetValue(id, out var replacement) || replacement == null))
                    throw new System.InvalidOperationException($"Missing replacement for {removal.At("source").Str()}.");
            RepairReferences(references, byKernel);
            problem = problems.Count > 0 ? string.Join("\n", problems) : null;
            return RememberCleared(answer, records, entries);
        }

        static string CopyOverrides(GameObject at, GameObject template, GameObject go)
        {
            var mods = PrefabUtility.GetPropertyModifications(at);
            if (mods == null || mods.Length == 0) return null;
            var validTargets = new HashSet<Object>();
            foreach (var part in Parts(go))
            {
                foreach (var src in SourceChain(part))
                    validTargets.Add(src);
            }
            var atAssetPath = AssetDatabase.GetAssetPath(at);
            var kept = new List<PropertyModification>();
            var lost = new List<string>();
            foreach (var m in mods)
            {
                if (m == null || m.target == null || !validTargets.Contains(m.target))
                {
                    if (m != null) lost.Add(m.propertyPath);
                    continue;
                }
                var copy = new PropertyModification
                {
                    target = m.target,
                    propertyPath = m.propertyPath,
                    value = m.value,
                    objectReference = m.objectReference,
                };
                if (copy.objectReference != null && IsUnder(copy.objectReference, at))
                {
                    var mapped = Mapped(copy.objectReference, at, go);
                    if (mapped == null) { lost.Add(copy.propertyPath); continue; }
                    copy.objectReference = mapped;
                }
                else if (copy.objectReference != null
                    && !string.IsNullOrEmpty(atAssetPath)
                    && AssetDatabase.GetAssetPath(copy.objectReference) == atAssetPath)
                {
                    var refInTemplate = PrefabUtility.GetCorrespondingObjectFromSource(copy.objectReference);
                    if (refInTemplate != null && validTargets.Contains(refInTemplate))
                        copy.objectReference = refInTemplate;
                    else
                    {
                        lost.Add(copy.propertyPath);
                        continue;
                    }
                }
                kept.Add(copy);
            }
            PrefabUtility.SetPropertyModifications(go, kept.ToArray());
            return lost.Count == 0 ? null : $"overrides not carried over: {string.Join(", ", lost.Distinct())}";
        }

        public static string RemapSwapOverrides(GameObject oldInst, GameObject newInst, List<object> keepOverrides, out List<string> dropped)
        {
            dropped = new List<string>();
            if (oldInst == null || newInst == null) return null;
            var oldMods = PrefabUtility.GetPropertyModifications(oldInst);
            if (oldMods == null || oldMods.Length == 0) return null;

            var keepMap = new Dictionary<(string targetGid, string prop), (string toTargetGid, string toProp)>();
            var keepProps = new HashSet<string>(System.StringComparer.Ordinal);
            if (keepOverrides != null)
            {
                foreach (var entry in keepOverrides)
                {
                    if (entry is string propName)
                    {
                        keepProps.Add(propName);
                        continue;
                    }
                    if (entry is Dictionary<string, object>)
                    {
                        var fromT = entry.At("fromTarget").Str() ?? entry.At("target").Str();
                        var toT = entry.At("toTarget").Str() ?? fromT;
                        var fromP = entry.At("fromProp").Str() ?? entry.At("propertyPath").Str() ?? entry.At("prop").Str() ?? entry.At("property").Str();
                        var toP = entry.At("toProp").Str() ?? fromP;
                        if (!string.IsNullOrEmpty(fromT) && !string.IsNullOrEmpty(fromP))
                            keepMap[(fromT, fromP)] = (toT, toP);
                        else if (!string.IsNullOrEmpty(fromP))
                            keepProps.Add(fromP);
                    }
                }
            }

            static (string relPath, System.Type type, int ordinal) PartKey(Transform root, Object part)
            {
                var partGo = part as GameObject ?? (part as Component)?.gameObject;
                var relPath = partGo != null ? RelativeNamePath(root, partGo.transform) : "";
                var ord = 0;
                if (part is Component comp && partGo != null)
                {
                    ord = System.Array.IndexOf(partGo.GetComponents(comp.GetType()), comp);
                    if (ord < 0) ord = 0;
                }
                return (relPath, part.GetType(), ord);
            }

            var newSourcesByGid = new Dictionary<string, Object>(System.StringComparer.Ordinal);
            var newSourceByPathAndType = new Dictionary<(string relPath, System.Type type, int ordinal), Object>();
            foreach (var part in Parts(newInst))
            {
                var nearestSrc = PrefabUtility.GetCorrespondingObjectFromSource(part);
                if (nearestSrc == null) continue;
                newSourceByPathAndType[PartKey(newInst.transform, part)] = nearestSrc;
                foreach (var s in SourceChain(part))
                {
                    var sg = Gid(s);
                    if (!string.IsNullOrEmpty(sg) && !newSourcesByGid.ContainsKey(sg))
                        newSourcesByGid[sg] = s;
                }
            }

            var oldPartBySource = new Dictionary<Object, (string relPath, System.Type type, int ordinal)>();
            foreach (var part in Parts(oldInst))
            {
                var info = PartKey(oldInst.transform, part);
                foreach (var s in SourceChain(part))
                    if (!oldPartBySource.ContainsKey(s))
                        oldPartBySource[s] = info;
            }

            var kept = new List<PropertyModification>();
            foreach (var m in oldMods)
            {
                if (m == null || m.target == null) continue;
                var srcGid = Gid(m.target) ?? "";
                Object dstTarget = null;
                var dstProp = m.propertyPath;

                if (keepMap.TryGetValue((srcGid, m.propertyPath), out var explicitMap))
                {
                    dstProp = explicitMap.toProp;
                    if (!string.IsNullOrEmpty(explicitMap.toTargetGid))
                        newSourcesByGid.TryGetValue(explicitMap.toTargetGid, out dstTarget);
                }
                else if ((keepMap.Count == 0 && keepProps.Count == 0) || keepProps.Any(p => Under(m.propertyPath, p)))
                {
                    if (oldPartBySource.TryGetValue(m.target, out var info)
                        && newSourceByPathAndType.TryGetValue(info, out var matched))
                        dstTarget = matched;
                }

                if (dstTarget == null)
                {
                    dropped.Add(m.propertyPath);
                    continue;
                }

                var remappedRef = m.objectReference;
                if (remappedRef != null && IsUnder(remappedRef, oldInst))
                {
                    remappedRef = Mapped(remappedRef, oldInst, newInst);
                    if (remappedRef == null) { dropped.Add(m.propertyPath); continue; }
                }
                kept.Add(new PropertyModification
                {
                    target = dstTarget,
                    propertyPath = dstProp,
                    value = m.value,
                    objectReference = remappedRef,
                });
            }

            if (kept.Count > 0)
                PrefabUtility.SetPropertyModifications(newInst, kept.ToArray());
            return dropped.Count == 0 ? null : $"swap dropped {dropped.Count} override(s): {string.Join(", ", dropped.Distinct().Take(6))}";
        }

        static string RelativeNamePath(Transform root, Transform part)
        {
            if (part == null || part == root) return "";
            var segs = new List<string>();
            for (var t = part; t != null && t != root; t = t.parent)
                segs.Add(t.name);
            segs.Reverse();
            return string.Join("/", segs);
        }

        static bool IsUnder(Object o, GameObject root)
        {
            var t = (o as GameObject)?.transform ?? (o as Component)?.transform;
            return t != null && (t == root.transform || t.IsChildOf(root.transform));
        }

        static Object Mapped(Object o, GameObject at, GameObject go)
        {
            if (!IsUnder(o, at)) return null;
            var t = (o as GameObject)?.transform ?? ((Component)o).transform;
            var mine = Counterpart(at.transform, t, go.transform);
            if (mine == null) return null;
            if (o is GameObject) return mine.gameObject;
            var all = t.GetComponents(o.GetType());
            var i = System.Array.IndexOf(all, o);
            var theirs = mine.GetComponents(o.GetType());
            return i >= 0 && i < theirs.Length ? theirs[i] : null;
        }

        public const string Holder = "GlobalObjectId_V1-2-00000000000000000000000000000000-0-0";

        public static List<(string gid, Object part)> Placeholders(List<GameObject> made, List<string> kernels)
            => made.Select((go, i) => (kernels[i], (Object)go)).Where(p => p.Item2 != null && p.Item1 != null).ToList();

        public static string ToAsset(string text, List<(string gid, Object part)> places, string path)
        {
            foreach (var (gid, part) in places)
            {
                if (part == null) continue;
                var inAsset = GidInAsset(part, path);
                if (string.IsNullOrEmpty(inAsset)) continue;
                text = text.Replace(Q + gid + Q, Q + inAsset + Q);
            }
            return text;
        }

        public static string ToScene(string text, List<(string gid, Object part)> places)
        {
            foreach (var (gid, part) in places)
                if (part != null) text = text.Replace(Q + gid + Q, Q + Gid(part) + Q);
            return text;
        }

        public static string AssetGid(GameObject member)
        {
            var source = PrefabUtility.GetCorrespondingObjectFromSource(member);
            return source == null ? null : Gid(source);
        }

        public static string Move(string text, string from, string to, GameObject made)
        {
            if (!Parse(from, out var ft, out var fg, out var ff, out _) || ft != 1 || made == null) return MoveInstance(text, from, to);
            if (text == null || !Parse(to, out var tt, out var tg, out var tf, out _) || tt != 1 || tg != fg) return text;
            return Gids.MoveMembers(text, fg, ff, tf, SourceId(made), Parts(made).Select(SourceId));
        }

        public static string MoveInstance(string text, string from, string to)
        {
            if (text == null || from == null || to == null || from == to) return text;
            text = text.Replace("\"" + from + "\"", "\"" + to + "\"");
            var f = from.Split('-');
            var t = to.Split('-');
            if (f.Length != 5 || t.Length != 5 || f[1] != "2" || f[4] == "0" || f[2] != t[2]) return text;
            return System.Text.RegularExpressions.Regex.Replace(text,
                "\"(" + System.Text.RegularExpressions.Regex.Escape(f[0] + "-2-" + f[2] + "-") + "\\d+-)" + f[4] + "\"",
                m => "\"" + m.Groups[1].Value + t[4] + "\"");
        }
    }
}

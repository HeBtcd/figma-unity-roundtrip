using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static class Apply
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

        // Whether the prefab instance `o` is part of overrides `path` (or a field under it).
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

        static Dictionary<string, Object> MemberMap(string guid)
        {
            var map = new Dictionary<string, Object>();
            var path = AssetDatabase.GUIDToAssetPath(guid);
            var root = path != null && path.EndsWith(".prefab") ? AssetDatabase.LoadAssetAtPath<GameObject>(path) : null;
            if (root == null) return map;
            foreach (var o in Parts(root))
            {
                var id = GlobalObjectId.GetGlobalObjectIdSlow(o);
                if (id.identifierType != 1 || id.targetPrefabId == 0) continue;
                map[$"{id.targetObjectId}/{id.targetPrefabId}"] = o;
                map[$"f{Fold(id.targetPrefabId, id.targetObjectId)}"] = o;
            }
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
                var go = kv.Value as GameObject ?? (kv.Value as Component)?.gameObject;
                var parent = go != null && go.transform.parent != null ? go.transform.parent.gameObject : null;
                var fact = new Dictionary<string, object> { ["parent"] = Gid(parent) };
                var outer = go != null ? PrefabUtility.GetOutermostPrefabInstanceRoot(go) : null;
                var asset = outer != null ? PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(outer) : null;
                if (!string.IsNullOrEmpty(asset)) fact["source"] = AssetDatabase.AssetPathToGUID(asset);
                if (go != null)
                    fact["comps"] = go.GetComponents<Component>()
                        .Where(c => c != null)
                        .Select(c =>
                        {
                            var cid = GlobalObjectId.GetGlobalObjectIdSlow(c);
                            var objId = cid.identifierType == 1 && cid.targetPrefabId != 0
                                ? Fold(cid.targetPrefabId, cid.targetObjectId)
                                : cid.targetObjectId;
                            return new Dictionary<string, object>
                            {
                                ["cls"] = (double)ClassIdOf(c.GetType()),
                                ["object"] = objId.ToString(CultureInfo.InvariantCulture),
                                ["script"] = c is MonoBehaviour mb ? AssetDatabase.TryGetGUIDAndLocalFileIdentifier(MonoScript.FromMonoBehaviour(mb), out var sg, out long _) ? sg : null : null,
                            };
                        }).Cast<object>().ToList();
                out_[kv.Key] = fact;
            }
            return out_;
        }

        public static bool Named(string gid) => gid != null && !gid.Contains("-00000000000000000000000000000000-");

        public static object Read(SerializedProperty p)
        {
            switch (p.propertyType)
            {
                case SerializedPropertyType.Float: return (double)p.floatValue;
                case SerializedPropertyType.Integer: case SerializedPropertyType.LayerMask: return (double)p.longValue;
                case SerializedPropertyType.Enum: return (double)p.intValue;
                case SerializedPropertyType.Boolean: return p.boolValue ? 1.0 : 0.0;
                case SerializedPropertyType.String: return p.stringValue;
                case SerializedPropertyType.Color:
                    var c = p.colorValue;
                    return new Dictionary<string, object> { ["r"] = (double)c.r, ["g"] = (double)c.g, ["b"] = (double)c.b, ["a"] = (double)c.a };
                case SerializedPropertyType.ObjectReference:
                    var o = p.objectReferenceValue;
                    if (o == null) return new Dictionary<string, object> { ["$ref"] = "0" };
                    if (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(o, out var guid, out long fid))
                        return new Dictionary<string, object> { ["$ref"] = fid.ToString(CultureInfo.InvariantCulture), ["guid"] = guid, ["type"] = 3.0 };
                    return new Dictionary<string, object> { ["$ref"] = Gid(o) };
            }
            if (!p.hasChildren) return null;
            var d = new Dictionary<string, object>();
            var it = p.Copy();
            var end = p.GetEndProperty();
            if (it.NextVisible(true))
                while (!SerializedProperty.EqualContents(it, end))
                {
                    d[it.name] = Read(it);
                    if (!it.NextVisible(false)) break;
                }
            return d;
        }

        // A serialized property as a slot of the structural map (Mirror.cs).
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
                case SerializedPropertyType.Integer: case SerializedPropertyType.LayerMask: p.longValue = (long)System.Math.Round(Num(v)); return true;
                case SerializedPropertyType.Enum: p.intValue = (int)System.Math.Round(Num(v)); return true;
                case SerializedPropertyType.Boolean: p.boolValue = v is bool b ? b : Num(v) != 0; return true;
                case SerializedPropertyType.String: p.stringValue = v as string ?? ""; return true;
                case SerializedPropertyType.Color:
                    var c = p.colorValue;
                    p.colorValue = new Color(Part(v, "r", c.r), Part(v, "g", c.g), Part(v, "b", c.b), Part(v, "a", c.a));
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

        static Object Asset(object v)
        {
            var guid = v.At("guid").Str();
            var id = v.At("$ref") is double n ? ((long)n).ToString(CultureInfo.InvariantCulture) : v.At("$ref").Str();
            if (string.IsNullOrEmpty(guid) || id == null || id == "0") return null;
            foreach (var o in AssetDatabase.LoadAllAssetsAtPath(AssetDatabase.GUIDToAssetPath(guid)))
                if (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(o, out _, out long fid) && fid.ToString(CultureInfo.InvariantCulture) == id) return o;
            return null;
        }

        public class Batch
        {
            readonly Dictionary<Object, SerializedObject> objects = new Dictionary<Object, SerializedObject>();
            readonly Dictionary<string, Object> resolved;
            readonly bool useUndo;

            public Batch(Dictionary<string, Object> resolved = null, bool useUndo = true)
            {
                this.resolved = resolved;
                this.useUndo = useUndo;
            }

            void Apply(SerializedObject so)
            {
                if (useUndo) so.ApplyModifiedProperties();
                else so.ApplyModifiedPropertiesWithoutUndo();
            }

            readonly List<(Object o, string path)> touched = new List<(Object, string)>();

            public SerializedProperty Find(string gid, string path)
            {
                var o = resolved != null ? (resolved.TryGetValue(gid, out var r) ? r : null) : Resolve(gid);
                if (o == null) return null;
                if (EditorUtility.IsPersistent(o) && AssetDatabase.GetAssetPath(o).StartsWith("Packages/")) return null;
                if (!objects.TryGetValue(o, out var so)) objects[o] = so = new SerializedObject(o);
                touched.Add((o, path));
                return so.FindProperty(path);
            }

            public void Flush(Object o)
            {
                if (o != null && objects.TryGetValue(o, out var so)) Apply(so);
            }

            public void Done()
            {
                foreach (var so in objects.Values) Apply(so);
                objects.Clear();
                foreach (var (o, path) in touched)
                {
                    if (o == null || !PrefabUtility.IsPartOfPrefabInstance(o)) continue;
                    var src = PrefabUtility.GetCorrespondingObjectFromSource(o);
                    if (src == null) continue;
                    var p = new SerializedObject(o).FindProperty(path);
                    var sp = new SerializedObject(src).FindProperty(path);
                    if (p != null && sp != null && p.prefabOverride && SerializedProperty.DataEquals(p, sp))
                        PrefabUtility.RevertPropertyOverride(p, useUndo ? InteractionMode.UserAction : InteractionMode.AutomatedAction);
                }
                touched.Clear();
            }
        }

        public static bool Revert(string gid, string path, Dictionary<string, Object> resolved = null)
        {
            var o = resolved != null && resolved.TryGetValue(gid, out var r) ? r : Resolve(gid);
            if (o == null) return false;
            if (!PrefabUtility.IsPartOfPrefabInstance(o)) return true;
            var p = new SerializedObject(o).FindProperty(path);
            if (p == null) return false;
            if (p.prefabOverride) PrefabUtility.RevertPropertyOverride(p, InteractionMode.UserAction);
            return true;
        }

        public static bool Driven(Object o, string property) => RoundtripCompanions.IsLocked(o, property);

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

        static readonly Dictionary<int, System.Type> Builtin = new Dictionary<int, System.Type>
        {
            [222] = typeof(CanvasRenderer),
            [223] = typeof(Canvas),
            [224] = typeof(RectTransform),
            [225] = typeof(CanvasGroup),
        };

        public static IEnumerable<System.Type> BuiltinTypes => Builtin.Values.Where(t => t != typeof(RectTransform));

        public static string TypeAddr(System.Type t, string script = null)
        {
            if (t == null) return null;
            if (typeof(MonoBehaviour).IsAssignableFrom(t)) return script != null ? "type:114:" + script : null;
            var cls = ClassIdOf(t);
            return cls != 0 ? "type:" + cls : null;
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

        public static System.Type TypeOf(string addr)
        {
            var a = addr?.Split(':');
            if (a == null || a.Length < 2 || a[0] != "type" || !int.TryParse(a[1], out var cls)) return null;
            if (cls == 1) return typeof(GameObject);
            if (cls == 4) return typeof(Transform);
            if (cls == 114 && a.Length == 3)
            {
                var script = AssetDatabase.LoadAssetAtPath<MonoScript>(AssetDatabase.GUIDToAssetPath(a[2]));
                return script != null ? script.GetClass() : null;
            }
            return Builtin.TryGetValue(cls, out var t) ? t : null;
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

        public static string Add(Dictionary<string, object> answer, string records, Transform holder, out List<GameObject> made, out List<string> kernels, out string problem, Dictionary<string, GameObject> known = null)
        {
            made = new List<GameObject>();
            kernels = new List<string>();
            // Every entry that is not made as planned is reported (Ax3), even when others are made.
            var problems = new List<string>();
            // `known`: objects to put entries under in place of the ones their ids name (an object of a
            // prefab, opened for editing).
            var byKernel = known != null ? new Dictionary<string, GameObject>(known) : new Dictionary<string, GameObject>();
            foreach (var entry in answer.At("added").Arr())
            {
                var parentGid = entry.At("parent").Str();
                // The holder, an object made earlier in this answer (or a place in an instance), or an
                // existing object; a parent that is none of these is reported, never replaced by the holder.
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
                        var part = Resolve(member.At("source").Str()) as GameObject;
                        var mine = part != null ? Counterpart(src.transform, part.transform, go.transform) : null;
                        if (mine == null) { problems.Add($"{member.At("key").Str()}: no counterpart in the copy; not made"); continue; }
                        made.Add(mine.gameObject);
                        kernels.Add(member.At("unity").Str());
                    }
                }
                else if (template != null)
                {
                    var src = AssetDatabase.LoadAssetAtPath<GameObject>(AssetDatabase.GUIDToAssetPath(template));
                    if (src == null) { problems.Add($"{entry.At("key").Str()}: template {template} does not exist; not made"); continue; }
                    go = (GameObject)PrefabUtility.InstantiatePrefab(src, parent.transform);
                    // κ planned a copy of `planned`. When that is an instance of the template nested in
                    // another prefab, the copy carries that prefab's overrides on it, not the bare template.
                    var planned = entry.At("planned").Str();
                    var at = planned != null ? Resolve(planned) as GameObject : null;
                    if (at != null && at != src && PrefabUtility.IsPartOfPrefabInstance(at))
                    {
                        var why = CopyOverrides(at, src, go);
                        if (why != null) problems.Add($"{entry.At("key").Str()}: {why}");
                    }
                    // Members of the instance that other entries go under, found by the object each copies.
                    // One that cannot be found is reported only by the entries that needed it.
                    foreach (var place in entry.At("places").Arr())
                    {
                        var part = Resolve(place.At("source").Str()) as GameObject;
                        Transform mine = null;
                        if (part != null)
                            foreach (var root in new[] { at, src })
                                if (root != null && (mine = Counterpart(root.transform, part.transform, go.transform)) != null) break;
                        if (mine != null) byKernel[place.At("unity").Str()] = mine.gameObject;
                    }
                }
                else
                {
                    go = new GameObject(entry.At("name").Str() ?? "node", typeof(RectTransform));
                    go.transform.SetParent(parent.transform, false);
                    foreach (var addr in entry.At("components").Arr().Select(x => x.Str()))
                    {
                        var t = TypeOf(addr);
                        if (t == null || t == typeof(RectTransform) || t == typeof(Transform) || t == typeof(GameObject)) continue;
                        try { go.AddComponent(t); } catch (System.Exception e) { problems.Add($"{entry.At("key").Str()}: component {addr} not added: {e.Message}"); }
                    }
                }
                var kernelId = entry.At("unity").Str();
                byKernel[kernelId] = go;
                made.Add(go);
                kernels.Add(kernelId);
            }
            problem = problems.Count > 0 ? string.Join("\n", problems) : null;
            return records;
        }

        // The overrides the prefab holding `at` makes on its instance of `template`, applied to `go`, a
        // new instance of the same template. A reference to an object inside `at` is mapped to its
        // counterpart in `go`; a modification that cannot be carried over exactly is not applied and is
        // named. → null when every one was carried.
        static string CopyOverrides(GameObject at, GameObject template, GameObject go)
        {
            var mods = PrefabUtility.GetPropertyModifications(at);
            if (mods == null || mods.Length == 0) return null;
            var templatePath = AssetDatabase.GetAssetPath(template);
            var kept = new List<PropertyModification>();
            var lost = new List<string>();
            foreach (var m in mods)
            {
                if (m.target == null || AssetDatabase.GetAssetPath(m.target) != templatePath) { lost.Add(m.propertyPath); continue; }
                // A reference into `at` maps to the copy; any other object of the prefab holding `at`
                // has no counterpart outside it; an asset of its own (a sprite, a material) is kept.
                if (m.objectReference != null && IsUnder(m.objectReference, at))
                {
                    var mapped = Mapped(m.objectReference, at, go);
                    if (mapped == null) { lost.Add(m.propertyPath); continue; }
                    m.objectReference = mapped;
                }
                else if (m.objectReference != null && AssetDatabase.GetAssetPath(m.objectReference) == AssetDatabase.GetAssetPath(at)) { lost.Add(m.propertyPath); continue; }
                kept.Add(m);
            }
            PrefabUtility.SetPropertyModifications(go, kept.ToArray());
            return lost.Count == 0 ? null : $"overrides of its nested instance not carried over: {string.Join(", ", lost.Distinct())}";
        }

        static bool IsUnder(Object o, GameObject root)
        {
            var t = (o as GameObject)?.transform ?? (o as Component)?.transform;
            return t != null && (t == root.transform || t.IsChildOf(root.transform));
        }

        // The object in `go` at the place `o` has in `at` (same path, same component index).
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
                var inAsset = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(part, path);
                if (inAsset == null) continue;
                text = text.Replace(Q + gid + Q, Q + Gid(inAsset) + Q);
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

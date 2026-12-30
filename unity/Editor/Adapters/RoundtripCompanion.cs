using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    public sealed class RoundtripWrite
    {
        public Object Target { get; }
        public string PropertyPath { get; }
        public Action<SerializedProperty> ApplyValue { get; }

        public RoundtripWrite(Object target, string propertyPath, Action<SerializedProperty> applyValue)
        {
            Target = target;
            PropertyPath = propertyPath;
            ApplyValue = applyValue;
        }
    }

    public sealed class RoundtripNodeContext
    {
        public Object Target { get; }
        public IReadOnlyDictionary<string, object> NodeFacts { get; }

        public string Source { get; }
        readonly Lazy<IReadOnlyList<RoundtripNodeContext>> members;
        public IReadOnlyList<RoundtripNodeContext> Members => members.Value;

        public RoundtripNodeContext(Object target, IReadOnlyDictionary<string, object> nodeFacts)
            : this(target, nodeFacts, null, () => Array.Empty<RoundtripNodeContext>()) { }

        internal RoundtripNodeContext(Object target, IReadOnlyDictionary<string, object> nodeFacts,
            string source, Func<IReadOnlyList<RoundtripNodeContext>> loadMembers)
        {
            Target = target;
            NodeFacts = nodeFacts ?? EmptyFacts;
            Source = source;
            members = new Lazy<IReadOnlyList<RoundtripNodeContext>>(loadMembers);
        }

        internal static UnityEngine.Transform Anchor(Object target) => target is UnityEngine.Component part
            ? part.transform : (target as UnityEngine.GameObject)?.transform;

        internal RoundtripNodeContext Owner(Object target)
        {
            var anchor = Anchor(target);
            if (target == Target || (anchor && anchor == Anchor(Target))) return this;
            foreach (var child in Members)
            {
                var found = child.Owner(target);
                if (found != null) return found;
            }
            return null;
        }

        public object Fact(string path) =>
            path != null && NodeFacts.TryGetValue(path, out var v) ? v : null;

        static readonly IReadOnlyDictionary<string, object> EmptyFacts = new Dictionary<string, object>();
    }

    public interface IRoundtripBindingProvider
    {
        IEnumerable<RoundtripBinding> Bindings { get; }
    }

    public sealed class RoundtripBinding
    {
        public string ScriptGuid { get; }
        public string ReadReference { get; set; }
        public Func<SerializedObject,IReadOnlyDictionary<string,object>,IEnumerable<RoundtripWrite>> RelatedWrites { get; set; }
        public Func<IReadOnlyList<Dictionary<string,object>>,object> ReadMany { get; set; }
        public string Field { get; }
        public IReadOnlyList<string> Properties { get; }
        public Func<IReadOnlyDictionary<string,object>,object> Read { get; }

        public Func<SerializedObject,IReadOnlyDictionary<string,object>,Dictionary<string,object>> WriteGroup { get; }

        public RoundtripBinding(string scriptGuid, string field, Func<IReadOnlyDictionary<string,object>,object> read,
            Func<SerializedObject,IReadOnlyDictionary<string,object>,Dictionary<string,object>> writeGroup, params string[] properties)
            : this(scriptGuid,field,read,properties)
        {
            WriteGroup=writeGroup ?? throw new ArgumentNullException(nameof(writeGroup));
        }

        public RoundtripBinding(string scriptGuid, string field, Func<IReadOnlyDictionary<string,object>,object> read, params string[] properties)
        {
            if (string.IsNullOrWhiteSpace(scriptGuid) || string.IsNullOrWhiteSpace(field) || read == null ||
                properties == null || properties.Length == 0 || properties.Any(string.IsNullOrWhiteSpace) ||
                properties.Distinct().Count() != properties.Length)
                throw new ArgumentException("组件配对声明无效。");
            ScriptGuid = scriptGuid;
            Field = field;
            Properties = Array.AsReadOnly((string[])properties.Clone());
            Read = read;
        }
    }

    public interface IRoundtripCompanion
    {
        bool AppliesTo(Object target);
        bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop);
        bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason);
        void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties);
        void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes);
    }

    public interface IRoundtripLockReasonProvider
    {
        void CollectLocksWithReason(Object target, IReadOnlyDictionary<string, object> nodeFacts, Dictionary<string, string> lockedWithReason);
    }

    public interface IRoundtripFrameConverter
    {
        bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, Vector2? parentSize, Vector2? selfSize, out string reason);
    }

    public abstract class RoundtripCompanion<T> : IRoundtripCompanion where T : Object
    {
        public bool AppliesTo(Object target) => target is T;

        public virtual bool? Accepts(string figmaKind, T target, string propertyPath, SerializedProperty prop) => null;

        public virtual bool TryConvert(string figmaKind, object figmaValue, T target, string propertyPath, SerializedProperty prop, out string reason)
        {
            reason = null;
            return false;
        }

        public virtual void CollectLocks(T target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties) { }

        public virtual void CollectWrites(T target, RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }

        bool? IRoundtripCompanion.Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop) =>
            target is T typed ? Accepts(figmaKind, typed, propertyPath, prop) : null;

        bool IRoundtripCompanion.TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            if (target is T typed)
                return TryConvert(figmaKind, figmaValue, typed, propertyPath, prop, out reason);
            reason = null;
            return false;
        }

        void IRoundtripCompanion.CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties)
        {
            if (target is T typed)
                CollectLocks(typed, nodeFacts, lockedProperties);
        }

        void IRoundtripCompanion.CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes)
        {
            if (ctx?.Target is T typed)
                CollectWrites(typed, ctx, writes);
        }
    }

    public static class RoundtripCompanions
    {
        static List<IRoundtripCompanion> cached;

        static List<IRoundtripCompanion> All
        {
            get
            {
                if (cached != null) return cached;
                var list = new List<IRoundtripCompanion>();
                var types = TypeCache.GetTypesDerivedFrom<IRoundtripCompanion>()
                    .Where(t => t != null && !t.IsAbstract && !t.IsInterface && !t.IsGenericTypeDefinition && t.GetConstructor(Type.EmptyTypes) != null)
                    .OrderBy(t => t.FullName, StringComparer.Ordinal);
                foreach (var t in types)
                {
                    if (Activator.CreateInstance(t) is IRoundtripCompanion inst)
                        list.Add(inst);
                }
                cached = list;
                return cached;
            }
        }

        internal static Dictionary<string,object> PackedFields(Type type)
        {
            var result=new Dictionary<string,object>();
            if (type==null || !typeof(MonoBehaviour).IsAssignableFrom(type)) return result;
            const System.Reflection.BindingFlags flags=System.Reflection.BindingFlags.DeclaredOnly |
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
            for (var c=type;c!=typeof(MonoBehaviour);c=c.BaseType)
                foreach (var f in c.GetFields(flags))
                    if (f.FieldType==typeof(int[]) && !f.IsInitOnly && !f.IsNotSerialized &&
                        (f.IsPublic || f.IsDefined(typeof(SerializeField),false))) result.Add(f.Name,"int[]");
            return result;
        }

        static RoundtripBinding[] bindings;
        internal static IReadOnlyList<RoundtripBinding> Bindings => bindings ??=
            ValidateBindings(All.OfType<IRoundtripBindingProvider>().SelectMany(p=>p.Bindings));

        internal static RoundtripBinding[] ValidateBindings(IEnumerable<RoundtripBinding> input)
        {
            var result = input.OrderBy(b=>b.ScriptGuid,StringComparer.Ordinal).ThenBy(b=>b.Field,StringComparer.Ordinal).ToArray();
            var fields = new HashSet<(string,string)>();
            var properties = new HashSet<(string,string)>();
            foreach(var b in result)
            {
                if (!fields.Add((b.ScriptGuid,b.Field))) throw new InvalidOperationException("组件重复声明读取字段 " + b.Field);
                foreach(var prop in b.Properties)
                    if (!properties.Add((b.ScriptGuid,prop))) throw new InvalidOperationException("组件重复声明写入属性 " + prop);
            }
            return result;
        }

        internal static List<object> BindingRows() => Bindings.Select(b=>(object)new object[]{b.ScriptGuid,b.Field,b.Properties.ToArray()}).ToList();

        internal static Dictionary<string,object> ReadValues(IEnumerable<object> inputs)
        {
            var result = new Dictionary<string,object>();
            foreach(var group in inputs.GroupBy(x=>(id:x.At("id").Str(),script:x.At("script").Str())))
            {
                var id=group.Key.id;
                var parts=group.Select(i=>i.At("part").Obj()).ToList();
                if (!result.ContainsKey(id)) result.Add(id,new Dictionary<string,object>());
                var fields=result[id].Obj();
                foreach(var b in Bindings.Where(b=>b.ScriptGuid==group.Key.script))
                foreach(var value in b.ReadMany==null ? parts.Select(data=>b.Read(data)) : new[]{b.ReadMany(parts)})
                {
                    if (value==null) throw new InvalidOperationException("组件未提供反向值 " + b.Field);
                    void Merge(string key,object v)
                    {
                        if (fields.TryGetValue(key,out var prior) && Json.Write(prior)!=Json.Write(v))
                            throw new InvalidOperationException("多个组件反向写入不同值 " + id + "." + key);
                        fields[key]=v;
                    }
                    if (b.WriteGroup==null) Merge(b.Field,value);
                    else foreach(var pair in value.Obj()) Merge(pair.Key,pair.Value);
                }
            }
            return result;
        }

        internal static RoundtripBinding Binding(Object target,string field,string property)
        {
            if (!(target is MonoBehaviour behaviour) || !target ||
                !Bindings.Any(b=>b.Field==field && b.Properties.Contains(property))) return null;
            var script = MonoScript.FromMonoBehaviour(behaviour);
            if (!script) return null;
            var guid = AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(script));
            return Bindings.SingleOrDefault(b=>b.ScriptGuid==guid && b.Field==field && b.Properties.Contains(property));
        }

        internal static string PrimaryProperty(string target,string field,string property)
        {
            if (!Bindings.Any(b=>b.Field==field && b.Properties.Contains(property))) return property;
            var binding = target.StartsWith("type:",StringComparison.Ordinal)
                ? Bindings.SingleOrDefault(b=>target=="type:114:"+b.ScriptGuid && b.Field==field && b.Properties.Contains(property))
                : Binding(Apply.Resolve(target),field,property);
            return binding?.Properties[0] ?? property;
        }

        public static IEnumerable<IRoundtripCompanion> For(Object target)
        {
            if (target == null) yield break;
            foreach (var c in All)
                if (c.AppliesTo(target)) yield return c;
        }

        static IRoundtripCompanion Owner(string kind,Object target,string path,SerializedProperty prop,out bool? accepts)
        {
            accepts=null;
            IRoundtripCompanion owner=null;
            if (!target || prop==null) return null;
            foreach (var candidate in For(target))
            {
                var verdict=candidate.Accepts(kind,target,path,prop);
                if (!verdict.HasValue) continue;
                if (owner!=null)
                    throw new InvalidOperationException($"属性归属冲突 {target.name}.{path}  {owner.GetType().FullName} / {candidate.GetType().FullName}");
                owner=candidate;
                accepts=verdict;
            }
            return owner;
        }

        public static bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop)
        {
            Owner(figmaKind,target,propertyPath,prop,out var accepts);
            return accepts;
        }

        public static bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason) =>
            TryConvert(figmaKind, figmaValue, target, propertyPath, prop, null, null, out reason);

        public static bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, Vector2? parentSize, Vector2? selfSize, out string reason)
        {
            reason = null;
            if (target == null || prop == null) return false;
            var owner=Owner(figmaKind,target,propertyPath,prop,out var accepts);
            if (accepts==false) { reason="figma"; return false; }
            var handled=false;
            foreach (var c in owner==null ? For(target) : new[]{owner})
            {
                var converted = c is IRoundtripFrameConverter framed &&
                    framed.TryConvert(figmaKind,figmaValue,target,propertyPath,prop,parentSize,selfSize,out reason);
                if (!converted && reason==null)
                    converted=c.TryConvert(figmaKind,figmaValue,target,propertyPath,prop,out reason);
                if (reason!=null) return false;
                if (!converted) continue;
                if (handled) throw new InvalidOperationException("多个组件转换同一属性 " + propertyPath);
                handled=true;
            }
            return handled;
        }

        public static List<(string prop, string reason)> CollectLocksWithReason(Object target, IReadOnlyDictionary<string, object> nodeFacts = null, string fallback = null)
        {
            var result = new List<(string prop, string reason)>();
            if (target == null) return result;
            Dictionary<string, string> map = null;
            HashSet<string> scratch = null;
            foreach (var c in For(target))
            {
                if (c is IRoundtripLockReasonProvider provider)
                {
                    map ??= new Dictionary<string, string>(StringComparer.Ordinal);
                    provider.CollectLocksWithReason(target, nodeFacts, map);
                }
                else
                {
                    scratch ??= new HashSet<string>(StringComparer.Ordinal);
                    scratch.Clear();
                    c.CollectLocks(target, nodeFacts, scratch);
                    if (scratch.Count > 0)
                    {
                        map ??= new Dictionary<string, string>(StringComparer.Ordinal);
                        var defaultReason = fallback ?? c.GetType().Name;
                        foreach (var prop in scratch)
                            if (!map.ContainsKey(prop)) map[prop] = defaultReason;
                    }
                }
            }
            if (map == null || map.Count == 0) return result;
            foreach (var kv in map.OrderBy(k => k.Key, StringComparer.Ordinal))
                result.Add((kv.Key, kv.Value));
            return result;
        }

        public static bool IsLocked(Object target, string propertyPath, IReadOnlyDictionary<string, object> nodeFacts, out string reason)
        {
            reason = null;
            if (target == null || string.IsNullOrEmpty(propertyPath)) return false;
            var locks = CollectLocksWithReason(target, nodeFacts);
            if (locks.Count == 0) return false;
            foreach (var (prop, why) in locks)
            {
                if (prop == propertyPath || propertyPath.StartsWith(prop + ".", StringComparison.Ordinal))
                {
                    reason = why;
                    return true;
                }
            }
            return false;
        }

        public static bool IsLocked(Object target, string propertyPath, IReadOnlyDictionary<string, object> nodeFacts = null) =>
            IsLocked(target, propertyPath, nodeFacts, out _);

        public static List<RoundtripWrite> CollectDynamicWrites(Object target, IReadOnlyDictionary<string, object> nodeFacts = null)
        {
            return CollectDynamicWrites(new RoundtripNodeContext(target, nodeFacts));
        }

        internal static List<RoundtripWrite> CollectDynamicWrites(RoundtripNodeContext ctx)
        {
            var target = ctx.Target;
            var writes = new List<RoundtripWrite>();
            if (target == null) return writes;
            foreach (var c in For(target))
                c.CollectWrites(ctx, writes);
            if (writes.GroupBy(w=>(w.Target,w.PropertyPath)).Any(g=>g.Count()>1))
                throw new InvalidOperationException("组件重复写入同一属性 " + target.name);
            return writes;
        }
    }
}

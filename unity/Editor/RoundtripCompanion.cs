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

        public RoundtripNodeContext(Object target, IReadOnlyDictionary<string, object> nodeFacts)
        {
            Target = target;
            NodeFacts = nodeFacts ?? EmptyFacts;
        }

        public object Fact(string path) =>
            path != null && NodeFacts.TryGetValue(path, out var v) ? v : null;

        static readonly IReadOnlyDictionary<string, object> EmptyFacts = new Dictionary<string, object>();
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

        public static IEnumerable<IRoundtripCompanion> For(Object target)
        {
            if (target == null) yield break;
            foreach (var c in All)
                if (c.AppliesTo(target)) yield return c;
        }

        public static bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop)
        {
            if (target == null || prop == null) return null;
            foreach (var c in For(target))
            {
                var verdict = c.Accepts(figmaKind, target, propertyPath, prop);
                if (verdict.HasValue) return verdict.Value;
            }
            return null;
        }

        public static bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason) =>
            TryConvert(figmaKind, figmaValue, target, propertyPath, prop, null, null, out reason);

        public static bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, Vector2? parentSize, Vector2? selfSize, out string reason)
        {
            reason = null;
            if (target == null || prop == null) return false;
            foreach (var c in For(target))
            {
                if (c is IRoundtripFrameConverter frameConv)
                {
                    if (frameConv.TryConvert(figmaKind, figmaValue, target, propertyPath, prop, parentSize, selfSize, out var frameWhy))
                    {
                        reason = frameWhy;
                        return true;
                    }
                    if (frameWhy != null)
                    {
                        reason = frameWhy;
                        return false;
                    }
                }
                if (c.TryConvert(figmaKind, figmaValue, target, propertyPath, prop, out var why))
                {
                    reason = why;
                    return true;
                }
                if (why != null)
                {
                    reason = why;
                    return false;
                }
            }
            return false;
        }

        public static List<(string prop, string reason)> CollectLocksWithReason(Object target, IReadOnlyDictionary<string, object> nodeFacts = null)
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
                        var defaultReason = c.GetType().Name;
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
            var writes = new List<RoundtripWrite>();
            if (target == null) return writes;
            var ctx = new RoundtripNodeContext(target, nodeFacts);
            foreach (var c in For(target))
                c.CollectWrites(ctx, writes);
            return writes;
        }
    }
}

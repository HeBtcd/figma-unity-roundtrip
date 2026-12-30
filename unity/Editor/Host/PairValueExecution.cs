using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using Map = System.Collections.Generic.Dictionary<string, object>;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed class PairValueExecution : IDisposable
    {
        readonly Workspace workspace;
        readonly string prior;
        readonly Map history;
        readonly Dictionary<(Object,string),List<(RoundtripWrite write,object before,object after)>> related = new();
        public IEnumerable<(RoundtripWrite write,object before,object after)> Related(Object target,string source) =>
            related.TryGetValue((target,source),out var writes) ? writes : Array.Empty<(RoundtripWrite,object,object)>();
        readonly Dictionary<string, (Object target, string property, object expected, bool clear)> checks = new();

        public PairValueExecution(Workspace workspace)
        {
            this.workspace = workspace;
            ValueBaseline.CheckMigration(workspace);
            prior = ValueBaseline.Read(ValueBaseline.StatePath);
            history = ValueBaseline.History(prior);
        }

        void EnsureFresh()
        {
            ValueBaseline.CheckMigration(workspace);
            if (prior != ValueBaseline.Read(ValueBaseline.StatePath))
                throw new InvalidOperationException("同步基线已变化，请重新同步。");
        }

        internal sealed class BlockedChange : InvalidOperationException
        {
            public readonly Leaf source;
            public readonly bool independent;

            public BlockedChange(Leaf source, bool independent, string message) : base(message)
            {
                this.source = source;
                this.independent = independent;
            }
        }

        static Exception Problem(Leaf leaf, string reason) =>
            new BlockedChange(leaf, false, $"无法同步 {leaf.Property}，请核对配对规则。\n{reason}\n{leaf.at ?? leaf.Key}\n{leaf.FieldPath}\n{leaf.Unity}");

        static Exception IndependentChange(Leaf leaf, string path) =>
            new BlockedChange(leaf, true, $"Unity has independent changes.\nunauthorized-change {path}\n{leaf.at ?? leaf.Key}\n{leaf.FieldPath}\n{leaf.Unity}");

        static RoundtripNodeContext Context(Object target, string source, Map facts, Dictionary<string,Object> resolved,
            ILookup<string,object> links)
        {
            return new RoundtripNodeContext(target, facts.At(source).Obj(), source, () =>
            {
                var members = new List<RoundtripNodeContext>();
                var parent = RoundtripNodeContext.Anchor(target);
                foreach (var link in links[source])
                {
                    var key = link.At("source").Str();
                    if (!resolved.TryGetValue(link.At("target").Str(), out var child) || !child)
                        throw new InvalidOperationException("无法定位配对成员 " + key);
                    var anchor = RoundtripNodeContext.Anchor(child);
                    if (!parent || !anchor || anchor == parent || !anchor.IsChildOf(parent)) continue;
                    members.Add(Context(child, key, facts, resolved, links));
                }
                return members.AsReadOnly();
            });
        }

        static bool Overlap(string a,string b) => !string.IsNullOrEmpty(a) && !string.IsNullOrEmpty(b) &&
            (a == b || a.StartsWith(b + ".",StringComparison.Ordinal) || b.StartsWith(a + ".",StringComparison.Ordinal));

        readonly List<SerializedObject> snapshots = new();

        public void Dispose() => ReleaseSnapshots();

        void ReleaseSnapshots()
        {
            foreach (var so in snapshots) so.Dispose();
            snapshots.Clear();
        }

        void Stage(Leaf first, Object target, RoundtripWrite write, List<Leaf> all, Map answer,
            IReadOnlyDictionary<string,object> facts)
        {
            if (write?.Target == null || write.ApplyValue == null || string.IsNullOrEmpty(write.PropertyPath))
                throw Problem(first,"无效的关联写入");
            var source = first.at ?? first.Key;
            var gid = Apply.Gid(write.Target);
            var path = write.PropertyPath;
            var id = Json.Write(new object[]{source,first.Unity,gid,path});
            if (string.IsNullOrEmpty(gid) || RoundtripCompanions.IsLocked(write.Target,path,facts) ||
                all.Any(l=>l.Unity==gid && Overlap(l.Property,path)) ||
                answer.At("suppressed").Arr().Any(s=>s.At("kind").Str()=="claimed" &&
                    s.At("target").Str()==gid && Overlap(s.At("tattr").Str(),path)) ||
                related.Values.SelectMany(list=>list).Any(w=>w.write.Target==write.Target && Overlap(w.write.PropertyPath,path)))
                throw Problem(first,"关联字段被占用 "+path);
            var so = new SerializedObject(write.Target);
            snapshots.Add(so);
            var property=so.FindProperty(path);
            if (property==null || !property.editable) throw Problem(first,"关联字段不可写 "+path);
            var original=Apply.Read(property);
            write.ApplyValue(property);
            var value=Apply.Read(property);
            if (Json.Write(original)!=Json.Write(value) && (history.TryGetValue(id,out var priorValue)
                ? Json.Write(priorValue.At("checkpoint").At("right"))!=Json.Write(original)
                : PrefabUtility.IsPartOfPrefabInstance(write.Target) && Apply.IsOverridden(write.Target,path)))
                throw IndependentChange(first, path);
            if (!related.TryGetValue((target,source),out var writes))
                related.Add((target,source),writes=new List<(RoundtripWrite,object,object)>());
            var planned = new RoundtripWrite(write.Target,path,p=>p.serializedObject.CopyFromSerializedProperty(property));
            writes.Add((planned,original,value));
            checks[id]=(write.Target,path,value,false);
            history[id]=new Map {["rule"]=new Map {["component"]=target.GetType().FullName},["checkpoint"]=new Map {["right"]=value}};
        }

        public void Plan(List<Leaf> leaves, Dictionary<string,Object> resolved, Func<string,string> kindOf, Map facts, Map answer)
        {
            EnsureFresh();
            ReleaseSnapshots();
            related.Clear();
            var managed = new List<Leaf>();
            foreach (var leaf in leaves)
            {
                if (leaf.declarationOnly || string.IsNullOrEmpty(leaf.FieldPath) || string.IsNullOrEmpty(leaf.Property)) continue;
                if (!RoundtripCompanions.Bindings.Any(b => b.Field == leaf.FieldPath && b.Properties.Contains(leaf.Property))) continue;
                if (string.IsNullOrEmpty(leaf.Unity) || !resolved.TryGetValue(leaf.Unity, out var target) || !target)
                    throw Problem(leaf, "无法定位实际目标");
                if (RoundtripCompanions.Binding(target,leaf.FieldPath,leaf.Property) != null) managed.Add(leaf);
            }
            CheckNative(managed, leaves, resolved, kindOf, facts, answer);
            var links = answer.At("members").Arr().ToLookup(m=>m.At("parent").Str());
            foreach (var group in leaves.Where(l=>!l.clear && !l.declarationOnly && !string.IsNullOrEmpty(l.at) &&
                         !string.IsNullOrEmpty(l.Unity) && resolved.ContainsKey(l.Unity)).GroupBy(l=>(l.at,l.Unity)))
            {
                var target = resolved[group.Key.Unity];
                var first = group.First();
                if (!target || group.All(l=>RoundtripCompanions.IsLocked(target,l.Property,facts.At(l.at).Obj()))) continue;
                var context = Context(target,first.at,facts,resolved,links);
                foreach (var write in RoundtripCompanions.CollectDynamicWrites(context))
                {
                    var owner = context.Owner(write.Target);
                    if (owner == null) throw Problem(first,"关联写入超出已配对成员范围");
                    Stage(first,target,write,leaves,answer,owner.NodeFacts);
                }
            }
        }

        void CheckNative(List<Leaf> leaves,List<Leaf> all, Dictionary<string,Object> resolved, Func<string,string> kindOf, Map facts, Map answer)
        {
            if (leaves.Count==0) return;
            foreach(var group in leaves.Where(l=>!l.clear).GroupBy(l=>(source:l.at??l.Key,l.Unity,l.FieldPath)))
            {
                var target=resolved[group.Key.Unity];
                var first=group.First();
                var binding=RoundtripCompanions.Binding(target,first.FieldPath,first.Property);
                if (binding?.WriteGroup==null) continue;
                using var component=new SerializedObject(target);
                var values=binding.WriteGroup(component,facts.At(group.Key.source).Obj());
                if (!new HashSet<string>(group.Select(l=>l.Property)).SetEquals(binding.Properties) ||
                    !new HashSet<string>(values.Keys).SetEquals(binding.Properties))
                    throw Problem(first,"布局配对不完整，存在覆盖冲突");
                if (binding.RelatedWrites!=null)
                    foreach(var write in binding.RelatedWrites(component,values))
                        Stage(first,target,write,all,answer,null);
                foreach(var leaf in group)
                    leaf.mediated=values[leaf.Property] ?? throw Problem(leaf,"布局缺少必要值");
            }
            using var scratch = new Land.Scratch();
            Land.Materialize(leaves,kindOf,resolved,scratch,facts);
            foreach (var leaf in leaves)
            {
                var result=(Land.LandedResolution)leaf.resolution;
                if (result.driven && leaf.mediated!=null) throw Problem(leaf,result.drivenReason ?? "布局字段被接管");
                if (result.driven) continue;
                if (result.Broken || !result.Landed) throw Problem(leaf,result.detail ?? "组件无法写入该属性");
                var id=Json.Write(new object[]{leaf.at ?? leaf.Key,leaf.pair});
                var now=Apply.Read(scratch.ReadProperty(result.target,leaf.Property));
                if (!result.matches && history.TryGetValue(id,out var previous) &&
                    Json.Write(previous.At("checkpoint").At("right"))!=Json.Write(now))
                    throw IndependentChange(leaf, leaf.Property);
                if (leaf.clear)
                {
                    if (history.Remove(id)) checks[id] = (result.target, leaf.Property, null, true);
                    continue;
                }
                var expected=Apply.Read(result.value);
                checks[id]=(result.target,leaf.Property,expected,false);
                history[id]=new Map {["rule"]=new Map {["component"]=result.target.GetType().FullName},
                    ["checkpoint"]=new Map {["right"]=expected}};
            }
        }

        internal static bool Assign(SerializedProperty p, object value)
        {
            if (p == null || !p.editable) return false;
            switch (p.propertyType)
            {
                case SerializedPropertyType.Integer when value is double i && i>=int.MinValue && i<=int.MaxValue && i==Math.Truncate(i):
                    p.intValue=(int)i;
                    return true;
                case SerializedPropertyType.Enum when value is double e && e>=0 && e<p.enumNames.Length && e==Math.Truncate(e):
                    p.enumValueIndex=(int)e;
                    return true;
                case SerializedPropertyType.Boolean when value is bool b: p.boolValue=b; return true;
                case SerializedPropertyType.String when value is string s: p.stringValue=s; return p.stringValue == s;
                case SerializedPropertyType.Float when value is double n:
                    p.doubleValue=n;
                    return p.doubleValue == n;
                case SerializedPropertyType.Enum when value is string name:
                    var index=Array.IndexOf(p.enumNames,name);
                    if (index < 0) return false;
                    p.enumValueIndex=index;
                    return p.enumValueIndex==index;
                default: return false;
            }
        }

        internal static bool? Matches(Land.Scratch snapshot, Object target, string path, object expected)
        {
            var property = snapshot.ReadProperty(target, path);
            if (property == null) return null;
            return Json.Write(Apply.Read(property)) == Json.Write(expected);
        }

        internal void Verify()
        {
            if (checks.Count == 0) return;
            EnsureFresh();
            using var snapshot = new Land.Scratch();
            foreach (var c in checks.Values)
                if (!c.target || (c.clear ? Apply.IsOverridden(c.target, c.property)
                    : Matches(snapshot, c.target, c.property, c.expected) != true))
                    throw new InvalidOperationException("值配对读回不一致，未更新基线。\n" + c.property);
        }

        internal void Commit()
        {
            if (checks.Count == 0) return;
            Verify();
            workspace.Writes?.Track(ValueBaseline.StatePath);
            ValueBaseline.Replace(ValueBaseline.StatePath,prior,Json.Write(history));
        }
    }
}

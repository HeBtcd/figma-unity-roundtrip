using System.Collections.Generic;
using System.Linq;

namespace F2U
{
    class Sketch
    {
        public float w, h;
        public string preview;
        public List<object> items = new List<object>();
    }

    class Frame
    {
        public string id, name;
        public Sketch sketch;
    }

    class Doc
    {
        public string source, name, id;
        public List<Frame> frames = new List<Frame>();

        public static Doc Read(object v) => new Doc
        {
            source = v.At("source").Str(),
            name = v.At("name").Str(),
            id = v.At("id").Str(),
            frames = v.At("frames").Arr().ConvertAll(f => new Frame
            {
                id = f.At("id").Str(),
                name = f.At("name").Str(),
                sketch = new Sketch { w = (float)f.At("w").Num(), h = (float)f.At("h").Num(), preview = f.At("preview").Str() },
            }),
        };
    }

    class TreeNode
    {
        public string id, key, name, type, parent, state, unity, frame, skip, role;
        public List<object> pair;
        public int depth;
        public bool visible = true;
        public bool inComponent;
        public bool inPairedComponent;
        public float x, y, w, h;
        public List<string> names = new List<string>();
        public List<string> scopes = new List<string>();
        public List<string> reaches = new List<string>();
        public List<TreeNode> children = new List<TreeNode>();

        public static List<TreeNode> ReadAll(object answer)
        {
            var all = new List<TreeNode>();
            var byId = new Dictionary<string, TreeNode>();
            foreach (var v in answer.At("nodes").Arr())
            {
                var rect = v.At("rect").Arr();
                var n = new TreeNode
                {
                    id = v.At("id").Str(),
                    key = v.At("key").Str(),
                    name = v.At("name").Str(),
                    type = v.At("type").Str(),
                    parent = v.At("parent").Str(),
                    unity = v.At("unity").Str(),
                    skip = v.At("skip").Str(),
                    role = v.At("role").Str(),
                    pair = v.At("pair") as List<object>,
                    depth = v.At("depth").Int(),
                    visible = v.At("visible").Flag(),
                    x = rect.Count > 3 ? (float)rect[0].Num() : 0,
                    y = rect.Count > 3 ? (float)rect[1].Num() : 0,
                    w = rect.Count > 3 ? (float)rect[2].Num() : 0,
                    h = rect.Count > 3 ? (float)rect[3].Num() : 0,
                    names = v.At("names").Arr().ConvertAll(x => x.At("key").Str()),
                    scopes = v.At("names").Arr().ConvertAll(x => x.At("at").Str()),
                    reaches = v.At("names").Arr().ConvertAll(x => x.At("reach").Str()),
                };
                n.state = n.unity != null ? "paired" : "unpaired";
                n.inComponent = n.type == "COMPONENT" || n.type == "INSTANCE" || n.type == "COMPONENT_SET";
                all.Add(n);
                byId[n.id] = n;
                if (n.parent != null && byId.TryGetValue(n.parent, out var p))
                {
                    p.children.Add(n);
                    n.visible = n.visible && p.visible;
                    n.inComponent = n.inComponent || p.inComponent;
                    if (n.skip == null && p.skip != null) n.skip = p.skip;
                    n.inPairedComponent = p.inPairedComponent || (p.inComponent && p.state == "paired");
                }
            }
            foreach (var n in all)
            {
                var top = n;
                while (top.parent != null && byId.TryGetValue(top.parent, out var p)) top = p;
                n.frame = top.id;
            }
            return all;
        }
    }

    static class TreeScope
    {
        public static bool Own(string scope) => scope == "own" || scope == "only";

        public static string At(TreeNode n, int i) =>
            n != null && i >= 0 && i < n.scopes.Count ? n.scopes[i] : "own";

        public static bool OwnAt(TreeNode n, int i) => Own(At(n, i));

        public static bool Defines(TreeNode n, string key)
        {
            var i = n != null ? n.names.IndexOf(key) : -1;
            return i >= 0 && i < n.reaches.Count && n.reaches[i] == "spec";
        }
    }

    class Field
    {
        public string path, kind, section, label;
        public int sectionOrder;
        public object value;
        public List<Leaf> pairs = new List<Leaf>();
        public List<(string key, List<List<object>> rows)> refs = new List<(string, List<List<object>>)>();

        public static List<Field> ReadAll(object answer) => answer.At("fields").Arr().ConvertAll(f => new Field
        {
            path = f.At("path").Str(),
            kind = f.At("kind").Str(),
            section = f.At("section").Str() ?? "Other",
            label = f.At("label").Str() ?? f.At("path").Str(),
            sectionOrder = f.At("sectionOrder") == null ? 99 : f.At("sectionOrder").Int(),
            value = f.At("value"),
            pairs = f.At("pairs").Arr().ConvertAll(p => new Leaf
            {
                pair = new List<object> { p.At("key"), f.At("path"), p.At("unity"), p.At("property") },
                declared = p.At("declared") as List<object>,
                value = p.At("value"),
            }),
            refs = f.At("refs").Arr().ConvertAll(r => (r.At("key").Str(), r.At("rows").Arr().ConvertAll(x => x.Arr()))),
        });
    }

    enum LeafFault { None, DeadTarget, NoPath, Domain, Value }

    class LeafResolution
    {
        public bool typeRule { get; set; }
        public bool driven { get; set; }
        public bool matches { get; set; }
        public LeafFault fault { get; set; }
        public string detail { get; set; }
        public virtual bool Landed => false;
        public bool Broken => fault != LeafFault.None;
    }

    class Leaf
    {
        public List<object> pair, declared;
        public string at;
        public object value;
        public List<object> box;
        // Remove the override instead of writing: the object takes the value it derives (Ax7 unset).
        public bool clear;
        public LeafResolution resolution { get; set; }
        public string Key => pair[0].Str();
        public string FieldPath => pair[1].Str();
        public string Unity => pair[2].Str();
        public string Property => pair[3].Str();

        public static Leaf Read(object v) => new Leaf
        {
            pair = v.At("pair").Arr(),
            declared = v.At("declared") as List<object>,
            at = v.At("at").Str(),
            value = v.At("value"),
            box = v.At("box") as List<object>,
            clear = v.At("clear") is bool c && c,
        };
    }

    class PreviewLeaf
    {
        public int index;
        public string type, field, property;
        public object value;
        public List<object> box;

        public static PreviewLeaf Read(object v) => new PreviewLeaf
        {
            index = v.At("index").Int(),
            type = v.At("type").Str(),
            field = v.At("field").Str(),
            property = v.At("property").Str(),
            value = v.At("value"),
            box = v.At("box") as List<object>,
        };
    }

    class PreviewAnswer
    {
        public float w, h;
        public string paired;
        public bool skipped;
        public List<object> added = new List<object>();
        public List<PreviewLeaf> leaves = new List<PreviewLeaf>();

        public static PreviewAnswer Read(Dictionary<string, object> answer) => new PreviewAnswer
        {
            w = (float)answer.At("w").Num(),
            h = (float)answer.At("h").Num(),
            paired = answer.At("paired").Str(),
            skipped = answer.At("skipped").Flag(),
            added = answer.At("added").Arr(),
            leaves = answer.At("leaves").Arr().ConvertAll(PreviewLeaf.Read),
        };
    }

    static class FaultReport
    {
        static readonly Dictionary<string, string> Meaning = new Dictionary<string, string>
        {
            ["bad-row"] = "rule row refused",
            ["bad-record"] = "records row refused",
            ["underived"] = "Figma member has no counterpart in the prefab; planned as a plain object (a row for its component member key binds it)",
            ["ambiguous"] = "several Unity objects could match; nothing was paired",
            ["conflict"] = "rules of equal rank disagree; nothing was written or paired",
            ["stale"] = "a record points elsewhere than the current pairing",
            ["mismatch"] = "the instance's prefab is not the one its component is bound to",
            ["missing-part"] = "the Unity object lacks the component a rule writes",
            ["missing-target"] = "a rule or record names a Unity object that does not exist",
            ["awaits-create"] = "has no Unity object yet; Generate creates it",
            ["unplaced"] = "has no Unity object and no parent to create it under",
            ["unplaceable"] = "planned under an existing object that this generation does not write into; not created",
            ["uninstantiable"] = "its counterpart is an inner object of a prefab, which cannot be instantiated; planned as a plain object",
            ["undeclared"] = "a planned write matches no row at the property it writes; not written",
            ["unlowered-clear"] = "a value is no longer set, but its object derives from nothing to take a value from; left as it is",
            ["unpaired-ref"] = "a value refers to a Figma node that has no Unity object; not written",
            ["dead-target"] = "a rule names a Unity object that does not exist",
            ["orphan"] = "a record names a Unity object that no longer exists",
            ["cyclic-derivation"] = "objects derive from each other in a cycle; that derivation is ignored",
            ["dangling-derivation"] = "an object derives from one that is not loaded",
            ["dangling"] = "an object's parent is not loaded",
            ["unreachable"] = "an object is not under any root",
            ["duplicate"] = "two objects share one id; neither is used",
            ["malformed"] = "input that is not well-formed was ignored",
            ["unencodable"] = "the Figma value has no Unity encoding (e.g. no font row); not written",
        };

        public static string Of(Dictionary<string, object> answer, string command)
        {
            var faults = answer.At("faults").Arr();
            if (faults.Count == 0) return null;
            var groups = faults.GroupBy(x => x.At("kind").Str() ?? "?").OrderByDescending(g => g.Count()).ThenBy(g => g.Key);
            var lines = groups.Select(g =>
            {
                var where = g.Select(x => x.At("source").Str() ?? x.At("target").Str() ?? x.At("row").Arr().FirstOrDefault().Str())
                    .Where(x => x != null).Distinct().Take(3).ToList();
                var more = g.Count() > where.Count ? ", ..." : "";
                var meaning = Meaning.TryGetValue(g.Key, out var m) ? " - " + m : "";
                return "  " + g.Key + " x" + g.Count() + meaning + (where.Count > 0 ? " (" + string.Join(", ", where) + more + ")" : "");
            });
            return "Roundtrip " + command + ": " + faults.Count + " fault(s)\n" + string.Join("\n", lines);
        }
    }
}

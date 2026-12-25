using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace F2U
{
    static class TypeAddrPure
    {
        public static bool TryParse(string addr, out int cls, out string script, out string builtin, out int ordinal)
        {
            cls = 0;
            script = null;
            builtin = null;
            ordinal = 0;
            if (string.IsNullOrEmpty(addr) || !addr.StartsWith("type:", StringComparison.Ordinal))
                return false;

            var body = addr.Substring(5);
            var hash = body.IndexOf('#');
            if (hash >= 0)
            {
                var ordStr = body.Substring(hash + 1);
                if (ordStr.Length == 0 || !int.TryParse(ordStr, NumberStyles.None, CultureInfo.InvariantCulture, out ordinal) || ordinal < 0)
                    return false;
                body = body.Substring(0, hash);
            }

            if (body.StartsWith("builtin:", StringComparison.Ordinal))
            {
                var name = body.Substring(8);
                if (!IsValidBuiltinName(name)) return false;
                builtin = name;
                return true;
            }

            var colon = body.IndexOf(':');
            if (colon < 0)
            {
                return body.Length > 0 && int.TryParse(body, NumberStyles.None, CultureInfo.InvariantCulture, out cls);
            }

            var clsPart = body.Substring(0, colon);
            var guidPart = body.Substring(colon + 1);
            if (clsPart.Length == 0 || !int.TryParse(clsPart, NumberStyles.None, CultureInfo.InvariantCulture, out cls))
                return false;
            if (!IsHex32(guidPart)) return false;
            script = guidPart;
            return true;
        }

        public static string Format(int cls, string script = null, string builtin = null, int ordinal = 0)
        {
            string baseAddr;
            if (!string.IsNullOrEmpty(builtin))
                baseAddr = "type:builtin:" + builtin;
            else if (cls == 114 && !string.IsNullOrEmpty(script))
                baseAddr = "type:114:" + script;
            else if (cls > 0)
                baseAddr = "type:" + cls.ToString(CultureInfo.InvariantCulture);
            else
                return null;
            return ordinal > 0 ? baseAddr + "#" + ordinal.ToString(CultureInfo.InvariantCulture) : baseAddr;
        }

        static bool IsHex32(string s)
        {
            if (s == null || s.Length != 32) return false;
            for (var i = 0; i < 32; i++)
            {
                var c = s[i];
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
            }
            return true;
        }

        static bool IsValidBuiltinName(string s)
        {
            if (string.IsNullOrEmpty(s)) return false;
            var c0 = s[0];
            if (!((c0 >= 'A' && c0 <= 'Z') || (c0 >= 'a' && c0 <= 'z') || c0 == '_')) return false;
            for (var i = 1; i < s.Length; i++)
            {
                var c = s[i];
                if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '+'))
                    return false;
            }
            return true;
        }
    }

    class SwapInfo
    {
        public string from, to, toAssetGuid;
        public bool owned;
        public int keepCount, dropCount;

        public static SwapInfo Read(object v)
        {
            if (!(v is Dictionary<string, object>)) return null;
            return new SwapInfo
            {
                from = v.At("from").Str(),
                to = v.At("to").Str(),
                toAssetGuid = v.At("toAssetGuid").Str(),
                owned = v.At("owned").Flag(),
                keepCount = v.At("keepCount").Int(),
                dropCount = v.At("dropCount").Int(),
            };
        }
    }

    class SwapPlan
    {
        public string seed, target, from, to, toAssetGuid;
        public bool owned;
        public List<object> keepOverrides = new List<object>();
        public List<object> dropOverrides = new List<object>();

        public static SwapPlan Read(object v)
        {
            if (!(v is Dictionary<string, object>)) return null;
            return new SwapPlan
            {
                seed = v.At("seed").Str(),
                target = v.At("target").Str(),
                from = v.At("from").Str(),
                to = v.At("to").Str(),
                toAssetGuid = v.At("toAssetGuid").Str(),
                owned = v.At("owned") == null || v.At("owned").Flag(),
                keepOverrides = v.At("keepOverrides").Arr(),
                dropOverrides = v.At("dropOverrides").Arr(),
            };
        }
    }

    class SuppressedEntry
    {
        public string kind, source, attr, target, tattr, by, reason;
        public string rank, winnerRank;

        // The core compares name specificity first, then rule table order.
        // Display both in the same one-based order as the editor.
        static string Priority(object value)
        {
            if (value is List<object> p && p.Count == 2 && p[0] is double && p[1] is double)
                return $"match {p[0].Int() + 1}, table {p[1].Int() + 1}";
            return value is double ? $"rank {value.Int()}" : null;
        }

        public string Explanation
        {
            get
            {
                if (!string.IsNullOrEmpty(reason)) return reason;
                if (kind == "shadowed")
                {
                    var winner = string.IsNullOrEmpty(by) ? "Higher priority rule" : by;
                    return rank != null && winnerRank != null
                        ? $"{winner} ({winnerRank}) takes precedence over {rank}"
                        : $"{winner} takes precedence";
                }
                if (kind == "inherited") return "Inherited from the source component";
                return string.IsNullOrEmpty(by) ? kind : "by " + by;
            }
        }

        public static SuppressedEntry Read(object v)
        {
            if (!(v is Dictionary<string, object>)) return null;
            var byVal = v.At("by");
            return new SuppressedEntry
            {
                kind = v.At("kind").Str(),
                source = v.At("source").Str(),
                attr = v.At("attr").Str(),
                target = v.At("target").Str(),
                tattr = v.At("tattr").Str(),
                by = Leaf.Sources(byVal),
                reason = v.At("reason").Str(),
                rank = Priority(v.At("rank")),
                winnerRank = Priority(v.At("winnerRank")),
            };
        }
    }

    class WrittenOverride
    {
        public string source, target, property;

        public List<string> ToTuple() => new List<string> { source ?? "", target ?? "", property ?? "" };

        public static WrittenOverride Read(object v)
        {
            if (v is List<object> arr && arr.Count >= 3)
            {
                return new WrittenOverride
                {
                    source = arr[0].Str() ?? "",
                    target = arr[1].Str() ?? "",
                    property = arr[2].Str() ?? "",
                };
            }
            if (v is Dictionary<string, object>)
            {
                return new WrittenOverride
                {
                    source = v.At("source").Str() ?? "",
                    target = v.At("target").Str() ?? "",
                    property = v.At("property").Str() ?? v.At("prop").Str() ?? "",
                };
            }
            return null;
        }
    }

    class FrameBox
    {
        public List<object> parent, self;

        public static FrameBox Read(object v)
        {
            if (!(v is Dictionary<string, object>)) return null;
            return new FrameBox
            {
                parent = v.At("parent") as List<object>,
                self = v.At("self") as List<object>,
            };
        }
    }

    sealed class RenderNotice
    {
        public string layer, context, source, target, reason, root;
        public int asset;
        public string Raw => layer + " (" + target + ")  " + reason;
        public string Topic
        {
            get
            {
                // Group by the property a designer can inspect. Keep the
                // complete diagnostic and target identity for each example.
                var s = reason ?? "";
                bool Is(string prefix) => s.StartsWith(prefix, StringComparison.Ordinal);
                if (Is("effects[")) return "Effects";
                if (Is("stroke") || Is("dashPattern") || Is("border weights")) return "Strokes";
                if (Is("fillPaints[") || Is("Multiple image fills")) return "Fills";
                if (Is("mask geometry")) return "Masks";
                if (Is("Linear text gradient")) return "Text gradients";
                if (Is("fillGeometry") || Is("mixed windingRule") || Is("booleanOperation")) return "Vector paths";
                return s;
            }
        }
        public static string Block(IEnumerable<RenderNotice> rows)
        {
            var lines = rows.Select(r => r.Raw).Distinct().ToList();
            return lines.Count == 0 ? "" : "\n\nRendering limits (non-blocking)\n" + string.Join("\n", lines);
        }
    }

    class TargetOp
    {
        public string kind;
        public bool composite;
        public string seed, key, name, parent, after, unity, template;
        public string target, from, to, toAssetGuid;
        public int siblingIndex = -1;
        public string property, source, field;
        public object value;
        public FrameBox frame;
        public List<object> box, declared, components, places;
        public List<object> keepOverrides, dropOverrides;
        public WrittenOverride recordWritten, consumeWritten;

        // Unspecified means append. Zero explicitly inserts before all
        // inherited children of a generated prefab instance.
        public static int SiblingIndex(object v) =>
            v.At("siblingIndex") is double d && d >= 0 && d <= int.MaxValue && d == Math.Truncate(d) ? (int)d : -1;

        public static TargetOp Read(object v)
        {
            if (!(v is Dictionary<string, object>)) return null;
            return new TargetOp
            {
                kind = v.At("kind").Str(),
                composite = v.At("composite").Flag(),
                seed = v.At("seed").Str(),
                key = v.At("key").Str(),
                name = v.At("name").Str(),
                parent = v.At("parent").Str(),
                after = v.At("after").Str(),
                unity = v.At("unity").Str(),
                template = v.At("template").Str(),
                target = v.At("target").Str(),
                from = v.At("from").Str(),
                to = v.At("to").Str(),
                toAssetGuid = v.At("toAssetGuid").Str(),
                siblingIndex = SiblingIndex(v),
                property = v.At("property").Str(),
                source = v.At("source").Str(),
                field = v.At("field").Str(),
                value = v.At("value"),
                box = v.At("box") as List<object>,
                frame = FrameBox.Read(v.At("frame")),
                declared = v.At("declared") as List<object>,
                components = v.At("components") as List<object>,
                places = v.At("places") as List<object>,
                keepOverrides = v.At("keepOverrides") as List<object>,
                dropOverrides = v.At("dropOverrides") as List<object>,
                recordWritten = WrittenOverride.Read(v.At("recordWritten")),
                consumeWritten = WrittenOverride.Read(v.At("consumeWritten")),
            };
        }
    }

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

    class DesignPage
    {
        public string id, name;
        public List<string> roots;
    }

    class Doc
    {
        public string source, name, id, assetDir;
        public List<DesignPage> pages = new List<DesignPage>();
        public List<Frame> frames = new List<Frame>();

        public static Doc Read(object v) => new Doc
        {
            source = v.At("source").Str(),
            assetDir = v.At("assetDir").Str(),
            pages = v.At("pages").Arr().ConvertAll(p => new DesignPage
            {
                id = p.At("id").Str(),
                name = p.At("name").Str(),
                roots = p.At("roots").Arr().ConvertAll(r => r.Str()),
            }),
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
        public string id, key, name, type, parent, state, unity, frame, skip, role, characters;
        public string pass, corrKind, mismatchMaster;
        public SwapInfo swap;
        public bool isInternal;
        public int overrideCount, faultCount, suppressedCount;
        public List<object> pair;
        public int depth;
        public bool visible = true;
        public List<string> assetKeys = new List<string>();
        public bool inComponent;
        public bool inPairedComponent;
        public float x, y, w, h;
        public List<string> names = new List<string>();
        public List<string> scopes = new List<string>();
        public List<(string kind, string label)> scopeLabels = new List<(string, string)>();
        public List<string> reaches = new List<string>();
        public List<TreeNode> children = new List<TreeNode>();
        public string pageId;
        public Sketch localSketch;

        public static List<TreeNode> ReadAll(object answer, Doc doc = null)
        {
            var all = new List<TreeNode>();
            var byId = new Dictionary<string, TreeNode>();
            var pages = new Dictionary<string, string>();
            if (doc != null)
                foreach (var page in doc.pages)
                    foreach (var root in page.roots)
                        if (!string.IsNullOrEmpty(root)) pages[root] = page.id;
            foreach (var v in answer.At("nodes").Arr())
            {
                var rect = v.At("rect").Arr();
                var n = new TreeNode
                {
                    id = v.At("id").Str(),
                    key = v.At("key").Str(),
                    name = v.At("name").Str(),
                    assetKeys = v.At("assetKeys").Arr().ConvertAll(x => x.Str()),
                    characters = v.At("characters").Str(),
                    type = v.At("type").Str(),
                    parent = v.At("parent").Str(),
                    unity = v.At("unity").Str(),
                    skip = v.At("skip").Str(),
                    role = v.At("role").Str(),
                    pass = v.At("pass").Str(),
                    corrKind = v.At("corrKind").Str(),
                    mismatchMaster = v.At("mismatchMaster").Str(),
                    swap = SwapInfo.Read(v.At("swap")),
                    isInternal = v.At("internal").Flag(),
                    overrideCount = v.At("overrideCount").Int(),
                    faultCount = v.At("faultCount").Int(),
                    suppressedCount = v.At("suppressedCount").Int(),
                    pair = v.At("pair") as List<object>,
                    depth = v.At("depth").Int(),
                    visible = v.At("visible").Flag(),
                    x = rect.Count > 3 ? (float)rect[0].Num() : 0,
                    y = rect.Count > 3 ? (float)rect[1].Num() : 0,
                    w = rect.Count > 3 ? (float)rect[2].Num() : 0,
                    h = rect.Count > 3 ? (float)rect[3].Num() : 0,
                    names = v.At("names").Arr().ConvertAll(x => x.At("key").Str()),
                    scopes = v.At("names").Arr().ConvertAll(x => x.At("at").Str()),
                    scopeLabels = v.At("names").Arr().ConvertAll(x => (x.At("kind").Str(), x.At("label").Str())),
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
            // Sections organize canvases. Fit the actual screen to the viewport
            // and keep hit testing in the same coordinates as the screen.
            foreach (var n in all)
            {
                if (n.parent != null && byId.TryGetValue(n.parent, out var p))
                {
                    n.pageId = p.pageId;
                    n.frame = p.type == "SECTION" && n.type == "FRAME" ? n.id : p.frame;
                }
                else
                {
                    pages.TryGetValue(n.id, out n.pageId);
                    n.frame = n.id;
                }
            }
            for (var i = all.Count - 1; i >= 0; --i)
            {
                var n = all[i];
                if (n.frame == null || !byId.TryGetValue(n.frame, out var top) || top.parent == null) continue;
                top.localSketch ??= new Sketch { w = top.w, h = top.h };
                n.x -= top.x;
                n.y -= top.y;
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
        public string path, kind, section, label, overrideSource, displayValue;
        public int sectionOrder;
        public object value;
        public List<Leaf> pairs = new List<Leaf>();
        public List<SuppressedEntry> suppressed = new List<SuppressedEntry>();
        public List<(string key, string label, List<List<object>> rows)> refs = new List<(string, string, List<List<object>>)>();

        public static List<Field> ReadAll(object answer) => answer.At("fields").Arr().ConvertAll(f => new Field
        {
            path = f.At("path").Str(),
            kind = f.At("kind").Str(),
            section = f.At("section").Str() ?? "Other",
            label = f.At("label").Str() ?? f.At("path").Str(),
            overrideSource = f.At("overrideSource").Str(),
            displayValue = f.At("displayValue").Str(),
            sectionOrder = f.At("sectionOrder") == null ? 99 : f.At("sectionOrder").Int(),
            value = f.At("value"),
            pairs = f.At("pairs").Arr().ConvertAll(p => new Leaf
            {
                pair = new List<object> { p.At("key"), f.At("path"), p.At("unity"), p.At("property") },
                declared = p.At("declared") as List<object>,
                declarationOnly = p.Obj()?.ContainsKey("value") != true && !p.At("clear").Flag(),
                contributors = Leaf.Sources(p.At("contributors")),
                value = p.At("value"),
                clear = p.At("clear").Flag(),
            }),
            suppressed = f.At("suppressed").Arr().Select(SuppressedEntry.Read).Where(x => x != null).ToList(),
            refs = f.At("refs").Arr().ConvertAll(r => (r.At("key").Str(), r.At("label").Str(), r.At("rows").Arr().ConvertAll(x => x.Arr()))),
        });
    }

    enum LeafFault { None, DeadTarget, NoPath, Domain, Value }

    class LeafResolution
    {
        public bool typeRule { get; set; }
        public bool driven { get; set; }
        public string drivenReason { get; set; }
        public bool matches { get; set; }
        public LeafFault fault { get; set; }
        public string detail { get; set; }
        public virtual bool Landed => false;
        public bool Broken => fault != LeafFault.None;
    }

    class Leaf
    {
        public List<object> pair, declared;
        public bool declarationOnly;
        public string contributors;

        public static string Sources(object value)
        {
            if (!(value is List<object> sources)) return value as string;
            return string.Join(", ", sources.Select(x =>
                x is List<object> pair && pair.Count == 2 ? $"{pair[0]} · {pair[1]}" : x as string ?? Json.Write(x)));
        }
        public string at;
        public object value;
        public FrameBox frame;
        public List<object> box;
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
            contributors = Sources(v.At("contributors")),
            at = v.At("at").Str(),
            value = v.At("value"),
            box = v.At("box") as List<object>,
            frame = FrameBox.Read(v.At("frame")),
            clear = v.At("clear") is bool c && c,
        };
    }

    class PreviewLeaf
    {
        public int index;
        public string type, field, property;
        public object value;
        public FrameBox frame;
        public List<object> box;
        public bool clear;

        public static PreviewLeaf Read(object v) => new PreviewLeaf
        {
            index = v.At("index").Int(),
            type = v.At("type").Str(),
            field = v.At("field").Str(),
            property = v.At("property").Str(),
            value = v.At("value"),
            box = v.At("box") as List<object>,
            frame = FrameBox.Read(v.At("frame")),
            clear = v.At("clear").Flag(),
        };
    }

    class PreviewAnswer
    {
        public float w, h;
        public string paired;
        public bool skipped;
        public List<object> added = new List<object>();
        public List<PreviewLeaf> leaves = new List<PreviewLeaf>();
        public List<TargetOp> ops = new List<TargetOp>();
        public List<SwapPlan> replaces = new List<SwapPlan>();
        public List<SuppressedEntry> suppressed = new List<SuppressedEntry>();

        public static PreviewAnswer Read(Dictionary<string, object> answer) => new PreviewAnswer
        {
            w = (float)answer.At("w").Num(),
            h = (float)answer.At("h").Num(),
            paired = answer.At("paired").Str(),
            skipped = answer.At("skipped").Flag(),
            added = answer.At("added").Arr(),
            leaves = answer.At("leaves").Arr().ConvertAll(PreviewLeaf.Read),
            ops = answer.At("ops").Arr().Select(TargetOp.Read).Where(x => x != null).ToList(),
            replaces = answer.At("replaces").Arr().Select(SwapPlan.Read).Where(x => x != null).ToList(),
            suppressed = answer.At("suppressed").Arr().Select(SuppressedEntry.Read).Where(x => x != null).ToList(),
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
            ["claimed"] = "the Unity property is locked/driven by a Unity component (e.g. LayoutGroup or TMP AutoSizing); not written",
            ["unowned"] = "a general rule targets an object not owned by this sync; not written",
            ["inherited"] = "the Figma value is inherited from the master component and matches the prefab source; left untouched",
            ["shadowed"] = "a more specific or higher-priority rule took precedence at this property",
            ["unpaired"] = "a rule matched a Figma node that has no paired Unity object; not written",
            ["non-owned-swap"] = "instance component changed, but the paired Unity object is not owned by this sync; swap requires explicit action",
            ["gen-spec-only"] = "a general key rule attempted a spec-only action (pair/none/place/pass); ignored",
            ["missing-fact"] = "the Figma node does not carry a value for the field named by this rule",
            ["shadowed-archetype"] = "a higher-rank component type or custom prefab replaced this generic template layer; generic writes were suppressed",
            ["sealed"] = "inside a bound prefab; absorbed by the prefab's own implementation",
        };

        // Unplaced dependency definitions are expected. Leave them in the
        // raw ledger and keep actual instances and unresolved assets visible.
        static List<object> Actionable(List<object> faults) =>
            faults.Where(f => f.At("kind").Str() != "unplaced" || !f.At("templateOnly").Flag()).ToList();

        public static string Of(Dictionary<string, object> answer, string command)
            => Describe(Actionable(answer.At("faults").Arr()), command);

        // Generation ends with a real document-wide sync. Split the final
        // report for the operator without filtering the plan or its ledger.
        public static string Generation(Dictionary<string, object> answer, out string other, out List<object> fonts)
        {
            other = null;
            fonts = new List<object>();
            var report = answer.At("generationReport");
            if (!(report.At("local") is List<object> local) || !(report.At("outside") is List<object> outside)
                || local.Count + outside.Count != answer.At("faults").Arr().Count)
                return Of(answer, "sync");
            local = Actionable(local);
            outside = Actionable(outside);
            var writes = report.At("outsideWrites").Int();
            if (writes != 0 || outside.Count != 0)
            {
                other = "Elsewhere in the document";
                if (writes != 0) other += $" ({writes} planned writes)";
                if (outside.Count != 0) other += "\n" + Describe(outside, "sync");
            }
            fonts = report.At("fonts").Arr();
            if (fonts.Count == 0) return Describe(local, "sync");
            var heading = fonts.Count == 1 ? "1 font needs mapping" : $"{fonts.Count} fonts need mapping";
            var additional = local.Count - fonts.Sum(f => f.At("count").Int());
            if (additional > 0) heading += $" and {additional} other issues";
            var list = fonts.Select(f => f.At("family").Str() + " / " + f.At("style").Str() + "  ×" + f.At("count").Int());
            return heading + "\n" + string.Join("\n", list) + "\n" + Describe(local, "sync");
        }

        static string Describe(List<object> faults, string command)
        {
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
            return "Figma Unity Roundtrip " + command + ": " + faults.Count + " fault(s)\n" + string.Join("\n", lines);
        }

        public static string SuppressedSummary(IReadOnlyList<SuppressedEntry> suppressed, string command)
        {
            if (suppressed == null || suppressed.Count == 0) return null;
            var groups = suppressed.GroupBy(x => x.kind ?? "?").OrderByDescending(g => g.Count()).ThenBy(g => g.Key);
            var lines = groups.Select(g =>
            {
                var where = g.Select(x => string.IsNullOrEmpty(x.tattr) ? (x.source ?? x.target) : ((x.source ?? x.target) + "->" + x.tattr))
                    .Where(x => !string.IsNullOrEmpty(x)).Distinct().Take(3).ToList();
                var more = g.Count() > where.Count ? ", ..." : "";
                var meaning = Meaning.TryGetValue(g.Key, out var m) ? " - " + m : "";
                return "  " + g.Key + " x" + g.Count() + meaning + (where.Count > 0 ? " (" + string.Join(", ", where) + more + ")" : "");
            });
            return "Figma Unity Roundtrip " + command + ": " + suppressed.Count + " suppressed\n" + string.Join("\n", lines);
        }
    }
}

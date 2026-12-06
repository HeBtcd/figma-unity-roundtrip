using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace F2U
{
    static class Program
    {
        static int failures;

        static void Check(bool ok, string what)
        {
            if (ok) return;
            failures++;
            Console.Error.WriteLine("FAIL " + what);
        }

        static int Main(string[] args)
        {
            if (args.Length < 1) { Console.Error.WriteLine("usage: F2UCheck <transcript.json>..."); return 2; }
            MirrorLaws.Run(Check);
            PureFixLaws.Run(Check);
            string firstLeaves = null;
            foreach (var file in args)
            {
                var finalLeaves = Replay(file);
                if (firstLeaves == null) firstLeaves = finalLeaves;
                else Check(finalLeaves == firstLeaves, $"{file}: final leaves differ from {args[0]}: {finalLeaves} vs {firstLeaves}");
            }
            Console.WriteLine($"F2UCheck: {args.Length} transcript(s), {failures} failures");
            return failures == 0 ? 0 : 1;
        }

        static string Replay(string file)
        {
            var transcript = Json.Parse(File.ReadAllText(file)).Arr();
            Check(transcript.Count >= 2, "transcript must hold a needs round and an objects round");
            int leaves = 0, needs = 0;
            string last = null;
            foreach (var step in transcript)
            {
                var line = step.At("answer").Str();
                var answer = Json.Parse(line);
                var once = Json.Write(answer);
                Check(Json.Write(Json.Parse(once)) == once, "Json.Write is not canonical on: " + line);
                Check(answer.At("ok").Flag(), "kernel answer not ok: " + line);
                foreach (var need in answer.At("needs").Arr()) { needs++; Check(need is string, "a need is not a string"); }
                foreach (var raw in answer.At("leaves").Arr())
                {
                    var leaf = Leaf.Read(raw);
                    leaves++;
                    Check(leaf.pair != null && leaf.pair.Count == 4 && leaf.pair.All(x => x is string), "leaf pair is not four strings: " + Json.Write(raw));
                    Check(!string.IsNullOrEmpty(leaf.Unity), "leaf has no target: " + Json.Write(raw));
                    Check(leaf.declared == null || leaf.declared.Count == 4, "declared row is not four entries: " + Json.Write(raw));
                }
                last = Json.Write(answer.At("leaves"));
            }
            Check(leaves > 0 && needs > 0, $"{file}: vacuous transcript: {leaves} leaves, {needs} needs");
            Console.WriteLine($"F2UCheck {file}: {transcript.Count} answers, {leaves} leaves, {needs} needs");
            return last;
        }
    }

    static class MirrorLaws
    {
        sealed class Slot : IMirrorSlot
        {
            public MirrorShape Shape { get; set; }
            public List<string> N = new List<string>();
            public IReadOnlyList<string> Names => N;
            public Dictionary<string, Slot> F = new Dictionary<string, Slot>();
            public List<Slot> E = new List<Slot>();
            public Func<Slot> Proto;
            public object V;
            public IMirrorSlot Field(string n) => F[n];
            public IMirrorSlot Element(int i) => E[i];
            public void Resize(int c) { while (E.Count > c) E.RemoveAt(E.Count - 1); while (E.Count < c) E.Add(Proto()); }
            public void SetNumber(double v) => V = v;
            public void SetBool(bool v) => V = v;
            public void SetString(string v) => V = v;
            public void SetMember(int i) => V = N[i];
            public void SetColor(double r, double g, double b, double a) => V = new Dictionary<string, object> { ["r"] = r, ["g"] = g, ["b"] = b, ["a"] = a };
            public void SetVector(double[] c) { var d = new Dictionary<string, object>(); for (var i = 0; i < c.Length; i++) d[N[i]] = c[i]; V = d; }
            public object Read() =>
                Shape == MirrorShape.Struct ? N.ToDictionary(k => k, k => F[k].Read())
                : Shape == MirrorShape.List ? (object)E.Select(e => e.Read()).ToList() : V;
        }

        static Func<Slot> TypeOf(Random r, int depth)
        {
            var pick = depth >= 2 ? r.Next(7) : r.Next(9);
            switch (pick)
            {
                case 0: return () => new Slot { Shape = MirrorShape.Number };
                case 1: return () => new Slot { Shape = MirrorShape.Integer };
                case 2: return () => new Slot { Shape = MirrorShape.Bool };
                case 3: return () => new Slot { Shape = MirrorShape.String };
                case 4: { var names = new List<string> { "A", "B_C", "D" }; return () => new Slot { Shape = MirrorShape.Enum, N = new List<string>(names) }; }
                case 5: return () => new Slot { Shape = MirrorShape.Color };
                case 6: return () => new Slot { Shape = MirrorShape.Vector, N = new List<string> { "x", "y" } };
                case 7: { var el = TypeOf(r, depth + 1); return () => new Slot { Shape = MirrorShape.List, Proto = el }; }
                default:
                {
                    var fields = Enumerable.Range(0, 1 + r.Next(3)).Select(i => ("f" + i, TypeOf(r, depth + 1))).ToList();
                    return () => { var s = new Slot { Shape = MirrorShape.Struct }; foreach (var (k, t) in fields) { s.N.Add(k); s.F[k] = t(); } return s; };
                }
            }
        }

        static object ValueOf(Random r, Slot t)
        {
            switch (t.Shape)
            {
                case MirrorShape.Number: return Math.Round(r.NextDouble() * 100, 3);
                case MirrorShape.Integer: return (double)r.Next(-5, 50);
                case MirrorShape.Bool: return r.Next(2) == 1;
                case MirrorShape.String: return "s" + r.Next(100);
                case MirrorShape.Enum: return t.N[r.Next(t.N.Count)];
                case MirrorShape.Color: return new Dictionary<string, object> { ["r"] = r.NextDouble(), ["g"] = r.NextDouble(), ["b"] = r.NextDouble(), ["a"] = r.NextDouble() };
                case MirrorShape.Vector: return new Dictionary<string, object> { ["x"] = r.NextDouble(), ["y"] = r.NextDouble() };
                case MirrorShape.List: return Enumerable.Range(0, r.Next(3)).Select(_ => ValueOf(r, t.Proto())).ToList();
                default: return t.N.ToDictionary(k => k, k => ValueOf(r, t.F[k]));
            }
        }

        static IEnumerable<(Dictionary<string, object> owner, string key, string path)> Fields(object v, string at)
        {
            if (v is Dictionary<string, object> d && !(d.ContainsKey("r") && d.Count == 4) && !(d.ContainsKey("x") && d.Count == 2))
                foreach (var k in d.Keys.ToList())
                {
                    yield return (d, k, at + "." + k);
                    foreach (var x in Fields(d[k], at + "." + k)) yield return x;
                }
            else if (v is List<object> l)
                for (var i = 0; i < l.Count; i++) foreach (var x in Fields(l[i], at + "[" + i + "]")) yield return x;
        }

        public static void Run(Action<bool, string> check)
        {
            int roundTrips = 0, absences = 0, located = 0;
            for (var seed = 1; seed <= 300; seed++)
            {
                var r = new Random(seed);
                Func<Slot> type; do type = TypeOf(r, 0); while (type().Shape != MirrorShape.Struct);
                var value = ValueOf(r, type());
                var slot = type();
                var errors = Mirror.Write(slot, value, "v");
                check(errors.Count == 0, $"mirror seed {seed}: a value of the slot's shape did not land: {string.Join("; ", errors)}");
                check(Json.Write(slot.Read()) == Json.Write(value), $"mirror seed {seed}: read back {Json.Write(slot.Read())}, wrote {Json.Write(value)}");
                roundTrips++;

                var fields = Fields(value, "v").ToList();
                if (fields.Count > 0)
                {
                    var (owner, key, path) = fields[r.Next(fields.Count)];
                    owner.Remove(key);
                    var e = Mirror.Write(type(), value, "v");
                    check(e.Count == 1 && e[0] == path + ": absent", $"mirror seed {seed}: removing {path} gave [{string.Join("; ", e)}], not one absence");
                    absences++;
                    owner[key] = null;
                    var w = Mirror.Write(type(), value, "v");
                    check(w.Any(x => x.StartsWith(path + ":") || x.StartsWith(path + "[") || x.StartsWith(path + ".")), $"mirror seed {seed}: a wrong shape at {path} was not located: [{string.Join("; ", w)}]");
                    located++;
                }
            }
            check(roundTrips > 0 && absences > 50 && located > 50, $"mirror laws vacuous: {roundTrips} round trips, {absences} absences, {located} located");
            Console.WriteLine($"MirrorLaws: {roundTrips} round trips, {absences} absences, {located} wrong shapes");
        }
    }

    static class PureFixLaws
    {
        public static void Run(Action<bool, string> check)
        {
            CheckJson(check);
            CheckVectorAndEffects(check);
            CheckGradientSplit(check);
            CheckTmpAndArgs(check);
            Console.WriteLine("PureFixLaws: Json, VectorMath, EffectMath, GradientMesh, TmpRichText, KernelArgs verified");
        }

        static void CheckJson(Action<bool, string> check)
        {
            var a1 = Json.Arr(null);
            a1.Add("mutated");
            check(Json.Arr(null).Count == 0, "Json.Arr(null) must not share mutable static Empty list");

            foreach (var bad in new[] { "", "[", "{", "\"abc", "\"\\u12\"", "[1x2]", "{\"a\"X1}", "[1,]", "{\"a\":1,}", "1..2", "--1" })
            {
                var threw = false;
                try { Json.Parse(bad); }
                catch (FormatException) { threw = true; }
                check(threw, $"Json.Parse should reject invalid input '{bad}' with FormatException");
            }

            var threwNan = false;
            try { Json.Write(double.NaN); }
            catch (ArgumentException) { threwNan = true; }
            check(threwNan, "Json.Write(NaN) must throw ArgumentException");
        }

        static void CheckVectorAndEffects(Action<bool, string> check)
        {
            var ml4 = FigmaVectorMath.MiterLimitFromAngle(2.0 * Math.Asin(0.25) * 180.0 / Math.PI);
            check(Math.Abs(ml4 - 4.0) < 1e-6, $"MiterLimitFromAngle expected 4.0, got {ml4}");
            check(FigmaVectorMath.MiterLimitFromAngle(0) == 1.0, "MiterLimitFromAngle(0) == 1.0");
            check(FigmaVectorMath.MiterLimitFromAngle(180) == 1.0, "MiterLimitFromAngle(180) == 1.0");
            check(FigmaVectorMath.MiterLimitFromAngle(360) == 1.0, "MiterLimitFromAngle(360) == 1.0");
            check(FigmaVectorMath.MiterLimitFromAngle(double.NaN) == 1.0, "MiterLimitFromAngle(NaN) == 1.0");

            FigmaEffectMath.ComputeInnerShadowBands(0, 0, 100, 50, 250, -120, out var xL, out var xR, out var yB, out var yT);
            check(xL >= 0 && xL <= 100 && xR >= 0 && xR <= 100 && yB >= 0 && yB <= 50 && yT >= 0 && yT <= 50,
                $"InnerShadowBands must clamp to rect: ({xL},{xR},{yB},{yT})");
            check(!FigmaEffectMath.TrySpreadRect(0, 0, 10, 10, -6, out _, out _, out _, out _),
                "TrySpreadRect must reject negative spread larger than half-extent");
            check(FigmaEffectMath.TrySpreadRect(0, 0, 10, 10, -2, out var sx0, out var sy0, out var sx1, out var sy1)
                && sx0 == 2 && sy0 == 2 && sx1 == 8 && sy1 == 8,
                "TrySpreadRect must shrink rect cleanly");
        }

        static void CheckGradientSplit(Action<bool, string> check)
        {
            var verts = new List<GradientVertex>
            {
                new GradientVertex { X = 0, Y = 0, U0x = 0, U0y = 0 },
                new GradientVertex { X = 100, Y = 0, U0x = 1, U0y = 0 },
                new GradientVertex { X = 100, Y = 100, U0x = 1, U0y = 1 },
                new GradientVertex { X = 0, Y = 100, U0x = 0, U0y = 1 },
            };
            var tris = new List<int> { 0, 1, 2, 0, 2, 3 };
            FigmaGradientMesh.SplitTriangles(verts, tris, new[] { 0.25f, 0.5f, 0.75f }, gv => gv.X / 100f);
            check(tris.Count >= 8 * 3, $"SplitTriangles 3 interior stops expected >= 8 tris, got {tris.Count / 3}");
            var hasMid = false;
            foreach (var v in verts) if (Math.Abs(v.X - 50f) < 1e-4f) { hasMid = true; break; }
            check(hasMid, "SplitTriangles must emit interior vertices at stop position 0.5");
        }

        static void CheckTmpAndArgs(Action<bool, string> check)
        {
            var payload = Json.Parse("{\"characters\":\"a<b c d\",\"runs\":[{\"start\":4,\"end\":5,\"style\":{\"fontSize\":24.0}},{\"start\":6,\"end\":7,\"style\":{\"fontWeight\":700.0}}]}");
            var formatted = TmpRichText.Format("text.figma", payload, out var unsupported);
            check(!unsupported && formatted == "a<noparse><</noparse>b <size=24>c</size> <b>d</b>",
                $"TmpRichText gap/escape failed: {formatted}");

            var badPayload = Json.Parse("{\"characters\":\"a<b\",\"runs\":[{\"start\":0,\"end\":3,\"style\":{\"unknownKey\":1}}]}");
            var safeFallback = TmpRichText.Format("text.figma", badPayload, out var badFlag);
            check(badFlag && safeFallback == "a<noparse><</noparse>b",
                $"TmpRichText unsupported style must flag unsupported and escape '<': {safeFallback}");

            var joined = KernelArgs.Join("node", "tools/dir with space/cli.mjs", "a\"b");
            check(joined == "node \"tools/dir with space/cli.mjs\" \"a\\\"b\"",
                $"KernelArgs.Join unexpected: {joined}");
        }
    }
}

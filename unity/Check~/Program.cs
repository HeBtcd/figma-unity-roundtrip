using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace F2U
{
    // Replays a kernel transcript (scripts/wire-transcript.mjs) through the editor's own readers:
    // every answer the kernel wrote must parse with Json, re-serialize canonically, and read into
    // the editor's Leaf model with a four-string pair and a target.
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
            if (args.Length != 1) { Console.Error.WriteLine("usage: F2UCheck <transcript.json>"); return 2; }
            var transcript = Json.Parse(File.ReadAllText(args[0])).Arr();
            Check(transcript.Count >= 2, "transcript must hold a needs round and an objects round");
            int leaves = 0, needs = 0;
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
            }
            Check(leaves > 0 && needs > 0, $"vacuous transcript: {leaves} leaves, {needs} needs");
            Console.WriteLine($"F2UCheck: {transcript.Count} answers, {leaves} leaves, {needs} needs, {failures} failures");
            return failures == 0 ? 0 : 1;
        }
    }
}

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

        // One or more transcripts (one per kernel engine). Each must replay cleanly; with several,
        // their final answers must carry the same leaves, so the editor cannot tell the engines apart.
        static int Main(string[] args)
        {
            if (args.Length < 1) { Console.Error.WriteLine("usage: F2UCheck <transcript.json>..."); return 2; }
            CheckTextCache();
            CheckGids();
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

        // Asset object ids the editor writes must be the ids the kernel's target view emits:
        // the fold values below are backend/unity/ids.mjs `fold` (core/unity-sync.test.mjs ρ R4).
        static void CheckGids()
        {
            const string G = "0123456789abcdef0123456789abcdef";
            string Id(ulong file) => $"\"GlobalObjectId_V1-1-{G}-{file}-0\"";
            Check(Gids.Fold(555, 1021) == 470, "Fold disagrees with ids.mjs fold");
            Check(Gids.Fold(0x8000000000000001UL, 0) == 1, "Fold does not clear the sign bit");
            Check(Gids.Asset(G, 1030, 0) == $"GlobalObjectId_V1-1-{G}-1030-0", "an object outside instances is not named by its own fileID");
            var deep = Gids.FileId(1030, 7000000001);
            Check(deep == Gids.Fold(7000000001, 1030), "FileId does not fold an object reached through an instance");
            Check(Gids.Asset(G, deep, 8000000002) == $"GlobalObjectId_V1-1-{G}-2112737797-0", "a member two levels down is not named the way the kernel names it");
            // A save renumbers instance 555 to 777 (its root's source is 1021): its members move at every depth,
            // the one its source holds through a nested instance included; an unrelated id stays.
            var text = "[" + Id(470) + ", " + Id(6999998508) + ", " + Id(1030) + "]";
            var moved = Gids.MoveMembers(text, G, 470, 244, 1021, new ulong[] { 1021, deep, 0 });
            Check(moved == "[" + Id(244) + ", " + Id(6999998734) + ", " + Id(1030) + "]", "MoveMembers did not follow the renumbered instance: " + moved);
            Check(Gids.MoveMembers(null, G, 470, 244, 1021, new ulong[0]) == null, "MoveMembers does not pass null text through");
        }

        static void CheckTextCache()
        {
            var dir = Path.Combine(Path.GetTempPath(), "f2u-textcache-" + Guid.NewGuid().ToString("N"));
            try
            {
                var emptyKey = TextCache.Store(dir, "");
                Check(emptyKey == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "empty text cache key is not sha256(empty)");
                var key = TextCache.Store(dir, "hello π😀");
                Check(TextCache.Store(dir, "hello π😀") == key, "same text does not stable-hash to the same cache key");
                Check(TextCache.Read(dir, key, "test") == "hello π😀", "cache read does not roundtrip unicode text");
                Check(TextCache.Read(dir, emptyKey, "test") == "", "cache read does not roundtrip empty text");
                Check(Directory.GetFiles(dir, "*.txt").Length == 2, "cache does not dedupe repeated content");
                Check(Directory.GetFiles(dir, "*.tmp").Length == 0, "cache store leaves temporary files behind");
                string missing;
                Check(!TextCache.TryRead(dir, new string('0', 64), out missing), "missing cache key unexpectedly reads");
                var threw = false;
                try { TextCache.Read(dir, new string('0', 64), "test"); }
                catch (InvalidOperationException) { threw = true; }
                Check(threw, "missing cache key does not fail loudly");
            }
            finally
            {
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
            }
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
}

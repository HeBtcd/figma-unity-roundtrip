using System.Collections.Generic;
using System.Linq;

namespace F2U
{
    // GlobalObjectId text as the kernel names objects (engine-free: unity/Check~ compiles it).
    // An object a prefab asset holds through a nested prefab instance is named by its fileID in
    // that file, Fold(instance, fileID in the source asset), with prefab id 0, at every level of
    // nesting (backend/unity/ids.mjs `fold`, the ids ρ emits).
    static class Gids
    {
        public static ulong Fold(ulong a, ulong b) => (a ^ b) & 0x7fffffffffffffffUL;

        // An asset object's fileID: folded when Unity reports it through a nested instance.
        public static ulong FileId(ulong objectId, ulong prefabId) => prefabId != 0 ? Fold(prefabId, objectId) : objectId;

        public static string Asset(string guid, ulong objectId, ulong prefabId) => $"GlobalObjectId_V1-1-{guid}-{FileId(objectId, prefabId)}-0";

        // A save renumbered an instance in an asset: its root went from `fromRoot` to `toRoot`
        // (both fileIDs in the asset). Every member is Fold(instance, its fileID in the source
        // asset), so rewrite each member source x (the root's included) from the old instance to the new.
        public static string MoveMembers(string text, string guid, ulong fromRoot, ulong toRoot, ulong rootSource, IEnumerable<ulong> sources)
        {
            if (text == null) return null;
            ulong was = Fold(fromRoot, rootSource), now = Fold(toRoot, rootSource);
            foreach (var x in sources.Where(x => x != 0).Distinct())
                text = text.Replace("\"" + Asset(guid, Fold(was, x), 0) + "\"", "\"" + Asset(guid, Fold(now, x), 0) + "\"");
            return text;
        }
    }
}

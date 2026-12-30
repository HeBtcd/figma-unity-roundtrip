using System;
using System.Linq;
using System.Collections.Generic;
using System.IO;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace F2U
{
    static class ValueBaseline
    {
        internal static string StatePath => Kernel.ProjectRoot + "/ProjectSettings/F2U.ValueState.json";
        internal static string Read(string path) => File.Exists(path) ? File.ReadAllText(path) : null;

        internal static void CheckMigration(Workspace workspace)
        {
            foreach (var file in new[] { "F2U.ValuePairs.json", "F2U.ValueContext.json" })
            {
                var text = Read(Kernel.ProjectRoot + "/ProjectSettings/" + file);
                if (text == null) continue;
                var data = Json.Parse(text).Obj();
                var key = file == "F2U.ValuePairs.json" ? "rules" : "rates";
                if (data == null || data.ContainsKey(key) && !(data[key] is List<object> { Count: 0 }))
                    throw new InvalidDataException(file + " 包含旧值配置，请由程序迁移后再同步。");
            }
            foreach (var table in workspace.Tables())
                if (workspace.TableAt(table)?.TryGetValue("operators", out var options) == true &&
                    !(options is List<object> { Count: 0 }))
                    throw new InvalidDataException(table + " 包含旧算子，请由程序迁移后再同步。");
        }

        internal static Map History(string text)
        {
            if (text == null) return new Map();
            var map = Json.Parse(text).Obj();
            if (map == null || map.Values.Any(v => v.At("checkpoint").Obj()?.ContainsKey("right") != true))
                throw new InvalidDataException("F2U.ValueState.json 同步基线损坏。");
            return map;
        }

        internal static void Replace(string path, string previous, string next)
        {
            if (Read(path) != previous) throw new InvalidOperationException("配置已变化，请重新核对 " + path);
            if (previous == next) return;
            for (var attempt = 0; ; attempt++)
            {
                var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(tmp,next);
                    if (Read(path) != previous) throw new InvalidOperationException("写入前配置已变更 " + path);
                    if (previous == null) File.Move(tmp,path);
                    else File.Replace(tmp,path,null);
                    return;
                }
                catch (IOException) when (attempt < 4 && Read(path) == previous)
                {
                    System.Threading.Thread.Yield();
                }
                finally { if (File.Exists(tmp)) File.Delete(tmp); }
            }
        }
    }
}

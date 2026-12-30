using System;
using System.Collections.Generic;
using System.Linq;

namespace F2U
{
    readonly struct RowKey : IEquatable<RowKey>
    {
        readonly (string, string, string, string) fields;

        RowKey(List<object> row) => fields =
            (row[0] as string ?? "", row[1] as string ?? "", row[2] as string ?? "", row[3] as string ?? "");

        public static bool TryFrom(List<object> row, out RowKey key)
        {
            key = row?.Count == 4 ? new RowKey(row) : default;
            return row?.Count == 4;
        }

        public bool Equals(RowKey other) => fields.Equals(other.fields);
        public override bool Equals(object obj) => obj is RowKey other && Equals(other);
        public override int GetHashCode() => fields.GetHashCode();
    }

    sealed class RuleTable
    {
        readonly List<List<object>> rows;
        readonly HashSet<RowKey> excluded = new HashSet<RowKey>();

        public RuleTable(List<List<object>> rows, IEnumerable<List<object>> removals)
        {
            this.rows = rows;
            foreach (var row in removals)
                if (RowKey.TryFrom(row, out var key) && row.All(v => v is string)) excluded.Add(key);
        }

        bool Removed(List<object> row) => RowKey.TryFrom(row, out var key) && excluded.Contains(key);

        public IEnumerable<List<object>> Effective => rows.Where(row => !Removed(row));

        public object Patch()
        {
            var all = rows.Cast<object>().ToList();
            if (excluded.Count == 0) return all;
            var remove = rows.Where(Removed).Cast<object>().ToList();
            if (remove.Count == 0) return all;
            return new Dictionary<string, object> { ["rows"] = all, ["remove"] = remove };
        }
    }
}

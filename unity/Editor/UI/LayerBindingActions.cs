using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    sealed partial class RoundtripWindow
    {
        // Keep even dormant declarations so a layer can restore its original mapping.
        IEnumerable<(string table, List<object> row)> ObjectDeclarations()
        {
            foreach (var table in W.Tables())
            {
                if (RoundtripSettings.IsRecords(table)) continue;
                foreach (var r in W.RowsReadOnlyAt(table))
                    if (r.Count == 4 && r[1].Str() == "" && r[3].Str() == ""
                        && r[2].Str()?.StartsWith("GlobalObjectId_V1-1-", System.StringComparison.Ordinal) == true)
                        yield return (table, r);
            }
        }

        bool DocumentEditable(string doc) => CanEditRules && !string.IsNullOrEmpty(doc)
            && RoundtripSettings.SamePath(doc, RoundtripSettings.DocumentRule(W.CurrentDoc))
            && W.IsWriteTarget(doc) && EditorState.CurrentWriteTarget(W, out _) != null;

        void InspectPrefab(string gid)
        {
            var obj = targetPane.JumpToObject(gid);
            if (obj) OnTargetSelected(obj, targetPane.HostAssetPath);
        }

        void ChooseLayerPrefab(TreeNode node, string key, string[] targets, Vector2 anchor)
        {
            var doc = RoundtripSettings.DocumentRule(W.CurrentDoc);
            if (!DocumentEditable(doc))
            {
                Dispatch(EditorCmd.ReportError("Choose Document as the write target in Rules first."));
                return;
            }
            var version = W.WorkspaceVersion;
            var entries = new List<NativePickerPopup.Entry>();
            foreach (var id in targets)
            {
                if (!(Apply.Resolve(id) is GameObject go)) continue;
                entries.Add(new NativePickerPopup.Entry(go.name, AssetDatabase.GetAssetPath(go),
                    AssetPreview.GetMiniThumbnail(go), id));
            }
            var count = foldState.Nodes.Count(x => x.names.Contains(key));
            pickerPopup.Show(anchor, entries, item =>
            {
                if (!DocumentEditable(doc) || version != W.WorkspaceVersion ||
                    treePane.ConflictKey(foldState.FindNode(node.id)) != key) return;
                PairFromLayer(new List<object> { key, "", item.value as string, "" });
            }, caption: $"Choose prefab for {count} {(count == 1 ? "layer" : "layers")}");
        }

        void PairFromLayer(List<object> pair)
        {
            if (!CanEditRules || pair == null || pair.Count != 4) return;
            var gid = pair[2].Str();
            var prefab = pair[1].Str() == "" && pair[3].Str() == ""
                && gid?.StartsWith("GlobalObjectId_V1-1-", System.StringComparison.Ordinal) == true
                && Apply.Resolve(gid) is GameObject go && !go.transform.parent && PrefabUtility.IsPartOfPrefabAsset(go);
            _ = actions.SetPair(pair, true, "Pair");
            if (prefab) InspectPrefab(gid);
        }

        void LayerPrefabMenu(TreeNode node, DropdownMenu menu)
        {
            var doc = RoundtripSettings.DocumentRule(W.CurrentDoc);
            if (string.IsNullOrEmpty(doc)) return;
            var version = W.WorkspaceVersion;
            bool Current() => DocumentEditable(doc) && version == W.WorkspaceVersion && foldState.FindNode(node.id) != null;
            var writable = Current() ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled;
            var declarations = ObjectDeclarations().Where(d => node.names.Contains(d.row[0].Str()));
            var opened = new HashSet<string>();
            foreach (var group in declarations.GroupBy(d => d.row[0].Str()))
            {
                var key = group.Key;
                var index = node.names.IndexOf(key);
                var scope = index < node.scopeLabels.Count ? node.scopeLabels[index].label : null;
                var ids = foldState.Nodes.Where(n => n.names.Contains(key)).Select(n => n.id).ToArray();
                var range = ids.Length == 1 ? "1 layer" : $"{ids.Length} layers";
                var suffix = string.IsNullOrEmpty(scope) ? range : NativeUi.SafeMenuText(scope) + " (" + range + ")";
                var first = true;
                foreach (var (table, row) in group)
                {
                    var gid = row[2].Str();
                    if (!(Apply.Resolve(gid) is GameObject go) || go.transform.parent || !PrefabUtility.IsPartOfPrefabAsset(go)) continue;
                    var title = NativeUi.SafeMenuText(go.name);
                    if (first)
                    {
                        menu.AppendAction("Select " + suffix, _ => treePane.RevealSelection(ids));
                        first = false;
                    }
                    if (opened.Add(gid)) menu.AppendAction("Open " + title, _ => InspectPrefab(gid));
                    var guid = AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(go));
                    if (W.IsLegacyDisabled(row))
                    {
                        if (opened.Add("restore:" + guid))
                            menu.AppendAction($"Restore {title} in this document", _ =>
                            {
                                if (Current() && W.SetPrefabExcluded(guid, false)) RefreshRuleState();
                            }, writable);
                        continue;
                    }
                    var excluded = W.IsRuleExcluded(table, row);
                    var source = RoundtripSettings.SamePath(doc, table) ? "Document" : Path.GetFileNameWithoutExtension(table);
                    var verb = excluded ? "Restore" : "Stop using";
                    menu.AppendAction($"{verb} {title} for {suffix} [{NativeUi.SafeMenuText(source)}]", _ =>
                    {
                        if (Current() && W.SetRuleExcluded(table, row, !excluded)) RefreshRuleState();
                    }, writable);
                }
            }
            if (opened.Count > 0 || BuiltinPrefabMenu(node, menu, doc, version, writable)) menu.AppendSeparator();
        }

        // Scope this choice to the source definition, never its parent or siblings.
        bool BuiltinPrefabMenu(TreeNode node, DropdownMenu menu, string doc, int version, DropdownMenuAction.Status writable)
        {
            if (node.type != "INSTANCE" || !W.Tables().Any(RoundtripSettings.IsBuiltinDefault)) return false;
            var index = node.scopeLabels.FindLastIndex(s => s.kind == "variant" || s.kind == "component");
            if (index < 0 || index >= node.names.Count) return false;
            var key = node.names[index];
            if (string.IsNullOrEmpty(key) || key.StartsWith("~") || key.Contains("/")) return false;
            var subject = node.scopeLabels[index].label;
            if (node.scopeLabels[index].kind == "variant")
            {
                var set = node.scopeLabels.FindLastIndex(s => s.kind == "set");
                if (set > index) subject = node.scopeLabels[set].label + " (" + subject + ")";
            }
            var label = NativeUi.SafeMenuText(subject ?? node.name);
            var expanded = W.TableAt(doc).At("expandComponents").Arr().Contains(key);
            var rows = W.TableAt(RoundtripSettings.RecordsFile(W.CurrentDoc)).At("prefabBindings").At(key).Arr();
            var gid = rows.Select(r => r.Arr()).FirstOrDefault(r => r.Count == 4 && r[0].Str() == key && r[1].Str() == "")?[2].Str();
            var current = string.IsNullOrEmpty(node.unity) ? null : Apply.Resolve(node.unity) as GameObject;
            if (current && !PrefabUtility.IsAnyPrefabInstanceRoot(current))
                menu.AppendAction("Generated as layers", _ => { }, DropdownMenuAction.Status.Disabled);
            else if (!expanded && !string.IsNullOrEmpty(gid) && Apply.Resolve(gid) is GameObject)
                menu.AppendAction("Open " + label + " prefab [Built-in]", _ => InspectPrefab(gid));
            var title = expanded ? "Restore default for " : "Use layers for ";
            menu.AppendAction(title + label + " (next generation in this document)", _ =>
            {
                if (!DocumentEditable(doc) || version != W.WorkspaceVersion) return;
                var before = W.TextOf(doc);
                var table = Workspace.TableOf(before);
                if (before != null && table == null) return;
                if (table != null && table.TryGetValue("expandComponents", out var raw) && !(raw is List<object>)) return;
                var keys = table.At("expandComponents").Arr();
                if (expanded) keys.RemoveAll(k => k.Str() == key);
                else if (!keys.Contains(key)) keys.Add(key);
                var text = Json.WithMember(before ?? "{\"pairs\":[]}", "expandComponents", keys.Count > 0 ? keys : null);
                Undo.IncrementCurrentGroup();
                W.Change(title + label, doc, text, before: before);
                RefreshRuleState();
            }, writable);
            return true;
        }

        void AssetPrefabMenu(string path, DropdownMenu menu)
        {
            var doc = RoundtripSettings.DocumentRule(W.CurrentDoc);
            if (string.IsNullOrEmpty(doc)) return;
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (!asset) return;
            var guid = AssetDatabase.AssetPathToGUID(path);
            var gid = Apply.Gid(asset);
            var keys = new HashSet<string>(ObjectDeclarations().Where(d => d.row[2].Str() == gid).Select(d => d.row[0].Str()));
            var off = W.TableAt(doc).At("useFigmaLayers").Arr().Contains(guid);
            var ids = foldState.Nodes.Where(n => n.mismatchMaster == gid || n.names.Any(keys.Contains)).Select(n => n.id).ToArray();
            if (!off && keys.Count == 0 && ids.Length == 0) return;
            if (ids.Length > 0)
                menu.AppendAction(ids.Length == 1 ? "Select matching layer" : $"Select {ids.Length} matching layers",
                    _ => treePane.RevealSelection(ids));
            var version = W.WorkspaceVersion;
            var title = NativeUi.SafeMenuText(asset.name);
            menu.AppendAction(off ? $"Restore {title} in this document" : $"Stop using {title} throughout this document", _ =>
            {
                if (DocumentEditable(doc) && version == W.WorkspaceVersion && W.SetPrefabExcluded(guid, !off))
                    RefreshRuleState();
            }, DocumentEditable(doc) ? DropdownMenuAction.Status.Normal : DropdownMenuAction.Status.Disabled);
        }
    }
}

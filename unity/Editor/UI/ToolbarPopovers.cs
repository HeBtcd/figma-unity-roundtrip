using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    enum ToolbarPopoverKind
    {
        None,
        Rules,
        Paths,
        Discard,
        Result,
        Export,
    }

    sealed class ToolbarPopovers
    {
        readonly VisualElement root;
        readonly Action onChanged;

        ToolbarPopoverKind activeKind;
        VisualElement veil;
        VisualElement box;
        VisualElement body;

        public ToolbarPopovers(VisualElement root, Action onChanged)
        {
            this.root = root;
            this.onChanged = onChanged;
        }

        public bool IsOpen => veil != null;
        public ToolbarPopoverKind ActiveKind => activeKind;

        public void Toggle(ToolbarPopoverKind kind, Vector2 worldAnchor)
        {
            if (IsOpen && activeKind == kind) Close();
            else Show(kind, worldAnchor);
        }

        public void Close()
        {
            var previous = veil;
            veil = null;
            previous?.RemoveFromHierarchy();
            box = null;
            body = null;
            activeKind = ToolbarPopoverKind.None;
        }

        public void Show(ToolbarPopoverKind kind, Vector2 worldAnchor)
        {
            if (kind == ToolbarPopoverKind.None)
            {
                Close();
                return;
            }
            Close();
            if (root == null) return;

            activeKind = kind;

            veil = new VisualElement { focusable = true, name = "f2u-config-veil" };
            var current = veil;
            veil.AddToClassList("f2u-veil");
            veil.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.target == veil) Close();
            });
            veil.RegisterCallback<DetachFromPanelEvent>(_ => { if (current == veil) Close(); });
            veil.RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.Escape) { Close(); e.StopPropagation(); }
            }, TrickleDown.TrickleDown);

            box = new VisualElement { name = "f2u-config-popup" };
            box.AddToClassList("f2u-popup");
            box.AddToClassList("f2u-config-popup");
            box.style.width = Mathf.Min(Mathf.Max(360f, EditorGUIUtility.singleLineHeight * 24f),
                Mathf.Max(200f, root.contentRect.width - 8f));

            var scroll = new ScrollView { horizontalScrollerVisibility = ScrollerVisibility.Hidden };
            scroll.style.flexGrow = 0f;
            scroll.style.flexShrink = 1f;
            body = new VisualElement();
            body.style.flexShrink = 0f;
            scroll.Add(body);
            box.Add(scroll);

            Rebuild();

            veil.Add(box);
            var local = root.WorldToLocal(worldAnchor);
            box.style.left = local.x;
            box.style.top = local.y;
            void Place(GeometryChangedEvent _)
            {
                if (veil != current) return;
                var r = root.contentRect;
                var bw = box.layout.width;
                var bh = box.layout.height;
                if (float.IsNaN(bw) || float.IsNaN(bh) || float.IsNaN(r.width)) return;
                box.style.left = Mathf.Clamp(local.x, r.xMin, Mathf.Max(r.xMin, r.xMax - bw));
                var y = kind == ToolbarPopoverKind.Result ? local.y - bh : local.y;
                box.style.top = Mathf.Clamp(y, r.yMin, Mathf.Max(r.yMin, r.yMax - bh));
            }
            box.RegisterCallback<GeometryChangedEvent>(Place);
            // Resizing can move the entire popup off-screen without changing its own size.
            veil.RegisterCallback<GeometryChangedEvent>(Place);

            root.Add(veil);
            current.schedule.Execute(() => current.Focus());
        }

        void Rebuild()
        {
            if (body == null) return;
            body.Clear();
            switch (activeKind)
            {
                case ToolbarPopoverKind.Rules: BuildRules(); break;
                case ToolbarPopoverKind.Paths: BuildPaths(); break;
            }
        }

        public void ShowResult(Vector2 anchor, string detail, UnityEngine.Object output,
            System.Collections.Generic.List<object> fonts, Action<string> showLayer, string exportedFile = null,
            Action<string> previewExported = null,
            System.Collections.Generic.List<RenderNotice> notices = null, Func<string[], Action> locate = null)
        {
            if (string.IsNullOrEmpty(detail)) return;
            Show(ToolbarPopoverKind.Result, anchor);
            box.style.width = Mathf.Min(490f, root.contentRect.width - 8f);
            var lines = detail.Split('\n');
            var heading = new Label(lines[0]);
            heading.style.unityFontStyleAndWeight = FontStyle.Bold;
            heading.AddToClassList("f2u-detail");
            body.Add(heading);
            if (fonts?.Count > 0)
            {
                var hint = new Label("Select a layer to map its Font, then save the rule and sync.");
                hint.AddToClassList("f2u-detail");
                body.Add(hint);
                var index = 0;
                foreach (var font in fonts)
                {
                    var id = font.At("nodeId").Str();
                    var row = new VisualElement();
                    row.AddToClassList("f2u-rule-row");
                    var label = new Label(font.At("family").Str() + " / " + font.At("style").Str() + "  ×" + font.At("count").Int());
                    label.AddToClassList("f2u-bar-label");
                    label.tooltip = label.text;
                    row.Add(label);
                    var jump = new Button(() => { Close(); showLayer?.Invoke(id); })
                        { text = "Show layer", name = "f2u-show-font-" + index++ };
                    jump.SetEnabled(!string.IsNullOrEmpty(id) && showLayer != null);
                    row.Add(jump);
                    body.Add(row);
                }
            }
            // Show only notices belonging to this result. Copy details still
            // carries the unabridged diagnostic, including every object ID.
            var rawBlock = notices?.Count > 0 ? RenderNotice.Block(notices) : "";
            var sameReport = rawBlock.Length > 0 && detail.Contains(rawBlock);
            var readableDetail = sameReport ? detail.Replace(rawBlock, "") : detail;
            var more = string.Join("\n", readableDetail.Split('\n').Skip(1 + (fonts?.Count ?? 0)));
            if (more.Length > 0)
            {
                var split = more.IndexOf("Elsewhere in the document", StringComparison.Ordinal);
                var local = split < 0 ? more : more.Substring(0, split).TrimEnd();
                void AddDetails(string title, string text, bool expanded)
                {
                    if (string.IsNullOrWhiteSpace(text)) return;
                    var fold = new Foldout { value = expanded, text = title };
                    // Keep exact identifiers in Copy details without obscuring the layer names.
                    var readable = System.Text.RegularExpressions.Regex.Replace(text, @" \(GlobalObjectId_V1-[\da-fA-F-]+\)  ", "  ");
                    readable = System.Text.RegularExpressions.Regex.Replace(readable, @"\bmaster:([a-f0-9]{8})[a-f0-9]{32}\b", "master:$1…");
                    var detailText = new Label(readable) { tooltip = readable == text ? null : "Copy details includes full object and master IDs." };
                    detailText.AddToClassList("f2u-detail");
                    fold.Add(detailText);
                    body.Add(fold);
                }
                AddDetails("Details", local, !(fonts?.Count > 0));
                if (split >= 0)
                {
                    var rest = more.Substring(split);
                    var end = rest.IndexOf('\n');
                    if (end < 0) body.Add(new Label(rest));
                    else AddDetails(rest.Substring(0, end), rest.Substring(end + 1), false);
                }
            }
            if (sameReport)
            {
                var title = new Label("Check these visual differences in Unity");
                title.AddToClassList("f2u-detail");
                body.Add(title);
                foreach (var topic in notices.GroupBy(n => n.Topic).OrderBy(x => x.Key, StringComparer.Ordinal))
                {
                    var layers = topic.GroupBy(n => n.target).ToList();
                    var fold = new Foldout { value = false, text = topic.Key + " (" + layers.Count + ")" };
                    var built = false;
                    fold.RegisterValueChangedCallback(e =>
                    {
                        if (built || !e.newValue) return;
                        built = true;
                        foreach (var asset in topic.GroupBy(x => x.asset))
                        {
                            var groups = asset.GroupBy(x => x.context).ToList();
                            var rootName = asset.First().root;
                            if (!string.IsNullOrEmpty(rootName) && (groups.Count != 1 || groups[0].Key != rootName))
                            {
                                var caption = new Label(rootName);
                                caption.style.unityFontStyleAndWeight = FontStyle.Bold;
                                caption.style.marginTop = 6;
                                fold.Add(caption);
                            }
                            foreach (var group in groups)
                            {
                                var row = new VisualElement();
                                row.AddToClassList("f2u-rule-row");
                                var label = new Label(group.Key) { tooltip = group.Key + "\n" + string.Join("\n", group.Select(t => t.reason).Distinct()) };
                                label.AddToClassList("f2u-bar-label");
                                row.Add(label);
                                var sources = group.Select(t => t.source).Distinct().ToArray();
                                var jump = locate?.Invoke(sources);
                                if (jump != null)
                                    row.Add(new Button(() => { Close(); jump(); }) {
                                        text = sources.Length == 1 ? "Show layer" : $"Select {sources.Length} layers"
                                    });
                                fold.Add(row);
                            }
                        }
                    });
                    body.Add(fold);
                }
            }
            var buttons = new VisualElement { style = { flexDirection = FlexDirection.Row, justifyContent = Justify.FlexEnd } };
            if (!string.IsNullOrEmpty(exportedFile))
            {
                if (previewExported != null && exportedFile.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                    buttons.Add(new Button(() => { Close(); previewExported(exportedFile); })
                        { text = "Preview in Figma Pane", name = "f2u-preview-exported" });
                buttons.Add(new Button(() => { Close(); EditorUtility.RevealInFinder(exportedFile); })
                    { text = "Show file", name = "f2u-show-file" });
            }
            if (output != null)
                buttons.Add(new Button(() => { Close(); EditorGUIUtility.PingObject(output); })
                    { text = "Locate in Unity", name = "f2u-locate" });
            buttons.Add(new Button(() => { EditorGUIUtility.systemCopyBuffer = detail; Close(); })
                { text = "Copy details", name = "f2u-copy-result" });
            buttons.Add(new Button(Close) { text = "Close", name = "f2u-close-result" });
            box.Add(buttons);
        }

        internal static Vector2 SuggestedParentSize(string prefab)
        {
            // A fixed-size, centered standalone artboard fits its own canvas.
            // For a stretched or offset root the size of its parent is unknown.
            var go = AssetDatabase.LoadAssetAtPath<GameObject>(prefab);
            var center = new Vector2(0.5f, 0.5f);
            if (go != null && go.transform is RectTransform rect && rect.anchorMin == center &&
                rect.anchorMax == center && rect.pivot == center && rect.anchoredPosition == Vector2.zero &&
                rect.rect.width > 0 && rect.rect.height > 0) return rect.rect.size;
            return new Vector2(1920, 1080);
        }

        public void ShowExport(Vector2 anchor, string prefab, Action<string, Vector2, bool, bool, bool, bool> export,
            Func<Vector2, bool, bool, bool, bool, Task<string>> preview = null)
        {
            Show(ToolbarPopoverKind.Export, anchor);
            var name = Path.GetFileNameWithoutExtension(prefab);
            AddSectionHeader("Export " + name, null);
            var hint = new Label("Export static frames, text and solid colors. A restore bundle also includes standalone PNG and JPEG sprites. Scripts and live layout stay in Unity.")
                { tooltip = prefab };
            hint.AddToClassList("f2u-detail");
            body.Add(hint);

            var viewport = new Vector2Field("Parent size") { value = SuggestedParentSize(prefab),
                name = "f2u-export-viewport", tooltip = "Width and height of the parent in Unity UI units. Required to place a stretched or centered root." };
            body.Add(viewport);
            var resize = new Toggle("Clamp small sizes to Figma minimums") { name = "f2u-export-resize" };
            var wrap = new Toggle("Wrap text layers that have children") { name = "f2u-export-wrap" };
            var unused = new Toggle("Skip and report stale Prefab overrides") { name = "f2u-export-unused" };
            var bundle = new Toggle("Include restore manifest and standalone sprites") { name = "f2u-export-bundle" };
            foreach (var toggle in new[] { resize, wrap, unused, bundle })
            {
                toggle.AddToClassList("f2u-export-option");
                body.Add(toggle);
            }

            var previewLabel = new Label(preview != null ? "Planning export…" : "") { name = "f2u-export-preview" };
            previewLabel.AddToClassList("f2u-export-preview");
            if (preview == null) previewLabel.style.display = DisplayStyle.None;
            body.Add(previewLabel);

            var dir = Path.Combine(Kernel.WorkDirectory, "Exports");
            var destination = Path.Combine(dir, name + ".design.json");
            for (int i = 2; File.Exists(destination) || File.Exists(destination + ".meta"); i++)
                destination = Path.Combine(dir, name + "-" + i + ".design.json");
            var output = new TextField { name = "f2u-export-output", value = destination };
            output.AddToClassList("f2u-grow");
            var file = new VisualElement { style = { flexDirection = FlexDirection.Row, alignItems = Align.Center, marginTop = 6 } };
            file.Add(output);
            file.Add(new Button(() =>
            {
                var path = EditorUtility.SaveFilePanel("New Figma design file", Directory.Exists(dir) ? dir : Kernel.ProjectRoot, name + ".design", "json");
                if (!string.IsNullOrEmpty(path)) output.value = path;
            }) { text = "Browse…" });
            body.Add(file);
            var warning = new Label();
            warning.AddToClassList("f2u-error-text");
            body.Add(warning);

            var buttons = new VisualElement { style = { flexDirection = FlexDirection.Row, justifyContent = Justify.FlexEnd } };
            buttons.Add(new Button(Close) { text = "Cancel" });
            var save = new Button(() =>
            {
                var path = output.value;
                Close();
                export(path, viewport.value, resize.value, wrap.value, unused.value, bundle.value);
            }) { text = "Export design", name = "f2u-export-confirm" };
            buttons.Add(save);
            body.Add(buttons);
            var previewSeq = 0;
            async void RefreshPreview()
            {
                if (preview == null) return;
                var size = viewport.value;
                if (!(size.x > 0f && size.y > 0f && !float.IsInfinity(size.x) && !float.IsInfinity(size.y)))
                {
                    previewLabel.text = "Enter a positive parent size to preview export.";
                    return;
                }
                var seq = ++previewSeq;
                previewLabel.text = "Checking export plan…";
                try
                {
                    var text = await preview(size, resize.value, wrap.value, unused.value, bundle.value);
                    if (seq != previewSeq || previewLabel.panel == null) return;
                    previewLabel.text = text;
                }
                catch (Exception ex)
                {
                    if (seq != previewSeq || previewLabel.panel == null) return;
                    previewLabel.text = "Blocked: " + ex.Message;
                }
            }
            void Validate()
            {
                var path = output.value;
                output.tooltip = path;
                var size = viewport.value;
                var bundleConflict = bundle.value && !string.IsNullOrWhiteSpace(path)
                    && (string.Equals(Path.GetFileName(path), "manifest.json", StringComparison.OrdinalIgnoreCase)
                        || File.Exists(Path.Combine(Path.GetDirectoryName(path) ?? "", "manifest.json")));
                var issue = !(size.x > 0f && size.y > 0f && !float.IsInfinity(size.x) && !float.IsInfinity(size.y))
                    ? "Enter a positive parent size."
                    : string.IsNullOrWhiteSpace(path) || !path.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
                    ? "Choose a new .json file."
                    : File.Exists(path) || File.Exists(path + ".meta") ? "Choose a new name. This asset exists."
                    : bundleConflict ? "Reserve manifest.json for the bundle. Choose a new folder or another design name." : null;
                warning.text = issue;
                warning.style.display = issue == null ? DisplayStyle.None : DisplayStyle.Flex;
                save.SetEnabled(issue == null);
            }
            output.RegisterValueChangedCallback(_ => Validate());
            viewport.RegisterValueChangedCallback(_ => { Validate(); RefreshPreview(); });
            resize.RegisterValueChangedCallback(_ => RefreshPreview());
            wrap.RegisterValueChangedCallback(_ => RefreshPreview());
            unused.RegisterValueChangedCallback(_ => RefreshPreview());
            bundle.RegisterValueChangedCallback(_ => { Validate(); RefreshPreview(); });
            Validate();
            RefreshPreview();
        }

        public void ShowDiscard(Vector2 anchor, Action discard)
        {
            var paths = EditorState.PendingRulePaths();
            if (paths.Count == 0) return;
            Show(ToolbarPopoverKind.Discard, anchor);
            AddSectionHeader("Discard unsaved rule edits?", null);
            foreach (var path in paths)
            {
                var file = new Label(path) { tooltip = path };
                file.AddToClassList("f2u-rule-path");
                body.Add(file);
            }
            var row = new VisualElement { style = { flexDirection = FlexDirection.Row, justifyContent = Justify.FlexEnd } };
            row.Add(new Button(Close) { text = "Cancel", name = "f2u-discard-cancel" });
            row.Add(new Button(() =>
            {
                Close();
                // Recheck after a focus change or Undo. Never discard an unseen file.
                if (paths.SequenceEqual(EditorState.PendingRulePaths())) discard();
                else ShowDiscard(anchor, discard);
            }) { text = "Discard edits", name = "f2u-discard-confirm" });
            body.Add(row);
        }

        public void ShowRuleOrigin(Vector2 anchor, PagerBinding binding)
        {
            Show(ToolbarPopoverKind.Rules, anchor);
            var origin = new VisualElement();
            origin.AddToClassList("f2u-origin");
            var label = new Label(binding.displayTitle);
            label.AddToClassList("f2u-name");
            label.style.unityFontStyleAndWeight = FontStyle.Bold;
            origin.Add(label);
            var table = binding.ruleTitle + (binding.writable ? " (write target)" : " (inherited)");
            origin.Add(new Label(table) { tooltip = binding.ruleTable });
            var explanation = new Label(binding.writable
                ? "Unbind removes this rule. A lower priority rule may then apply."
                : "This rule comes from another table. Edits go to the write target below.");
            explanation.AddToClassList("f2u-detail");
            origin.Add(explanation);
            if (!string.IsNullOrEmpty(binding.leaf.contributors))
            {
                var sources = new Label("Shared " + (binding.leaf.clear ? "clear" : "write")
                    + " from " + binding.leaf.contributors);
                sources.AddToClassList("f2u-detail");
                origin.Add(sources);
            }
            var value = Json.Write(binding.leaf.declared ?? binding.leaf.pair);
            var declaration = new Label(value) { name = "f2u-origin-row", tooltip = value };
            declaration.AddToClassList("f2u-detail");
            var details = new Foldout { text = "Rule declaration", value = false };
            details.Add(declaration);
            origin.Add(details);
            body.Insert(0, origin);
        }

        public System.Collections.Generic.List<object> PrefabConflicts;
        public Action<string, string> ChoosePrefab;

        void ShowPrefabConflicts(Workspace w, string docRule)
        {
            if (PrefabConflicts == null || PrefabConflicts.Count == 0 || string.IsNullOrEmpty(docRule)) return;
            var heading = false;
            var writable = w.IsWriteTarget(docRule) && EditorState.Writable(docRule);
            foreach (var conflict in PrefabConflicts)
            {
                var key = conflict.At("key").Str();
                if (w.RowsAt(docRule).Any(r => r[0].Str() == key && r[1].Str() == "" && r[3].Str() == "" && conflict.At("targets").Arr().Contains(r[2]))) continue;
                var candidates = conflict.At("targets").Arr().Select(x => x.Str()).Select(id =>
                    (id, go: Apply.Resolve(id) as GameObject)).ToList();
                if (candidates.Count < 2 || candidates.Any(x => !x.go || !PrefabUtility.IsPartOfPrefabAsset(x.go))) continue;
                if (!heading) AddSectionHeader("Choose a prefab for this document", null);
                heading = true;
                body.Add(new Label(conflict.At("label").Str()) { tooltip = key, style = { marginTop = 6 } });
                var row = new VisualElement { style = { flexDirection = FlexDirection.Row, flexWrap = Wrap.Wrap } };
                body.Add(row);
                foreach (var candidate in candidates)
                {
                    var button = new Button(() => {
                        if (!w.IsWriteTarget(docRule) || !RoundtripSettings.SamePath(docRule, RoundtripSettings.DocumentRule(w.CurrentDoc))) return;
                        Close();
                        ChoosePrefab?.Invoke(key, candidate.id);
                    }) {
                        text = candidate.go.name,
                        tooltip = writable ? "Use for this component in this document\n" + AssetDatabase.GetAssetPath(candidate.go)
                                           : "Select the document as the write target first"
                    };
                    button.SetEnabled(writable);
                    row.Add(button);
                }
            }
        }

        public Func<IReadOnlyList<TreeNode>> DocumentNodes;
        public Action<List<List<object>>, bool> ToggleCaption;

        void ShowDocumentPrefabs(Workspace w, string doc)
        {
            if (string.IsNullOrEmpty(doc) || !w.IsWriteTarget(doc) || DocumentNodes == null || !EditorState.Writable(doc)) return;
            var keys = new HashSet<string>(DocumentNodes().SelectMany(n => n.names));
            var matches = w.Tables().SelectMany(w.RowsAt)
                .Where(r => r.Count == 4 && keys.Contains(r[0].Str()) && r[1].Str() == "" && r[3].Str() == ""
                    && (r[2].Str() ?? "").StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal))
                .GroupBy(r => r[2].Str()).Select(group => (asset: Apply.Resolve(group.Key) as GameObject,
                    keys: group.Select(r => r[0].Str()).Distinct().ToList()))
                .Where(x => x.asset && !x.asset.transform.parent && PrefabUtility.IsPartOfPrefabAsset(x.asset))
                .OrderBy(x => x.asset.name, StringComparer.Ordinal).ToList();
            if (matches.Count == 0) return;
            var fold = new Foldout { text = "Project prefabs in this document", value = false };
            body.Add(fold);
            fold.Add(new Label("Unchecked prefabs use Figma layers on new generation.") { style = { whiteSpace = WhiteSpace.Normal } });
            foreach (var match in matches)
            {
                var path = AssetDatabase.GetAssetPath(match.asset);
                var guid = AssetDatabase.AssetPathToGUID(path);
                var row = new VisualElement { style = { flexDirection = FlexDirection.Row } };
                fold.Add(row);
                var enabled = !w.TableAt(doc).At("useFigmaLayers").Arr().Contains(guid);
                var toggle = new Toggle { text = match.asset.name, value = enabled, tooltip = path, style = { flexGrow = 1 } };
                row.Add(toggle);
                toggle.RegisterValueChangedCallback(evt => {
                    if (!w.IsWriteTarget(doc)) return;
                    var table = Workspace.TableOf(w.TextOf(doc)) ?? new Dictionary<string, object>();
                    var skip = table.At("useFigmaLayers").Arr();
                    skip.RemoveAll(x => x.Str() == guid);
                    if (!evt.newValue) skip.Add(guid);
                    if (skip.Count == 0) table.Remove("useFigmaLayers");
                    else table["useFigmaLayers"] = skip.OrderBy(x => x.Str(), StringComparer.Ordinal).ToList();
                    w.Change("Choose project prefab", doc, Workspace.PairsText(w.RowsAt(doc), table));
                    if (row.childCount > 1) row[1].SetEnabled(evt.newValue);
                    RefreshBar?.Invoke();
                });
                var texts = match.asset.GetComponentsInChildren<UnityEngine.UI.Graphic>(true)
                    .Where(x => x && new SerializedObject(x).FindProperty("m_text")?.propertyType == SerializedPropertyType.String).ToArray();
                if (texts.Length != 1) continue;
                var gid = Apply.Gid(texts[0]);
                if (string.IsNullOrEmpty(gid)) continue;
                var pairs = match.keys.Select(key => new List<object>{key, "soleLabel", gid, "m_text"}).ToList();
                var bind = new Toggle { text = "Use Figma text", value = pairs.All(p => w.HasRow(doc, p)),
                    tooltip = "Bind one visible text layer to " + texts[0].name + ". Multiple labels are left unchanged." };
                bind.SetEnabled(enabled);
                bind.RegisterValueChangedCallback(evt => { Close(); ToggleCaption?.Invoke(pairs, evt.newValue); });
                row.Add(bind);
            }
        }

        public Action RefreshBar;

        void BuildRules()
        {
            AddSectionHeader("Rules", () =>
            {
                var picked = EditorUtility.OpenFilePanel("Rule Table", RoundtripSettings.Bindings, "json");
                if (string.IsNullOrEmpty(picked)) return;
                RoundtripSettings.AddTable(picked);
                RefreshAll();
            }, "Add an existing JSON rule table");

            var w = Workspace.instance;
            var docRule = RoundtripSettings.DocumentRule(w.CurrentDoc);
            var tables = RoundtripSettings.Tables;
            var chain = w.RuleChainDisplay();
            var configured = !string.IsNullOrEmpty(RoundtripSettings.WriteTarget)
                && tables.Any(t => RoundtripSettings.SamePath(t, RoundtripSettings.WriteTarget));
            var dirty = EditorState.PendingRulePaths();
            if (tables.Any(t => !RoundtripSettings.IsBuiltinDefault(t)))
            {
                var hint = new Label("Write here moves the table to the top and sends new edits there.");
                hint.AddToClassList("f2u-detail");
                body.Add(hint);
            }
            bool Pinned(string p) => w.IsWriteTarget(p) || RoundtripSettings.SamePath(p, docRule);
            int Adjacent(int idx, int delta)
            {
                if (idx < 0 || Pinned(tables[idx])) return -1;
                for (var i = idx + delta; i >= 0 && i < tables.Count; i += delta)
                    if (!Pinned(tables[i])) return i;
                return -1;
            }

            for (int rank = 0; rank < chain.Count; rank++)
            {
                var path = chain[rank];
                var idx = tables.FindIndex(t => RoundtripSettings.SamePath(t, path));
                var builtin = RoundtripSettings.IsBuiltinDefault(path);
                var doc = RoundtripSettings.SamePath(docRule, path);
                var active = w.IsWriteTarget(path);
                var present = w.TablePresent(path);
                var isDirty = dirty.Any(t => RoundtripSettings.SamePath(t, path));
                var label = doc ? "Document" : builtin ? RoundtripSettings.BuiltinDefaultLabel : Path.GetFileNameWithoutExtension(path);
                var reason = !present && !doc ? "Missing rule file" : builtin ? "Built-in rule table" : EditorState.Unwritable(path);
                var location = builtin ? RoundtripSettings.BuiltinDefaultPath : path;

                var row = new VisualElement { name = "f2u-rule-" + rank, tooltip = location };
                row.AddToClassList("f2u-rule-row");
                row.EnableInClassList("f2u-rule-row--active", active);
                row.Add(new Label((rank + 1).ToString()) { name = "f2u-rule-rank", pickingMode = PickingMode.Ignore });
                var info = new VisualElement { pickingMode = PickingMode.Ignore };
                info.AddToClassList("f2u-rule-info");
                var name = new Label(label + (isDirty ? " *" : ""));
                name.AddToClassList("f2u-name");
                info.Add(name);
                var note = !present && doc ? "Created on first save"
                    : reason ?? (doc ? "Applies to this document" : active ? "Shared table (highest priority)" : "Shared table");
                var detail = new Label(note);
                detail.AddToClassList("f2u-rule-detail");
                if (reason != null && !builtin && (!present || active)) detail.AddToClassList("f2u-error-text");
                info.Add(detail);
                row.Add(info);

                if (idx >= 0)
                {
                    int up = Adjacent(idx, -1), down = Adjacent(idx, 1);
                    var pinnedTip = "The write target and document rule take priority";
                    row.Add(MakeIconButton(EditorIconKind.ChevronUp, Pinned(path) ? pinnedTip : "Raise priority", up >= 0, () =>
                    {
                        RoundtripSettings.MoveTable(idx, up - idx);
                        RefreshAll();
                    }));
                    row.Add(MakeIconButton(EditorIconKind.ChevronDown, Pinned(path) ? pinnedTip : "Lower priority", down >= 0, () =>
                    {
                        RoundtripSettings.MoveTable(idx, down - idx);
                        RefreshAll();
                    }));
                    row.Add(MakeIconButton(EditorIconKind.Remove, isDirty ? "Save or discard edits first" : "Remove table from settings (keeps the file)", !isDirty, () =>
                    {
                        RoundtripSettings.RemoveTable(path);
                        RefreshAll();
                    }));
                }

                if (!builtin)
                {
                    var reset = active && configured;
                    var write = new Button(() =>
                    {
                        RoundtripSettings.SetWriteTarget(reset || doc ? "" : path);
                        RefreshAll();
                    })
                    {
                        name = "f2u-rules-write-" + Path.GetFileNameWithoutExtension(path),
                        text = active ? (reason != null ? "Blocked" : "Write target") : "Write here",
                        tooltip = reset ? "Return to document rules" : reason ?? (active ? location : "Send new edits here and give this table first priority"),
                    };
                    write.AddToClassList("f2u-write-btn");
                    write.EnableInClassList("f2u-icon-btn--active", active);
                    write.SetEnabled(reset || (!active && reason == null && !string.IsNullOrEmpty(w.CurrentDoc)));
                    row.Add(write);
                }
                body.Add(row);
            }

            if (configured && !chain.Any(p => RoundtripSettings.SamePath(p, docRule)))
            {
                body.Add(new Button(() => { RoundtripSettings.SetWriteTarget(""); RefreshAll(); })
                    { text = "Write to document instead", name = "f2u-rules-reset" });
            }
            ShowPrefabConflicts(w, docRule);
            ShowDocumentPrefabs(w, docRule);
            if (!tables.Any(RoundtripSettings.IsBuiltinDefault))
            {
                body.Add(new Button(() => { RoundtripSettings.AddTable(RoundtripSettings.BuiltinDefaultId); RefreshAll(); })
                    { text = "Add " + RoundtripSettings.BuiltinDefaultLabel, name = "f2u-rules-builtin" });
            }
        }

        void BuildPaths()
        {
            AddSectionHeader("Paths", null);

            var bindingsField = new TextField("Bindings") { value = RoundtripSettings.Bindings };
            var generatedField = new TextField("Generated") { value = RoundtripSettings.Generated };
            var recordsField = new TextField("Records") { value = RoundtripSettings.Records };

            void CommitPaths()
            {
                var b = (bindingsField.value ?? "").Trim();
                var g = (generatedField.value ?? "").Trim();
                var r = (recordsField.value ?? "").Trim();
                if (b == (RoundtripSettings.Bindings ?? "")
                    && g == (RoundtripSettings.Generated ?? "")
                    && r == (RoundtripSettings.Records ?? ""))
                    return;

                RoundtripSettings.SetPaths(b, g, r);
                onChanged?.Invoke();
            }

            foreach (var f in new[] { bindingsField, generatedField, recordsField })
            {
                f.RegisterCallback<FocusOutEvent>(_ => CommitPaths());
                f.RegisterCallback<KeyDownEvent>(e =>
                {
                    if (e.keyCode == KeyCode.Return || e.keyCode == KeyCode.KeypadEnter) CommitPaths();
                });
                body.Add(f);
            }
        }

        void RefreshAll()
        {
            Rebuild();
            onChanged?.Invoke();
        }

        void AddSectionHeader(string title, Action onAdd, string addTooltip = null)
        {
            var head = new VisualElement();
            head.AddToClassList("f2u-config-head");
            var lbl = new Label(title);
            lbl.AddToClassList("f2u-name");
            lbl.style.flexGrow = 1f;
            head.Add(lbl);

            if (onAdd != null)
            {
                var addBtn = new ToolbarButton(onAdd) { name = "f2u-rules-add", tooltip = addTooltip ?? title };
                addBtn.AddToClassList("f2u-action");
                addBtn.Add(NativeUi.Icon("Toolbar Plus"));
                var caption = new Label("Add table…") { pickingMode = PickingMode.Ignore };
                caption.AddToClassList("f2u-caption");
                addBtn.Add(caption);
                head.Add(addBtn);
            }
            body.Add(head);
        }

        static Button MakeIconButton(EditorIconKind kind, string tooltip, bool enabled, Action onClick)
        {
            var btn = new Button(onClick) { tooltip = tooltip };
            btn.AddToClassList("f2u-config-btn");
            btn.Add(EditorIcons.Create(kind, Mathf.Max(11f, Mathf.Round(NativeUi.IconSize * 0.85f))));
            btn.SetEnabled(enabled);
            return btn;
        }
    }
}

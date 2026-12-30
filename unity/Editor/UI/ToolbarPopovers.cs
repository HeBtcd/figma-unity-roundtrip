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
    sealed class OperationResult
    {
        public readonly string title;
        public readonly UnityEngine.Object output;
        public readonly List<(string advice, string source)> steps = new List<(string, string)>();
        public List<object> fonts;
        public List<RenderNotice> notices;
        public bool CanReview => steps.Count != 0 || output != null || fonts?.Count > 0 || notices?.Count > 0;

        public OperationResult(string title, UnityEngine.Object output = null)
        {
            this.title = title;
            this.output = output;
        }

        public static OperationResult Sync(string title, RoundtripActions actions, UnityEngine.Object output)
        {
            var review = actions.ReviewItems;
            if (actions.LastResultIssue == null && (review.Count > 0 || actions.LastRenderNotices.Count > 0 || actions.LastFontIssues.Count > 0))
                title += " — review needed";
            var result = new OperationResult(title, output) { fonts = actions.LastFontIssues, notices = actions.LastRenderNotices };
            foreach (var item in review)
            {
                if (item.kind == "unencodable" && item.field == "fontName" && result.fonts.Count > 0) continue;
                var action = Advice(item.kind);
                if (item.outside) action = "Elsewhere in the document\n" + action;
                result.steps.Add((action, item.source));
            }
            if (result.steps.Count == 0 && result.fonts.Count == 0 && !string.IsNullOrEmpty(actions.LastResultIssue))
                result.steps.Add(("Review the affected pairings before syncing again.", null));
            return result;
        }

        static string Advice(string kind)
        {
            switch (kind)
            {
                case "awaits-create": return "Generate these layers or pair them with existing Unity objects.";
                case "unplaced":
                case "unplaceable": return "Pair the parent first or generate a separate prefab.";
                case "missing-part": return "Add the missing component or choose another target.";
                case "missing-target":
                case "dead-target":
                case "orphan":
                case "unpaired-ref": return "Choose a replacement for the missing Unity target.";
                case "conflict":
                case "ambiguous":
                case "stale": return "Check which pairing should apply and remove the conflicting one.";
                case "mismatch":
                case "non-owned-swap": return "Check the prefab for this instance before replacing it.";
                case "underived":
                case "uninstantiable": return "Check whether this layer should use an existing prefab.";
                case "missing-fact": return "Choose a property available on the source layer.";
                case "claimed": return "The Unity component controls this property. Check its settings.";
                case "unencodable": return "Check the property pairing. Ask the component owner if the value is unsupported.";
                case "component": return "Check the paired prefab before updating its instances.";
                case "skipped": return "Check the pairing before generating this layer again.";
                case "dropped": return "Unity kept the current value. Check the property and its overrides.";
                default: return "Some changes could not be applied. Ask the project maintainer to check this document.";
            }
        }

        public static OperationResult Problem(string raw, RoundtripActions actions)
        {
            if (string.IsNullOrEmpty(raw)) return null;
            if (actions != null && ReferenceEquals(raw, actions.LastResultIssue))
                return Sync(actions.LastOutput == null ? "Sync incomplete" : "Generation needs review", actions, actions.LastOutput);
            OperationResult Issue(string heading, string advice, string source = null)
            {
                var result = new OperationResult(heading);
                result.steps.Add((advice, source));
                return result;
            }
            var error = actions != null && ReferenceEquals(raw, actions.LastFailure) ? actions.Failure : null;
            if (error is RoundtripActions.StructureConflict conflict)
            {
                var result = new OperationResult("Prefab conflict in " + conflict.componentName);
                foreach (var mismatch in conflict.mismatches)
                    result.steps.Add(("The instance uses " + mismatch.current + ". The pairing points to " + mismatch.expected +
                        ".\nCheck the instance or change its pairing before syncing.", mismatch.layer));
                if (result.steps.Count == 0)
                    result.steps.Add(("Check the nested prefabs and parent pairings before syncing.", null));
                return result;
            }
            if (error is PairValueExecution.BlockedChange failure)
            {
                var name = NativeUi.UnityTargetLabel(failure.source.Unity);
                var property = NativeUi.PropertyName(failure.source.declared?.ElementAtOrDefault(3).Str() ?? failure.source.Property);
                var location = name + " / " + property + "\n";
                return failure.independent
                    ? Issue("Sync failed: Unity has independent changes.", location + "Your Unity edit was kept. Restore the previous value to sync from Figma, or remove the pairing to keep editing in Unity.", failure.source.at ?? failure.source.Key)
                    : Issue("Sync blocked", location + "Review the target and its other pairings. Ask the component owner if they are correct.", failure.source.at ?? failure.source.Key);
            }
            bool Starts(string s) => raw.StartsWith(s, StringComparison.OrdinalIgnoreCase);
            if (raw.Contains("请由程序迁移") || raw.Contains("同步基线损坏"))
                return Issue("Project update needed", "Ask the project maintainer to repair the project settings before syncing again.");
            if (raw.Contains("Save unsaved prefab changes first"))
                return Issue("Unsaved prefab changes", "Save or discard your prefab edits in Unity before syncing.");
            if (Starts("Pair the layer")) return Issue("Pair the layer first", "Choose the corresponding prefab before pairing its properties.");
            if (Starts("Missing document") || Starts("Failed to load") || Starts("No open document"))
                return Issue("Document unavailable", "Open the Figma export again and select the layer.");
            if (Starts("No compatible asset")) return Issue("Incompatible asset", "Choose a different Unity asset for this property.");
            if (Starts("Could not save") || Starts("Cannot write") || Starts("Not in current document") || Starts("Read-only"))
                return Issue("Rules were not saved", "Check write access or choose another destination under Rules.");
            if (Starts("The document changed") || raw.Contains("同步基线已变化"))
                return Issue("Document changed", "Select the layers again and retry.");
            if (Starts("Generation failed") || Starts("Failed:") || Starts("Skipped (ineligible)") || Starts("No object generated"))
                return Issue("Generation incomplete", "Check the selected layers and their parent pairings before generating again.");
            if (Starts("Prefab swap failed")) return Issue("Replacement failed", "Check the replacement prefab and instance overrides.");
            return Issue(Starts("Sync failed") ? "Sync failed" : "Operation incomplete",
                "Check the document and selected pairings. If this persists, ask the project maintainer to review the operation.");
        }
    }

    enum ToolbarPopoverKind
    {
        None,
        Rules,
        Paths,
        Discard,
        Result,
    }

    sealed class ToolbarPopovers
    {
        readonly VisualElement root;
        readonly Action onChanged;

        ToolbarPopoverKind activeKind;
        VisualElement veil;
        VisualElement box;
        VisualElement body;

        readonly RoundtripActions actions;

        public ToolbarPopovers(VisualElement root, RoundtripActions actions, Action onChanged)
        {
            this.actions = actions;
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
            scroll.style.minHeight = 0f;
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

        public void ShowResult(Vector2 anchor, OperationResult result, Action<string> showLayer, Func<string[], Action> locate)
        {
            if (result?.CanReview != true) return;
            var fonts = result.fonts;
            var notices = result.notices;
            var output = result.output;
            Show(ToolbarPopoverKind.Result, anchor);
            box.style.width = Mathf.Min(490f, root.contentRect.width - 8f);
            var heading = new Label(result.title);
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
            foreach (var group in result.steps.GroupBy(step => step.advice))
            {
                var hint = new Label(group.Key) { name = "f2u-review-step" };
                hint.AddToClassList("f2u-detail");
                body.Add(hint);
                var sources = group.Select(x => x.source).Where(x => !string.IsNullOrEmpty(x)).Distinct().ToArray();
                var jump = sources.Length > 0 ? locate(sources) : null;
                if (jump == null) continue;
                body.Add(new Button(() => { Close(); jump(); }) {
                    text = sources.Length == 1 ? "Show layer" : $"Select {sources.Length} layers"
                });
            }
            if (notices?.Count > 0)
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
                                var label = new Label(group.Key) { tooltip = group.Key };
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
            var buttons = new VisualElement { style = { flexDirection = FlexDirection.Row, justifyContent = Justify.FlexEnd, flexShrink = 0f, marginTop = 4f } };
            if (output != null)
                buttons.Add(new Button(() => { Close(); EditorGUIUtility.PingObject(output); })
                    { text = "Locate in Unity", name = "f2u-locate" });
            buttons.Add(new Button(Close) { text = "Close", name = "f2u-close-result" });
            box.Add(buttons);
        }

        public void ShowDiscard(Vector2 anchor, Action discard)
        {
            var paths = EditorState.PendingRulePaths();
            if (paths.Count == 0) return;
            Show(ToolbarPopoverKind.Discard, anchor);
            AddSectionHeader("Discard unsaved rule edits?", null);
            foreach (var path in paths)
            {
                var label = Path.GetFileNameWithoutExtension(path);
                var file = new Label(paths.Count(p => Path.GetFileNameWithoutExtension(p) == label) > 1 ? path : label);
                file.AddToClassList("f2u-rule-path");
                body.Add(file);
            }
            var row = new VisualElement { style = { flexDirection = FlexDirection.Row, justifyContent = Justify.FlexEnd, flexShrink = 0f } };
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
            origin.Add(new Label(table));
            var explanation = new Label(binding.writable
                ? "Unbind removes this rule. A lower priority rule may then apply."
                : "This rule comes from another table. Edits go to the write target below.");
            explanation.AddToClassList("f2u-detail");
            origin.Add(explanation);
            if (!string.IsNullOrEmpty(binding.leaf.contributors))
                origin.Add(new Label("Multiple layers share this value."));
            body.Insert(0, origin);
        }

        void BuildRules()
        {
            AddSectionHeader("Rules", () =>
            {
                var picked = EditorUtility.OpenFilePanel("Rule Table", RoundtripSettings.Bindings, "json");
                if (string.IsNullOrEmpty(picked)) return;
                if (actions.AddTable(picked)) RefreshAll();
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
                var reason = !present && !doc ? "Missing rule file" : builtin ? "Built-in rule table" : EditorState.Unwritable(path) == null ? null : "Not writable. Choose another table.";

                var row = new VisualElement { name = "f2u-rule-" + rank };
                if (!doc && !builtin && chain.Count(p => Path.GetFileNameWithoutExtension(p) == label) > 1)
                    row.tooltip = path;
                row.AddToClassList("f2u-rule-row");
                row.EnableInClassList("f2u-rule-row--active", active);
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
                    int up = actions.AdjacentTable(path, -1), down = actions.AdjacentTable(path, 1);
                    var pinnedTip = "The write target and document rule take priority";
                    row.Add(MakeIconButton(EditorIconKind.ChevronUp, actions.TablePinned(path) ? pinnedTip : "Raise priority", up >= 0, () =>
                    {
                        if (actions.MoveTable(path, -1)) RefreshAll();
                    }));
                    row.Add(MakeIconButton(EditorIconKind.ChevronDown, actions.TablePinned(path) ? pinnedTip : "Lower priority", down >= 0, () =>
                    {
                        if (actions.MoveTable(path, 1)) RefreshAll();
                    }));
                    row.Add(MakeIconButton(EditorIconKind.Remove, isDirty ? "Save or discard edits first" : "Remove table from settings (keeps the file)", !isDirty, () =>
                    {
                        if (actions.RemoveTable(path)) RefreshAll();
                    }));
                }

                if (!builtin)
                {
                    var reset = active && configured;
                    var write = new Button(() =>
                    {
                        if (actions.ChooseWriteTarget(reset || doc ? "" : path)) RefreshAll();
                    })
                    {
                        name = "f2u-rules-write-" + Path.GetFileNameWithoutExtension(path),
                        text = active ? (reason != null ? "Blocked" : "Write target") : "Write here",
                        tooltip = reset ? "Return to document rules" : reason ?? (active ? "New edits go here" : "Send new edits here and give this table first priority"),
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
                body.Add(new Button(() => { if (actions.ChooseWriteTarget("")) RefreshAll(); })
                    { text = "Write to document instead", name = "f2u-rules-reset" });
            }
            if (!tables.Any(RoundtripSettings.IsBuiltinDefault))
            {
                body.Add(new Button(() => { if (actions.AddTable(RoundtripSettings.BuiltinDefaultId)) RefreshAll(); })
                    { text = "Add " + RoundtripSettings.BuiltinDefaultLabel, name = "f2u-rules-builtin" });
            }
        }

        void BuildPaths()
        {
            AddSectionHeader("Generated prefabs", null);
            var folder = new ObjectField("Output folder") { objectType = typeof(DefaultAsset), allowSceneObjects = false };
            DefaultAsset Current() => AssetDatabase.LoadAssetAtPath<DefaultAsset>(RoundtripSettings.Generated);
            folder.SetValueWithoutNotify(Current());
            var hint = new Label(RoundtripSettings.Generated);
            hint.AddToClassList("f2u-detail");
            folder.RegisterValueChangedCallback(e =>
            {
                var path = AssetDatabase.GetAssetPath(e.newValue);
                if (!actions.ChooseOutputFolder(path))
                {
                    folder.SetValueWithoutNotify(Current());
                    hint.text = "Choose a folder in Assets. Keeping " + RoundtripSettings.Generated;
                    return;
                }
                hint.text = path;
                onChanged?.Invoke();
            });
            body.Add(folder);
            body.Add(hint);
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

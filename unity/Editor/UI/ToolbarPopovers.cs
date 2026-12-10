using System;
using System.IO;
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
            veil?.RemoveFromHierarchy();
            veil = null;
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

            veil = new VisualElement { focusable = true };
            veil.AddToClassList("f2u-veil");
            veil.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.target == veil) Close();
            });
            veil.RegisterCallback<DetachFromPanelEvent>(_ => { if (veil != null) Close(); });
            veil.RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.Escape) { Close(); e.StopPropagation(); }
            }, TrickleDown.TrickleDown);

            box = new VisualElement();
            box.AddToClassList("f2u-popup");
            box.AddToClassList("f2u-config-popup");
            box.style.minWidth = Mathf.Max(240f, EditorGUIUtility.singleLineHeight * 15f);

            var scroll = new ScrollView();
            scroll.AddToClassList("f2u-scroll");
            body = new VisualElement();
            body.AddToClassList("f2u-pane");
            scroll.Add(body);
            box.Add(scroll);

            Rebuild();

            veil.Add(box);
            var local = root.WorldToLocal(worldAnchor);
            box.style.left = local.x;
            box.style.top = local.y;
            box.RegisterCallback<GeometryChangedEvent>(_ =>
            {
                var r = root.contentRect;
                var bw = box.layout.width;
                var bh = box.layout.height;
                if (float.IsNaN(bw) || float.IsNaN(bh) || float.IsNaN(r.width)) return;
                box.style.left = Mathf.Clamp(local.x, r.xMin, Mathf.Max(r.xMin, r.xMax - bw));
                box.style.top = Mathf.Clamp(local.y, r.yMin, Mathf.Max(r.yMin, r.yMax - bh));
            });

            root.Add(veil);
            veil.schedule.Execute(() => veil.Focus());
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

        void BuildRules()
        {
            RoundtripSettings.PruneObsoleteRules();
            AddSectionHeader("Rules", () =>
            {
                var picked = EditorUtility.OpenFilePanel("Rule Table", RoundtripSettings.Bindings, "json");
                if (string.IsNullOrEmpty(picked)) return;
                RoundtripSettings.AddRule(picked);
                RefreshAll();
            }, "Add Rule Table...");

            var rules = RoundtripSettings.Rules;
            for (var i = 0; i < rules.Count; i++)
            {
                var idx = i;
                var path = rules[i];
                if (RoundtripSettings.IsBuiltinDefault(path)) continue;
                var exists = File.Exists(path);
                var enabled = RoundtripSettings.On(path);

                var row = new VisualElement();
                row.AddToClassList("f2u-row");
                row.style.minHeight = NativeUi.RowHeight;
                row.tooltip = !exists ? path + "\nMissing rule file" : path;
                if (!enabled) row.AddToClassList("f2u-row--dim");

                var toggle = new Toggle { value = enabled, tooltip = row.tooltip };
                toggle.RegisterValueChangedCallback(e =>
                {
                    RoundtripSettings.SetRuleEnabled(path, e.newValue);
                    RefreshAll();
                });
                row.Add(toggle);

                var labelText = Path.GetFileNameWithoutExtension(path) + (exists ? "" : " (Missing)");
                var nameLbl = new Label(labelText) { pickingMode = PickingMode.Ignore };
                nameLbl.AddToClassList("f2u-name");
                nameLbl.style.flexGrow = 1f;
                nameLbl.style.flexShrink = 1f;
                nameLbl.style.overflow = Overflow.Hidden;
                if (!exists) nameLbl.AddToClassList("f2u-error-text");
                row.Add(nameLbl);

                var actions = new VisualElement { pickingMode = PickingMode.Ignore };
                actions.AddToClassList("f2u-hover-strip");
                actions.style.display = DisplayStyle.None;

                var upBtn = MakeIconButton(EditorIconKind.ChevronUp, "Move Up", idx > 0, () =>
                {
                    RoundtripSettings.MoveRule(idx, -1);
                    RefreshAll();
                });
                actions.Add(upBtn);

                var downBtn = MakeIconButton(EditorIconKind.ChevronDown, "Move Down", idx < rules.Count - 1, () =>
                {
                    RoundtripSettings.MoveRule(idx, +1);
                    RefreshAll();
                });
                actions.Add(downBtn);

                var rmBtn = MakeIconButton(EditorIconKind.Remove, "Remove Rule", true, () =>
                {
                    RoundtripSettings.RemoveRule(path);
                    RefreshAll();
                });
                actions.Add(rmBtn);
                row.Add(actions);

                var canWriteTarget = exists && enabled && path.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase);
                if (canWriteTarget)
                {
                    var isWriteTarget = RoundtripSettings.SamePath(RoundtripSettings.Edit, path);
                    var writeBtn = new Button(() =>
                    {
                        RoundtripSettings.SetWriteTarget(isWriteTarget ? "" : path);
                        RefreshAll();
                    })
                    {
                        name = "f2u-rules-write-" + Path.GetFileNameWithoutExtension(path),
                        text = isWriteTarget ? "Writing" : "Write",
                        tooltip = isWriteTarget
                            ? "Active write target (click to reset to Doc Rule)"
                            : "Set as active write target",
                    };
                    writeBtn.AddToClassList("f2u-mode-seg");
                    writeBtn.style.flexShrink = 0f;
                    writeBtn.EnableInClassList("f2u-icon-btn--active", isWriteTarget);
                    row.Add(writeBtn);
                }

                row.RegisterCallback<PointerEnterEvent>(_ => actions.style.display = DisplayStyle.Flex);
                row.RegisterCallback<PointerLeaveEvent>(_ => actions.style.display = DisplayStyle.None);

                body.Add(row);
            }

            var builtinEnabled = RoundtripSettings.On(RoundtripSettings.BuiltinDefaultId);
            var builtinRow = new VisualElement();
            builtinRow.AddToClassList("f2u-row");
            builtinRow.style.minHeight = NativeUi.RowHeight;
            builtinRow.tooltip = RoundtripSettings.BuiltinDefaultPath;
            if (!builtinEnabled) builtinRow.AddToClassList("f2u-row--dim");

            var builtinToggle = new Toggle { value = builtinEnabled, tooltip = RoundtripSettings.BuiltinDefaultPath };
            builtinToggle.RegisterValueChangedCallback(e =>
            {
                RoundtripSettings.SetRuleEnabled(RoundtripSettings.BuiltinDefaultId, e.newValue);
                RefreshAll();
            });
            builtinRow.Add(builtinToggle);

            var builtinLbl = new Label(RoundtripSettings.BuiltinDefaultLabel) { pickingMode = PickingMode.Ignore };
            builtinLbl.AddToClassList("f2u-name");
            builtinLbl.style.flexGrow = 1f;
            builtinRow.Add(builtinLbl);
            body.Add(builtinRow);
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

                RoundtripSettings.SetPaths(b, g, r, RoundtripSettings.DefaultPairs);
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
                var addBtn = new ToolbarButton(onAdd) { tooltip = addTooltip ?? title };
                addBtn.Add(NativeUi.Icon("Toolbar Plus"));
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

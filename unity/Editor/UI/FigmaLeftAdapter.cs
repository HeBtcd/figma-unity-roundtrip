using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    interface IFigmaTreeView
    {
        VisualElement Root { get; }
        SketchView Sketch { get; }
        event Action<TreeNode> NodeSelected;
        event Action<TreeNode, List<object>> UnpairRequested;
        void SetNodes(IReadOnlyList<TreeNode> nodes, IReadOnlyDictionary<string, LeafFault> keyStates, Func<TreeNode, string, bool> isOwnRule);
        void SelectNode(string nodeId, bool notify);
        void SetLitKey(string key);
        void RefreshItems();
    }

    interface IFigmaPropsView
    {
        VisualElement Root { get; }
        event Action<TreeNode, Field> FieldSelected;
        event Action<TreeNode, Field, int> FieldBindingSelected;
        event Action<TreeNode, List<object>> UnpairRequested;
        event Action<TreeNode, string, Vector2> AddComponentRequested;
        event Action<TreeNode, List<object>, List<List<object>>> RemoveComponentRequested;
        event Action<TreeNode, string, string, VisualElement> PickRefAssetRequested;
        void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo, Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow);
        void Clear();
    }

    static class FigmaDragHelper
    {
        public const string NodeDrag = "f2u.node";
        public const string LeafDrag = "f2u.leaf";

        public static void AttachDrag(VisualElement el, ConditionalWeakTable<VisualElement, Func<string[]>> table,
            Func<string[]> payloadFactory, Action onClick)
        {
            table.AddOrUpdate(el, payloadFactory);
            var pressed = false;
            var dragged = false;
            var origin = Vector2.zero;

            el.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.button != 0) { pressed = false; return; }
                pressed = true;
                dragged = false;
                origin = e.position;
            });
            el.RegisterCallback<PointerMoveEvent>(e =>
            {
                if (!pressed || (e.pressedButtons & 1) == 0) return;
                if (((Vector2)e.position - origin).sqrMagnitude < 36f) return;
                pressed = false;
                dragged = true;
                var data = payloadFactory?.Invoke();
                if (data == null || data.Length == 0) return;
                DragAndDrop.PrepareStartDrag();
                DragAndDrop.SetGenericData(data[0], data);
                DragAndDrop.objectReferences = Array.Empty<Object>();
                DragAndDrop.StartDrag(data[data.Length - 1]);
            });
            el.RegisterCallback<PointerUpEvent>(e =>
            {
                if (e.button != 0) return;
                var fire = pressed && !dragged;
                pressed = false;
                dragged = false;
                if (fire) onClick?.Invoke();
            });
            el.RegisterCallback<DragExitedEvent>(_ => { pressed = false; dragged = false; });
        }
    }

    sealed class FigmaTreePane : IFigmaTreeView
    {
        public VisualElement Root { get; }
        public SketchView Sketch { get; }

        readonly ToolbarSearchField searchField;
        readonly ToolbarToggle pairedToggle;
        readonly ToolbarToggle unpairedToggle;
        readonly Label countLabel;
        readonly ListView listView;

        readonly List<TreeNode> allNodes = new List<TreeNode>();
        readonly List<TreeNode> shownNodes = new List<TreeNode>();
        readonly Dictionary<string, TreeNode> byId = new Dictionary<string, TreeNode>();
        readonly HashSet<string> collapsed = new HashSet<string>();
        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;

        IReadOnlyDictionary<string, LeafFault> keyStates = new Dictionary<string, LeafFault>();
        Func<TreeNode, string, bool> isOwnRule = (_, __) => false;
        Func<List<object>, bool> isRowWritable = _ => false;

        string stateFilter;
        string selectedId;
        string litKey;

        public event Action<TreeNode> NodeSelected;
        public event Action<TreeNode, List<object>> UnpairRequested;

        public FigmaTreePane(ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads, Func<List<object>, bool> isRowWritable)
        {
            this.dragPayloads = dragPayloads;
            this.isRowWritable = isRowWritable ?? (_ => false);

            var topContainer = new VisualElement();
            topContainer.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");

            searchField = new ToolbarSearchField();
            searchField.AddToClassList("f2u-search");
            searchField.RegisterValueChangedCallback(_ => RebuildShown());
            bar.Add(searchField);

            pairedToggle = new ToolbarToggle { tooltip = "Paired" };
            pairedToggle.Add(NativeUi.Icon("Linked"));
            pairedToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) unpairedToggle.SetValueWithoutNotify(false);
                stateFilter = e.newValue ? "paired" : null;
                RebuildShown();
            });
            bar.Add(pairedToggle);

            unpairedToggle = new ToolbarToggle { tooltip = "Unpaired" };
            unpairedToggle.Add(NativeUi.Icon("Unlinked"));
            unpairedToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) pairedToggle.SetValueWithoutNotify(false);
                stateFilter = e.newValue ? "unpaired" : null;
                RebuildShown();
            });
            bar.Add(unpairedToggle);

            countLabel = new Label();
            countLabel.AddToClassList("f2u-muted");
            countLabel.style.display = DisplayStyle.None;
            bar.Add(countLabel);

            topContainer.Add(bar);

            listView = new ListView
            {
                selectionType = SelectionType.None,
                fixedItemHeight = NativeUi.RowHeight,
                itemsSource = shownNodes,
                makeItem = MakeRow,
                bindItem = BindRow,
            };
            listView.AddToClassList("f2u-scroll");
            topContainer.Add(listView);

            Sketch = new SketchView();
            Sketch.picked = id =>
            {
                if (byId.TryGetValue(id, out var n))
                {
                    Reveal(n);
                    SelectNode(id, true);
                }
            };

            Root = new SplitLayout(false, new VisualElement[] { topContainer, Sketch }, new[] { 0.62f, 0.38f });
            Root.AddToClassList("f2u-col");
        }

        public void SetNodes(IReadOnlyList<TreeNode> nodes, IReadOnlyDictionary<string, LeafFault> keyStates, Func<TreeNode, string, bool> isOwnRule)
        {
            allNodes.Clear();
            byId.Clear();
            if (nodes != null)
            {
                allNodes.AddRange(FigmaProjection.OrderReverseZ(nodes));
                foreach (var n in allNodes) byId[n.id] = n;
            }
            this.keyStates = keyStates ?? new Dictionary<string, LeafFault>();
            this.isOwnRule = isOwnRule ?? ((_, __) => false);
            RebuildShown();
        }

        public void SelectNode(string nodeId, bool notify)
        {
            selectedId = nodeId;
            listView.RefreshItems();
            if (!string.IsNullOrEmpty(nodeId) && byId.TryGetValue(nodeId, out var n))
            {
                Reveal(n);
                var idx = shownNodes.IndexOf(n);
                if (idx >= 0) listView.ScrollToItem(idx);
                if (notify) NodeSelected?.Invoke(n);
            }
            else if (notify)
            {
                NodeSelected?.Invoke(null);
            }
        }

        public void SetLitKey(string key)
        {
            if (litKey == key) return;
            litKey = key;
            listView.RefreshItems();
        }

        public void RefreshItems() => listView.RefreshItems();

        void Reveal(TreeNode n)
        {
            var changed = false;
            for (var a = n; a?.parent != null && byId.TryGetValue(a.parent, out var p); a = p)
                changed |= collapsed.Remove(p.id);
            if (changed) RebuildShown();
        }

        void RebuildShown()
        {
            shownNodes.Clear();
            var q = searchField.value?.Trim();
            var filtering = !string.IsNullOrEmpty(q) || !string.IsNullOrEmpty(stateFilter);
            if (filtering)
            {
                var hit = new HashSet<string>();
                void AddSubtree(TreeNode m) { if (!hit.Add(m.id)) return; foreach (var c in m.children) AddSubtree(c); }
                foreach (var n in allNodes)
                {
                    if (!string.IsNullOrEmpty(stateFilter) && (n.state != stateFilter || (stateFilter == "unpaired" && n.inPairedComponent))) continue;
                    if (!string.IsNullOrEmpty(q) && n.name.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    for (var a = n; a != null; a = a.parent != null && byId.TryGetValue(a.parent, out var p) ? p : null)
                        if (!hit.Add(a.id)) break;
                    AddSubtree(n);
                }
                var hiddenBelow = int.MaxValue;
                foreach (var n in allNodes)
                {
                    if (n.depth > hiddenBelow) continue;
                    hiddenBelow = int.MaxValue;
                    if (hit.Contains(n.id)) shownNodes.Add(n);
                    if (collapsed.Contains(n.id)) hiddenBelow = n.depth;
                }
            }
            else
            {
                var hiddenBelow = int.MaxValue;
                foreach (var n in allNodes)
                {
                    if (n.depth > hiddenBelow) continue;
                    hiddenBelow = int.MaxValue;
                    shownNodes.Add(n);
                    if (collapsed.Contains(n.id)) hiddenBelow = n.depth;
                }
            }

            if (filtering && allNodes.Count > 0)
            {
                countLabel.text = $"{shownNodes.Count}/{allNodes.Count}";
                countLabel.style.display = DisplayStyle.Flex;
            }
            else
            {
                countLabel.style.display = DisplayStyle.None;
            }

            listView.style.display = shownNodes.Count > 0 ? DisplayStyle.Flex : DisplayStyle.None;
            listView.RefreshItems();
        }

        VisualElement MakeRow()
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-row");

            var fold = new Toggle();
            fold.AddToClassList(Foldout.toggleUssClassName);
            fold.AddToClassList("f2u-fold-btn");
            var foldSize = NativeUi.IconSize;
            fold.style.width = foldSize;
            fold.style.height = foldSize;
            fold.RegisterValueChangedCallback(e =>
            {
                if (!(row.userData is TreeNode n) || n.children.Count == 0) return;
                if (e.newValue) collapsed.Remove(n.id);
                else collapsed.Add(n.id);
                RebuildShown();
            });
            fold.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            fold.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            row.Add(fold);

            var typeIcon = FigmaIcons.CreateIcon(null, NativeUi.IconSize);
            typeIcon.name = "f2u-type-icon";
            typeIcon.AddToClassList("f2u-type-icon");
            typeIcon.style.marginRight = 3f;
            row.Add(typeIcon);

            var name = new Label { pickingMode = PickingMode.Ignore };
            name.AddToClassList("f2u-name");
            row.Add(name);

            var typeTag = new Label { pickingMode = PickingMode.Ignore };
            typeTag.AddToClassList("f2u-muted");
            row.Add(typeTag);

            var bindSlot = NativeUi.CreateBindSlot();
            NativeUi.WireBindSlotClick(bindSlot);
            row.Add(bindSlot);

            FigmaDragHelper.AttachDrag(row, dragPayloads,
                () => row.userData is TreeNode n ? new[] { FigmaDragHelper.NodeDrag, n.id, n.name } : null,
                () =>
                {
                    if (row.userData is TreeNode n) SelectNode(n.id, true);
                });

            return row;
        }

        void BindRow(VisualElement row, int idx)
        {
            var n = shownNodes[idx];
            row.userData = n;
            var indentUnit = Mathf.Max(10f, Mathf.Round(EditorGUIUtility.singleLineHeight * 0.7f));
            row.style.paddingLeft = 4f + n.depth * indentUnit;

            var fold = row.Q<Toggle>();
            var hasKids = n.children.Count > 0;
            fold.style.visibility = hasKids ? Visibility.Visible : Visibility.Hidden;
            fold.SetValueWithoutNotify(!collapsed.Contains(n.id));

            var typeIcon = row.Q<VisualElement>("f2u-type-icon");
            FigmaIcons.SetIconType(typeIcon, n.type);

            var labels = row.Query<Label>().ToList();
            labels[0].text = n.name ?? "";
            labels[1].text = n.type ?? "";

            row.EnableInClassList("f2u-row--selected", n.id == selectedId);
            row.EnableInClassList("f2u-row--lit", litKey != null && n.names.Contains(litKey));
            row.EnableInClassList("f2u-row--dim", !n.visible || n.skip != null);
            row.EnableInClassList("f2u-row--component", n.inComponent);

            var bindSlot = row.Q<VisualElement>(className: "f2u-row-bind");
            var errState = n.names
                .Select(k => keyStates.TryGetValue(k, out var st) ? st : LeafFault.None)
                .FirstOrDefault(st => st != LeafFault.None);

            if (errState != LeafFault.None)
            {
                NativeUi.SetBindSlot(bindSlot, "error", errState.ToString(), () => SelectNode(n.id, true), hoverUnlink: false);
            }
            else if (n.unity != null)
            {
                var uName = NativeUi.UnityTargetLabel(n.unity);
                var direct = n.pair != null;
                var canUnbind = direct && isRowWritable(n.pair);
                if (canUnbind)
                    NativeUi.SetBindSlot(bindSlot, "direct", uName, () => UnpairRequested?.Invoke(n, n.pair), hoverUnlink: true);
                else
                    NativeUi.SetBindSlot(bindSlot, direct ? "direct" : "inherited", uName, () => SelectNode(n.id, true), hoverUnlink: false);
            }
            else
            {
                NativeUi.SetBindSlot(bindSlot, null, null);
            }

            row.tooltip = n.skip != null ? n.skip : n.type;
        }
    }

    sealed class FigmaPropsPane : IFigmaPropsView
    {
        public VisualElement Root { get; }
        readonly Label headerIconLabel;
        readonly VisualElement headerIcon;
        readonly ScrollView scroll;
        readonly ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads;
        readonly HashSet<string> collapsedSections = new HashSet<string>();

        string selectedFieldPath;
        TreeNode currentNode;
        readonly List<VisualElement> fieldRows = new List<VisualElement>();

        public event Action<TreeNode, Field> FieldSelected;
        public event Action<TreeNode, Field, int> FieldBindingSelected;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<TreeNode, string, Vector2> AddComponentRequested;
        public event Action<TreeNode, List<object>, List<List<object>>> RemoveComponentRequested;
        public event Action<TreeNode, string, string, VisualElement> PickRefAssetRequested;

        public FigmaPropsPane(ConditionalWeakTable<VisualElement, Func<string[]>> dragPayloads)
        {
            this.dragPayloads = dragPayloads;

            Root = new VisualElement();
            Root.AddToClassList("f2u-col");
            Root.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");
            headerIcon = FigmaIcons.CreateIcon(null, NativeUi.IconSize);
            headerIcon.style.display = DisplayStyle.None;
            bar.Add(headerIcon);
            headerIconLabel = new Label();
            headerIconLabel.AddToClassList("f2u-bar-label");
            bar.Add(headerIconLabel);
            Root.Add(bar);

            scroll = new ScrollView();
            scroll.AddToClassList("f2u-scroll");
            Root.Add(scroll);
        }

        public void Clear()
        {
            currentNode = null;
            selectedFieldPath = null;
            FigmaIcons.SetIconType(headerIcon, null);
            headerIcon.style.display = DisplayStyle.None;
            headerIconLabel.text = "";
            fieldRows.Clear();
            scroll.Clear();
        }

        public void ShowFields(TreeNode node, IReadOnlyList<Field> fields, object componentsInfo,
            Func<TreeNode, string, bool> isOwnRule, Func<List<object>, bool> isWritableRow)
        {
            var keepOffset = currentNode?.id == node?.id ? scroll.scrollOffset : Vector2.zero;
            if (currentNode?.id != node?.id) selectedFieldPath = null;
            currentNode = node;
            fieldRows.Clear();
            scroll.Clear();

            if (node == null)
            {
                FigmaIcons.SetIconType(headerIcon, null);
                headerIcon.style.display = DisplayStyle.None;
                headerIconLabel.text = "";
                return;
            }

            FigmaIcons.SetIconType(headerIcon, node.type);
            headerIcon.style.display = DisplayStyle.Flex;
            headerIconLabel.text = node.name ?? "";
            scroll.schedule.Execute(() => scroll.scrollOffset = keepOffset);

            if (componentsInfo != null) RenderComponents(node, componentsInfo, isWritableRow);

            if (fields == null) return;

            var bySection = new Dictionary<string, List<Field>>();
            foreach (var f in fields)
            {
                if (f.path.StartsWith("transform.m") && f.path != "transform.m02" && f.path != "transform.m12" && f.pairs.Count == 0
                    && f.value is double m && m == (f.path == "transform.m00" || f.path == "transform.m11" ? 1 : 0))
                    continue;
                var sec = FigmaProjection.SectionOf(f.path);
                if (!bySection.TryGetValue(sec, out var list))
                {
                    list = new List<Field>();
                    bySection[sec] = list;
                }
                list.Add(f);
            }

            var orderedSections = bySection
                .OrderBy(kv => FigmaProjection.SectionOrderOf(kv.Key))
                .ThenBy(kv => kv.Key, StringComparer.Ordinal);

            foreach (var kv in orderedSections)
            {
                var secName = kv.Key;
                var foldout = new Foldout
                {
                    text = secName,
                    value = !collapsedSections.Contains(secName),
                };
                foldout.AddToClassList("f2u-sec-foldout");
                foldout.RegisterValueChangedCallback(e =>
                {
                    if (e.newValue) collapsedSections.Remove(secName);
                    else collapsedSections.Add(secName);
                });

                foreach (var f in kv.Value)
                {
                    var row = new VisualElement();
                    row.AddToClassList("f2u-row");
                    row.style.minHeight = NativeUi.RowHeight;
                    row.style.paddingLeft = 4f;
                    row.style.paddingRight = 2f;
                    row.userData = f;
                    row.EnableInClassList("f2u-row--selected", f.path == selectedFieldPath);

                    var pathLabel = new Label(FigmaProjection.LabelOf(f.path)) { tooltip = f.path, pickingMode = PickingMode.Ignore };
                    pathLabel.AddToClassList("f2u-field-key");
                    row.Add(pathLabel);

                    var valBox = BuildValuePreview(f.value);
                    valBox.AddToClassList("f2u-field-val");
                    row.Add(valBox);

                    var bindSlot = NativeUi.CreateBindSlot();
                    NativeUi.WireBindSlotClick(bindSlot);
                    ApplyFieldBindSlot(node, f, bindSlot, isWritableRow);
                    row.Add(bindSlot);

                    var capturedField = f;
                    FigmaDragHelper.AttachDrag(row, dragPayloads,
                        () => new[] { FigmaDragHelper.LeafDrag, node.id, capturedField.path },
                        () =>
                        {
                            SelectFieldVisual(capturedField);
                            FieldSelected?.Invoke(node, capturedField);
                        });

                    fieldRows.Add(row);
                    foldout.Add(row);

                    foreach (var l in f.pairs ?? new List<Leaf>())
                    {
                        if (!Land.VisibleFault(l)) continue;
                        var faultText = $"{NativeUi.UnityTargetLabel(l.Unity)}.{l.Property} — {l.resolution.detail}";
                        var fault = new Label(faultText)
                        {
                            tooltip = faultText,
                            pickingMode = PickingMode.Position,
                        };
                        fault.AddToClassList("f2u-fault-line");
                        foldout.Add(fault);
                    }

                    RenderRefs(foldout, node, f, isWritableRow);
                }
                scroll.Add(foldout);
            }
        }

        void SelectFieldVisual(Field f)
        {
            selectedFieldPath = f?.path;
            foreach (var r in fieldRows)
                r.EnableInClassList("f2u-row--selected", r.userData == f);
        }

        void ApplyFieldBindSlot(TreeNode n, Field f, VisualElement slot,
            Func<List<object>, bool> isWritableRow)
        {
            if (f.pairs == null || f.pairs.Count == 0)
            {
                NativeUi.SetBindSlot(slot, null, null);
                return;
            }
            var hasError = false;
            var entries = new List<(Leaf leaf, string label, bool writable)>();
            foreach (var l in f.pairs)
            {
                if (Land.VisibleFault(l)) hasError = true;
                var declared = l.declared ?? l.pair;
                var writable = declared != null && isWritableRow != null && isWritableRow(declared);
                var targetName = NativeUi.UnityTargetLabel(l.Unity);
                var label = string.IsNullOrEmpty(l.Property) ? targetName : targetName + "." + l.Property;
                entries.Add((l, label, writable));
            }

            var writableEntries = entries.Where(x => x.writable).ToList();
            var tip = string.Join("\n", entries.Select(x => x.label));
            var visualState = hasError ? "error" : (writableEntries.Count > 0 ? "direct" : "inherited");

            if (entries.Count == 1 && entries[0].writable)
            {
                var decl = entries[0].leaf.declared ?? entries[0].leaf.pair;
                NativeUi.SetBindSlot(slot, visualState, tip, () => UnpairRequested?.Invoke(n, decl), hoverUnlink: true);
            }
            else if (entries.Count > 1)
            {
                NativeUi.SetBindSlot(slot, visualState, tip, () =>
                {
                    var menu = new GenericMenu();
                    for (var i = 0; i < entries.Count; i++)
                    {
                        var idx = i;
                        menu.AddItem(new GUIContent(NativeUi.SafeMenuText(entries[i].label)), false, () =>
                        {
                            SelectFieldVisual(f);
                            FieldBindingSelected?.Invoke(n, f, idx);
                        });
                    }
                    if (writableEntries.Count > 0)
                    {
                        menu.AddSeparator("");
                        foreach (var we in writableEntries)
                        {
                            var decl = we.leaf.declared ?? we.leaf.pair;
                            menu.AddItem(new GUIContent("Unbind " + NativeUi.SafeMenuText(we.label)), false,
                                () => UnpairRequested?.Invoke(n, decl));
                        }
                    }
                    menu.ShowAsContext();
                }, hoverUnlink: false);
            }
            else
            {
                NativeUi.SetBindSlot(slot, visualState, tip, () =>
                {
                    SelectFieldVisual(f);
                    FieldSelected?.Invoke(n, f);
                }, hoverUnlink: false);
            }
        }

        void RenderComponents(TreeNode n, object comps, Func<List<object>, bool> isWritableRow)
        {
            var key = comps.At("key").Str();
            var kind = comps.At("kind").Str();
            if (kind == "none" || kind == "object")
            {
                var row = new VisualElement();
                row.AddToClassList("f2u-row");
                row.style.minHeight = NativeUi.RowHeight;
                row.style.paddingLeft = 4f;
                row.Add(NativeUi.Icon(kind == "none" ? "SceneVisHidden" : "Prefab Icon"));
                var lbl = new Label(kind == "none" ? "none" : Apply.TypeName(comps.At("unity").Str()) ?? "Prefab")
                {
                    tooltip = key,
                };
                lbl.AddToClassList("f2u-muted");
                row.Add(lbl);
                scroll.Add(row);
                return;
            }

            var rows = comps.At("rows").Arr().Select(r => r.Arr()).ToList();
            var head = new VisualElement();
            head.AddToClassList("f2u-row");
            head.style.minHeight = NativeUi.RowHeight;
            head.style.paddingLeft = 4f;
            head.style.paddingRight = 2f;
            var title = new Label("Components");
            title.AddToClassList("f2u-name");
            head.Add(title);

            var addBtn = new ToolbarButton { tooltip = "Add Component" };
            addBtn.style.marginLeft = StyleKeyword.Auto;
            addBtn.Add(NativeUi.Icon("Toolbar Plus"));
            addBtn.clicked += () => AddComponentRequested?.Invoke(n, key, addBtn.worldBound.position);
            head.Add(addBtn);
            scroll.Add(head);

            foreach (var r in rows)
            {
                var row = new VisualElement();
                row.AddToClassList("f2u-row");
                row.style.minHeight = NativeUi.RowHeight;
                row.style.paddingLeft = 10f;
                row.style.paddingRight = 2f;
                var t = Apply.TypeOf(r[2] as string);
                var icon = NativeUi.TextureIcon(t != null ? EditorGUIUtility.ObjectContent(null, t).image : null);
                icon.style.marginRight = 4f;
                row.Add(icon);
                var name = new Label(Apply.TypeName(r[2] as string));
                name.AddToClassList("f2u-name");
                row.Add(name);

                var slot = NativeUi.CreateBindSlot();
                NativeUi.WireBindSlotClick(slot);
                var writable = isWritableRow != null && isWritableRow(r);
                var captured = r;
                NativeUi.SetBindSlot(slot, writable ? "direct" : "inherited", r[0] as string,
                    writable ? (Action)(() => RemoveComponentRequested?.Invoke(n, captured, rows)) : null, hoverUnlink: writable);
                row.Add(slot);
                scroll.Add(row);
            }
        }

        void RenderRefs(VisualElement container, TreeNode n, Field f, Func<List<object>, bool> isWritableRow)
        {
            if (f.refs == null) return;
            foreach (var r in f.refs)
            {
                if (r.rows.Count == 0)
                {
                    var row = new VisualElement();
                    row.AddToClassList("f2u-ref-row");
                    row.style.minHeight = NativeUi.RowHeight;
                    var btn = new Button { tooltip = r.key };
                    btn.AddToClassList("f2u-ref-btn");
                    btn.Add(NativeUi.Icon("Search Icon"));
                    var lbl = new Label(r.key) { pickingMode = PickingMode.Ignore };
                    lbl.AddToClassList("f2u-muted");
                    btn.Add(lbl);
                    var refKey = r.key;
                    btn.clicked += () => PickRefAssetRequested?.Invoke(n, f.path, refKey, btn);
                    row.Add(btn);
                    container.Add(row);
                    continue;
                }

                foreach (var rr in r.rows)
                {
                    var gid = rr[2] as string;
                    var asset = Apply.Resolve(gid);
                    var assetName = asset != null ? asset.name : NativeUi.UnityTargetLabel(gid);
                    var row = new VisualElement();
                    row.AddToClassList("f2u-ref-row");
                    row.style.minHeight = NativeUi.RowHeight;
                    var btn = new Button { tooltip = assetName };
                    btn.AddToClassList("f2u-ref-btn");
                    btn.Add(NativeUi.TextureIcon(asset != null ? EditorGUIUtility.ObjectContent(asset, asset.GetType()).image : null));
                    var lbl = new Label(asset != null ? asset.name : "?") { pickingMode = PickingMode.Ignore };
                    lbl.AddToClassList("f2u-name");
                    btn.Add(lbl);
                    var refKey = r.key;
                    btn.clicked += () => PickRefAssetRequested?.Invoke(n, f.path, refKey, btn);
                    row.Add(btn);

                    var slot = NativeUi.CreateBindSlot();
                    NativeUi.WireBindSlotClick(slot);
                    var writable = isWritableRow != null && isWritableRow(rr);
                    var declared = rr;
                    NativeUi.SetBindSlot(slot, writable ? "direct" : "inherited", r.key,
                        writable ? (Action)(() => UnpairRequested?.Invoke(n, declared)) : null, hoverUnlink: writable);
                    row.Add(slot);
                    container.Add(row);
                }
            }
        }

        static VisualElement BuildValuePreview(object v)
        {
            var box = new VisualElement { pickingMode = PickingMode.Ignore };
            switch (v)
            {
                case null:
                    box.Add(NativeUi.Icon("TestIgnored"));
                    return box;
                case bool b:
                    var toggle = new Toggle { value = b, pickingMode = PickingMode.Ignore };
                    toggle.SetEnabled(false);
                    box.Add(toggle);
                    return box;
                case string s:
                    var sl = new Label(s.Length > 48 ? s.Substring(0, 48) + "…" : s) { pickingMode = PickingMode.Ignore };
                    sl.AddToClassList("f2u-muted");
                    box.Add(sl);
                    return box;
                case Dictionary<string, object> o when o.ContainsKey("r") && o.ContainsKey("g"):
                    box.Add(MakeColorField(Rgba(o)));
                    return box;
                case List<object> l:
                    var solid = l.LastOrDefault(p => p.At("type").Str() == "SOLID" && !(p.At("visible") is bool vis && !vis));
                    if (solid != null)
                    {
                        box.Add(MakeColorField(Rgba(PaintColor(solid))));
                        return box;
                    }
                    var cnt = new Label($"[{l.Count}]") { pickingMode = PickingMode.Ignore };
                    cnt.AddToClassList("f2u-muted");
                    box.Add(cnt);
                    return box;
                case double d:
                    var dl = new Label(d.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)) { pickingMode = PickingMode.Ignore };
                    dl.AddToClassList("f2u-muted");
                    box.Add(dl);
                    return box;
                default:
                    var j = Json.Write(v);
                    var jl = new Label(j.Length > 48 ? j.Substring(0, 48) + "…" : j) { pickingMode = PickingMode.Ignore };
                    jl.AddToClassList("f2u-muted");
                    box.Add(jl);
                    return box;
            }
        }

        static ColorField MakeColorField(Color c)
        {
            var cf = new ColorField
            {
                value = c,
                showEyeDropper = false,
                showAlpha = true,
                pickingMode = PickingMode.Ignore,
            };
            cf.SetEnabled(false);
            cf.style.flexGrow = 1f;
            cf.style.maxWidth = EditorGUIUtility.singleLineHeight * 4f;
            return cf;
        }

        static Color Rgba(Dictionary<string, object> o) => new Color(
            (float)o.At("r").Num(), (float)o.At("g").Num(), (float)o.At("b").Num(),
            o.ContainsKey("a") ? (float)o.At("a").Num() : 1f);

        static Dictionary<string, object> PaintColor(object p)
        {
            var c = p.At("color");
            var a = (c.At("a") is double ca ? ca : 1.0) * (p.At("opacity") is double o ? o : 1.0);
            return new Dictionary<string, object> { ["r"] = c.At("r"), ["g"] = c.At("g"), ["b"] = c.At("b"), ["a"] = a };
        }
    }
}

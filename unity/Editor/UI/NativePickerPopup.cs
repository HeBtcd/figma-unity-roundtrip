using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    sealed class NativePickerPopup
    {
        public readonly struct Entry
        {
            public readonly string label;
            public readonly string detail;
            public readonly Texture icon;
            public readonly object value;

            public Entry(string label, string detail, Texture icon, object value)
            {
                this.label = label;
                this.detail = detail;
                this.icon = icon;
                this.value = value;
            }
        }

        readonly VisualElement root;
        VisualElement veil;

        public NativePickerPopup(VisualElement root)
        {
            this.root = root;
        }

        public bool IsOpen => veil != null;

        public void Close()
        {
            var old = veil;
            veil = null;
            old?.RemoveFromHierarchy();
        }

        public void Show(Vector2 worldAnchor, IReadOnlyList<Entry> entries, Action<Entry> onPick, Func<string, Entry?> customEntryBuilder = null, string caption = null, VisualElement options = null)
        {
            Close();
            if (root == null) return;

            var current = veil = new VisualElement { focusable = true, name = "f2u-picker-veil" };
            veil.AddToClassList("f2u-veil");
            veil.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.target == veil) Close();
            });
            veil.RegisterCallback<DetachFromPanelEvent>(_ => { if (veil == current) Close(); });

            var box = new VisualElement { name = "f2u-picker-box" };
            box.AddToClassList("f2u-popup");
            var minW = Mathf.Max(180f, EditorGUIUtility.singleLineHeight * 12f);
            box.style.minWidth = Mathf.Min(minW, root.contentRect.width * 0.8f);
            box.style.width = Mathf.Min(Mathf.Max(minW, EditorGUIUtility.singleLineHeight * 28f), root.contentRect.width - 8f);
            if (!string.IsNullOrEmpty(caption))
            {
                var heading = new Label(caption) { tooltip = caption };
                heading.AddToClassList("f2u-name");
                heading.style.unityFontStyleAndWeight = FontStyle.Bold;
                heading.style.marginLeft = 4;
                heading.style.marginBottom = 3;
                box.Add(heading);
            }

            if (options != null) box.Add(options);
            var search = new ToolbarSearchField { name = "f2u-picker-search" };
            search.AddToClassList("f2u-search");
            search.style.flexGrow = 0f;
            // The toolbar's horizontal flex basis would collapse the search
            // field in this vertical popup, clipping a single matching row.
            search.style.flexBasis = StyleKeyword.Auto;
            search.style.flexShrink = 0f;
            search.style.height = NativeUi.RowHeight;
            box.Add(search);

            var filtered = entries.ToList();
            var list = new ListView
            {
                fixedItemHeight = NativeUi.RowHeight,
                selectionType = SelectionType.Single,
                itemsSource = filtered,
                makeItem = () =>
                {
                    var row = new VisualElement();
                    row.AddToClassList("f2u-row");
                    var img = NativeUi.TextureIcon(null);
                    var title = new Label();
                    title.AddToClassList("f2u-name");
                    title.style.maxWidth = Length.Percent(72);
                    title.style.flexShrink = 0;
                    var sub = new Label();
                    sub.AddToClassList("f2u-muted");
                    row.Add(img);
                    row.Add(title);
                    row.Add(sub);
                    object pressed = null;
                    row.RegisterCallback<PointerDownEvent>(e => pressed = e.button == 0 ? row.userData : null, TrickleDown.TrickleDown);
                    row.RegisterCallback<PointerCancelEvent>(_ => pressed = null);
                    row.RegisterCallback<PointerUpEvent>(e =>
                    {
                        var original = pressed;
                        pressed = null;
                        if (current == veil && e.button == 0 && original != null
                            && ReferenceEquals(original, row.userData) && row.userData is Entry picked)
                        {
                            Close();
                            onPick?.Invoke(picked);
                            e.StopPropagation();
                        }
                    });
                    return row;
                },
                bindItem = (el, idx) =>
                {
                    var item = filtered[idx];
                    el.userData = item;
                    el.name = "f2u-pick-" + (item.label ?? "");
                    el.Q<Image>().image = item.icon;
                    var labels = el.Query<Label>().ToList();
                    labels[0].text = item.label ?? "";
                    labels[1].text = item.detail ?? "";
                    el.tooltip = string.IsNullOrEmpty(item.detail) ? item.label : item.label + "\n" + item.detail;
                },
            };
            list.AddToClassList("f2u-scroll");
            list.style.flexGrow = 0f;
            list.style.minHeight = NativeUi.RowHeight + 4f;
            box.Add(list);
            var empty = new Label { name = "f2u-picker-empty" };
            empty.AddToClassList("f2u-detail");
            box.Add(empty);

            void ApplyFilter(string q)
            {
                filtered.Clear();
                if (string.IsNullOrEmpty(q)) filtered.AddRange(entries);
                else
                {
                    foreach (var e in entries)
                    {
                        if ((e.label != null && e.label.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0)
                            || (e.detail != null && e.detail.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0))
                            filtered.Add(e);
                    }
                    if (customEntryBuilder != null && !filtered.Any(x => string.Equals(x.label, q.Trim(), StringComparison.Ordinal)))
                    {
                        var custom = customEntryBuilder(q.Trim());
                        if (custom.HasValue) filtered.Add(custom.Value);
                    }
                }
                var estRows = Mathf.Clamp(filtered.Count, 1, 14);
                list.style.height = estRows * NativeUi.RowHeight + 4f;
                empty.text = entries.Count == 0 ? "No matching assets available" : "No results for this search";
                empty.style.display = filtered.Count == 0 ? DisplayStyle.Flex : DisplayStyle.None;
                list.style.display = filtered.Count > 0 ? DisplayStyle.Flex : DisplayStyle.None;
                list.RefreshItems();
                if (filtered.Count > 0)
                {
                    list.SetSelectionWithoutNotify(new[] { 0 });
                    list.ScrollToItem(0);
                }
                else list.ClearSelection();
            }

            ApplyFilter(null);
            search.RegisterValueChangedCallback(e => ApplyFilter(e.newValue));

            void ConfirmSelected()
            {
                var idx = list.selectedIndex;
                if (idx >= 0 && idx < filtered.Count)
                {
                    var picked = filtered[idx];
                    Close();
                    onPick?.Invoke(picked);
                }
            }

            veil.RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.Escape) { Close(); e.StopPropagation(); return; }
                if (e.keyCode == KeyCode.Return || e.keyCode == KeyCode.KeypadEnter) { ConfirmSelected(); e.StopPropagation(); return; }
                if (e.keyCode == KeyCode.DownArrow && filtered.Count > 0)
                {
                    var next = Mathf.Min(filtered.Count - 1, list.selectedIndex < 0 ? 0 : list.selectedIndex + 1);
                    list.SetSelectionWithoutNotify(new[] { next });
                    list.ScrollToItem(next);
                    e.StopPropagation();
                }
                else if (e.keyCode == KeyCode.UpArrow && filtered.Count > 0)
                {
                    var prev = Mathf.Max(0, list.selectedIndex <= 0 ? 0 : list.selectedIndex - 1);
                    list.SetSelectionWithoutNotify(new[] { prev });
                    list.ScrollToItem(prev);
                    e.StopPropagation();
                }
            }, TrickleDown.TrickleDown);

            veil.Add(box);
            var local = root.WorldToLocal(worldAnchor);
            box.style.left = local.x;
            box.style.top = local.y;
            box.RegisterCallback<GeometryChangedEvent>(_ =>
            {
                if (veil != current) return;
                var r = root.contentRect;
                var bw = box.layout.width;
                var bh = box.layout.height;
                if (float.IsNaN(bw) || float.IsNaN(bh) || float.IsNaN(r.width)) return;
                box.style.left = Mathf.Clamp(local.x, r.xMin, Mathf.Max(r.xMin, r.xMax - bw));
                box.style.top = Mathf.Clamp(local.y, r.yMin, Mathf.Max(r.yMin, r.yMax - bh));
            });

            root.Add(veil);
            search.schedule.Execute(() => { if (veil == current) (search.Q("unity-text-input") ?? (VisualElement)search).Focus(); });
        }
    }
}

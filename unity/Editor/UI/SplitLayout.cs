using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    static class NativeUi
    {
        public static float RowHeight => EditorGUIUtility.singleLineHeight + 2f;
        public static float IconSize => Mathf.Max(12f, Mathf.Round(EditorGUIUtility.singleLineHeight * 0.85f));

        public static Image Icon(string name, float scale = 1f)
        {
            var size = Mathf.Round(IconSize * scale);
            var img = new Image
            {
                image = string.IsNullOrEmpty(name) ? null : EditorGUIUtility.IconContent(name).image,
                scaleMode = ScaleMode.ScaleToFit,
                pickingMode = PickingMode.Ignore,
            };
            img.style.width = size;
            img.style.height = size;
            img.style.flexShrink = 0;
            return img;
        }

        public static Image TextureIcon(Texture tex)
        {
            var size = IconSize;
            var img = new Image
            {
                image = tex,
                scaleMode = ScaleMode.ScaleToFit,
                pickingMode = PickingMode.Ignore,
            };
            img.style.width = size;
            img.style.height = size;
            img.style.flexShrink = 0;
            return img;
        }

        sealed class BindIndicatorRefs
        {
            public VisualElement Icon;
            public Label Count;
        }

        static readonly string[] StatusPillKindClasses =
        {
            "f2u-status-pill--excl",
            "f2u-status-pill--pass",
            "f2u-status-pill--swap",
            "f2u-status-pill--ro",
        };

        public static Label CreateStatusPill(string name = null)
        {
            var pill = new Label { pickingMode = PickingMode.Ignore };
            if (!string.IsNullOrEmpty(name)) pill.name = name;
            pill.AddToClassList("f2u-status-pill");
            pill.style.display = DisplayStyle.None;
            return pill;
        }

        public static void SetStatusPill(Label pill, string text, string kind, string tooltip = null)
        {
            if (pill == null) return;
            foreach (var cls in StatusPillKindClasses) pill.RemoveFromClassList(cls);
            if (string.IsNullOrEmpty(kind))
            {
                pill.text = string.Empty;
                pill.tooltip = null;
                pill.pickingMode = PickingMode.Ignore;
                pill.style.display = DisplayStyle.None;
                return;
            }
            pill.text = text ?? string.Empty;
            pill.tooltip = string.IsNullOrEmpty(tooltip) ? null : tooltip;
            pill.pickingMode = string.IsNullOrEmpty(tooltip) ? PickingMode.Ignore : PickingMode.Position;
            pill.AddToClassList("f2u-status-pill--" + kind);
            pill.style.display = DisplayStyle.Flex;
        }

        public static VisualElement CreateBindIndicator(string name = null)
        {
            var slot = new VisualElement { pickingMode = PickingMode.Ignore };
            if (!string.IsNullOrEmpty(name)) slot.name = name;
            slot.AddToClassList("f2u-row-bind");
            slot.AddToClassList("f2u-bind-indicator");
            slot.style.display = DisplayStyle.None;

            var icon = EditorIcons.Create(EditorIconKind.Linked, Mathf.Max(11f, Mathf.Round(IconSize * 0.85f)));
            slot.Add(icon);

            var countLabel = new Label { pickingMode = PickingMode.Ignore };
            countLabel.AddToClassList("f2u-bind-count");
            countLabel.style.display = DisplayStyle.None;
            slot.Add(countLabel);

            slot.userData = new BindIndicatorRefs { Icon = icon, Count = countLabel };
            return slot;
        }

        public static void SetBindIndicator(VisualElement slot, string state, int count, string tooltip)
        {
            if (slot == null) return;
            slot.RemoveFromClassList("f2u-bind-indicator--inherited");
            slot.RemoveFromClassList("f2u-row-bind--inherited");

            var refs = slot.userData as BindIndicatorRefs;
            var countLabel = refs != null ? refs.Count : slot.Q<Label>(className: "f2u-bind-count");

            if (state != "direct" && state != "inherited")
            {
                slot.tooltip = null;
                slot.pickingMode = PickingMode.Ignore;
                slot.style.display = DisplayStyle.None;
                if (countLabel != null)
                {
                    countLabel.text = string.Empty;
                    countLabel.style.display = DisplayStyle.None;
                }
                return;
            }

            if (state == "inherited")
            {
                slot.AddToClassList("f2u-bind-indicator--inherited");
                slot.AddToClassList("f2u-row-bind--inherited");
            }
            if (refs?.Icon != null) EditorIcons.SetKind(refs.Icon, EditorIconKind.Linked);

            if (countLabel != null)
            {
                if (count > 1)
                {
                    countLabel.text = $"×{count}";
                    countLabel.style.display = DisplayStyle.Flex;
                }
                else
                {
                    countLabel.text = string.Empty;
                    countLabel.style.display = DisplayStyle.None;
                }
            }

            slot.tooltip = string.IsNullOrEmpty(tooltip) ? null : tooltip;
            slot.pickingMode = PickingMode.Position;
            slot.style.display = DisplayStyle.Flex;
        }

        public static Button CreateHoverIconBtn(EditorIconKind kind, string name, string tooltip, Action onClick)
        {
            var btn = new Button(onClick) { tooltip = tooltip };
            if (!string.IsNullOrEmpty(name)) btn.name = name;
            btn.AddToClassList("f2u-icon-btn");
            var icon = EditorIcons.Create(kind, Mathf.Max(11f, Mathf.Round(IconSize * 0.8f)));
            btn.Add(icon);
            btn.userData = icon;
            btn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            btn.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            return btn;
        }

        public static void UpdateHoverIconBtn(Button btn, EditorIconKind kind, string tooltip, bool visible = true, bool active = false, bool enabled = true)
        {
            if (btn == null) return;
            btn.style.display = visible ? DisplayStyle.Flex : DisplayStyle.None;
            btn.tooltip = tooltip;
            btn.EnableInClassList("f2u-icon-btn--active", active);
            btn.SetEnabled(enabled);
            var icon = btn.userData as VisualElement ?? btn.Q<VisualElement>(className: "f2u-vec-icon");
            EditorIcons.SetKind(icon, kind);
        }

        public static VisualElement CreateHoverStrip(string name = null)
        {
            var strip = new VisualElement { pickingMode = PickingMode.Ignore };
            if (!string.IsNullOrEmpty(name)) strip.name = name;
            strip.AddToClassList("f2u-hover-actions");
            strip.AddToClassList("f2u-hover-strip");
            strip.style.display = DisplayStyle.None;

            var badge = new Label { pickingMode = PickingMode.Ignore };
            badge.AddToClassList("f2u-hover-bulk-badge");
            badge.style.display = DisplayStyle.None;
            strip.Add(badge);
            strip.userData = badge;
            return strip;
        }

        public static void SetHoverStripBulkCount(VisualElement strip, int bulkCount)
        {
            if (strip == null) return;
            var badge = strip.userData as Label ?? strip.Q<Label>(className: "f2u-hover-bulk-badge");
            if (badge == null)
            {
                badge = new Label { pickingMode = PickingMode.Ignore };
                badge.AddToClassList("f2u-hover-bulk-badge");
                strip.Insert(0, badge);
                strip.userData = badge;
            }
            if (bulkCount > 1)
            {
                badge.text = $"×{bulkCount}";
                badge.style.display = DisplayStyle.Flex;
            }
            else
            {
                badge.text = string.Empty;
                badge.style.display = DisplayStyle.None;
            }
        }

        static readonly Dictionary<string, string> TargetLabelCache = new Dictionary<string, string>(StringComparer.Ordinal);

        public static void ClearTargetLabelCache() => TargetLabelCache.Clear();

        public static void WarmTargetLabels(IEnumerable<string> targetKeys)
        {
            if (targetKeys == null) return;
            var missing = new List<string>();
            foreach (var k in targetKeys)
            {
                if (string.IsNullOrEmpty(k) || TargetLabelCache.ContainsKey(k)) continue;
                if (k.StartsWith("type:", StringComparison.Ordinal))
                {
                    TargetLabelCache[k] = Apply.TypeName(k) ?? k;
                    continue;
                }
                missing.Add(k);
            }
            if (missing.Count == 0) return;
            var resolved = Apply.ResolveAll(missing);
            foreach (var k in missing)
            {
                TargetLabelCache[k] = resolved.TryGetValue(k, out var obj) && obj != null ? obj.name : k;
            }
        }

        public static string UnityTargetLabel(string targetKey)
        {
            if (string.IsNullOrEmpty(targetKey)) return "";
            if (TargetLabelCache.TryGetValue(targetKey, out var cached)) return cached;
            if (targetKey.StartsWith("type:", StringComparison.Ordinal))
                return TargetLabelCache[targetKey] = Apply.TypeName(targetKey) ?? targetKey;
            var label = Apply.Resolve(targetKey)?.name ?? targetKey;
            TargetLabelCache[targetKey] = label;
            return label;
        }

        public static string ModKey => Application.platform == RuntimePlatform.OSXEditor ? "Cmd" : "Ctrl";

        public static string Tip(string title, string shortcut = null) =>
            string.IsNullOrEmpty(shortcut) ? title : $"{title} ({shortcut})";

        public static string SafeMenuText(string s) => (s ?? "").Replace("/", " ∕ ");

        public static void SetBorder(VisualElement el, float width, Color color)
        {
            var st = el.style;
            st.borderTopWidth = st.borderBottomWidth = st.borderLeftWidth = st.borderRightWidth = width;
            st.borderTopColor = st.borderBottomColor = st.borderLeftColor = st.borderRightColor = color;
        }

        public static void SetRadius(VisualElement el, float r)
        {
            var st = el.style;
            st.borderTopLeftRadius = st.borderTopRightRadius = st.borderBottomLeftRadius = st.borderBottomRightRadius = r;
        }

        public static void SetZeroBox(VisualElement el)
        {
            var st = el.style;
            st.marginLeft = st.marginRight = st.marginTop = st.marginBottom = 0;
            st.paddingLeft = st.paddingRight = st.paddingTop = st.paddingBottom = 0;
        }
    }

    sealed class BusyOverlay : VisualElement
    {
        readonly Image spinner;
        IVisualElementScheduledItem scheduleItem;
        int frame;

        public BusyOverlay()
        {
            AddToClassList("f2u-busy");
            pickingMode = PickingMode.Position;
            style.display = DisplayStyle.None;

            spinner = NativeUi.Icon("WaitSpin00", 1.5f);
            Add(spinner);

            RegisterCallback<DetachFromPanelEvent>(_ => scheduleItem?.Pause());
        }

        public void SetBusy(bool busy)
        {
            style.display = busy ? DisplayStyle.Flex : DisplayStyle.None;
            if (busy)
            {
                scheduleItem ??= schedule.Execute(() =>
                {
                    spinner.image = EditorGUIUtility.IconContent($"WaitSpin{frame++ % 12:00}").image;
                }).Every(80);
                scheduleItem.Resume();
            }
            else
            {
                scheduleItem?.Pause();
            }
        }
    }

    class SplitLayout : VisualElement
    {
        readonly VisualElement[] panes;
        readonly VisualElement[] splitters;
        readonly float[] weights;
        readonly bool horizontal;

        public SplitLayout(bool horizontal, VisualElement[] panes, float[] initialWeights)
        {
            this.horizontal = horizontal;
            this.panes = panes ?? Array.Empty<VisualElement>();
            splitters = this.panes.Length > 1 ? new VisualElement[this.panes.Length - 1] : Array.Empty<VisualElement>();
            weights = new float[this.panes.Length];
            style.flexDirection = horizontal ? FlexDirection.Row : FlexDirection.Column;
            style.flexGrow = 1f;
            style.flexShrink = 1f;
            style.minWidth = 0f;
            style.minHeight = 0f;

            var sum = 0f;
            for (var i = 0; i < this.panes.Length; i++)
            {
                var w = initialWeights != null && i < initialWeights.Length && initialWeights[i] > 0f ? initialWeights[i] : 1f;
                weights[i] = w;
                sum += w;
            }
            if (sum <= 0f) sum = 1f;
            for (var i = 0; i < this.panes.Length; i++)
            {
                weights[i] /= sum;
                var pane = this.panes[i];
                pane.style.flexBasis = 0f;
                pane.style.minWidth = 0f;
                pane.style.minHeight = 0f;
                pane.style.flexShrink = 1f;
                pane.style.flexGrow = weights[i];
                Add(pane);
                if (i < this.panes.Length - 1)
                {
                    var s = BuildSplitter(i);
                    splitters[i] = s;
                    Add(s);
                }
            }
        }

        public void SetPaneVisible(int index, bool visible)
        {
            if (index < 0 || index >= panes.Length) return;
            panes[index].style.display = visible ? DisplayStyle.Flex : DisplayStyle.None;
            for (var i = 0; i < splitters.Length; i++)
            {
                var hasLeft = false;
                for (var l = 0; l <= i; l++)
                {
                    if (panes[l].style.display != DisplayStyle.None)
                    {
                        hasLeft = true;
                        break;
                    }
                }
                var hasRight = false;
                if (hasLeft)
                {
                    for (var r = i + 1; r < panes.Length; r++)
                    {
                        if (panes[r].style.display != DisplayStyle.None)
                        {
                            hasRight = true;
                            break;
                        }
                    }
                }
                if (splitters[i] != null)
                    splitters[i].style.display = (hasLeft && hasRight) ? DisplayStyle.Flex : DisplayStyle.None;
            }
        }

        VisualElement BuildSplitter(int leftIndex)
        {
            var bar = new VisualElement();
            bar.AddToClassList("f2u-splitter");
            if (!horizontal) bar.AddToClassList("f2u-splitter--v");
            var dragging = false;
            var lastPos = Vector2.zero;

            bar.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.button != 0) return;
                dragging = true;
                lastPos = e.position;
                bar.AddToClassList("f2u-splitter--active");
                bar.CapturePointer(e.pointerId);
                e.StopPropagation();
            });
            bar.RegisterCallback<PointerMoveEvent>(e =>
            {
                if (!dragging || !bar.HasPointerCapture(e.pointerId)) return;
                var totalSpan = horizontal ? layout.width : layout.height;
                if (float.IsNaN(totalSpan) || totalSpan <= 1f) return;

                var deltaPx = horizontal ? (e.position.x - lastPos.x) : (e.position.y - lastPos.y);
                lastPos = e.position;
                var deltaShare = deltaPx / totalSpan;

                var minShare = Mathf.Clamp((EditorGUIUtility.singleLineHeight * 4f) / totalSpan, 0.04f, 0.18f);
                var pairSum = weights[leftIndex] + weights[leftIndex + 1];
                var nextA = Mathf.Clamp(weights[leftIndex] + deltaShare, minShare, Mathf.Max(minShare, pairSum - minShare));
                var nextB = pairSum - nextA;
                weights[leftIndex] = nextA;
                weights[leftIndex + 1] = nextB;
                panes[leftIndex].style.flexGrow = nextA;
                panes[leftIndex + 1].style.flexGrow = nextB;
                e.StopPropagation();
            });
            bar.RegisterCallback<PointerUpEvent>(e =>
            {
                if (!dragging) return;
                dragging = false;
                bar.RemoveFromClassList("f2u-splitter--active");
                if (bar.HasPointerCapture(e.pointerId)) bar.ReleasePointer(e.pointerId);
                e.StopPropagation();
            });
            return bar;
        }
    }
}

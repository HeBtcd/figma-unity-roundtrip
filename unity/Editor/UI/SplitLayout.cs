using System;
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

        sealed class BindSlotMeta
        {
            public Action OnClick;
            public bool HoverUnlink;
            public string BaseIcon;
        }

        public static string UnityTargetLabel(string targetKey)
        {
            if (string.IsNullOrEmpty(targetKey)) return "";
            if (targetKey.StartsWith("type:", StringComparison.Ordinal))
                return Apply.TypeName(targetKey) ?? targetKey;
            return Apply.Resolve(targetKey)?.name ?? targetKey;
        }

        public static string SafeMenuText(string s) => (s ?? "").Replace("/", " ∕ ");

        public static VisualElement CreateBindSlot()
        {
            var slot = new VisualElement();
            slot.AddToClassList("f2u-row-bind");
            var size = IconSize + 2f;
            slot.style.width = size;
            slot.style.height = size;
            var icon = Icon(null);
            slot.Add(icon);
            return slot;
        }

        public static void SetBindSlot(VisualElement slot, string state, string tooltip, Action onClick = null, bool hoverUnlink = false)
        {
            if (slot == null) return;
            var icon = slot.Q<Image>();
            slot.RemoveFromClassList("f2u-row-bind--inherited");
            slot.RemoveFromClassList("f2u-row-bind--act");
            slot.tooltip = tooltip;

            if (icon == null) return;

            string baseIcon = null;
            switch (state)
            {
                case "direct":
                    baseIcon = "Linked";
                    icon.image = EditorGUIUtility.IconContent(baseIcon).image;
                    icon.style.display = DisplayStyle.Flex;
                    if (onClick != null) slot.AddToClassList("f2u-row-bind--act");
                    break;
                case "inherited":
                    baseIcon = "Linked";
                    icon.image = EditorGUIUtility.IconContent(baseIcon).image;
                    icon.style.display = DisplayStyle.Flex;
                    slot.AddToClassList("f2u-row-bind--inherited");
                    if (onClick != null) slot.AddToClassList("f2u-row-bind--act");
                    break;
                case "error":
                    baseIcon = "console.erroricon.sml";
                    icon.image = EditorGUIUtility.IconContent(baseIcon).image;
                    icon.style.display = DisplayStyle.Flex;
                    if (onClick != null) slot.AddToClassList("f2u-row-bind--act");
                    break;
                default:
                    icon.image = null;
                    icon.style.display = DisplayStyle.None;
                    slot.tooltip = null;
                    break;
            }

            slot.userData = new BindSlotMeta
            {
                OnClick = onClick,
                HoverUnlink = hoverUnlink,
                BaseIcon = baseIcon,
            };
        }

        public static void WireBindSlotClick(VisualElement slot)
        {
            slot.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (slot.userData is BindSlotMeta m && m.HoverUnlink && m.OnClick != null)
                {
                    var icon = slot.Q<Image>();
                    if (icon != null) icon.image = EditorGUIUtility.IconContent("Unlinked").image;
                }
            });
            slot.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (slot.userData is BindSlotMeta m)
                {
                    var icon = slot.Q<Image>();
                    if (icon != null) icon.image = string.IsNullOrEmpty(m.BaseIcon) ? null : EditorGUIUtility.IconContent(m.BaseIcon).image;
                }
            });
            slot.RegisterCallback<PointerDownEvent>(e =>
            {
                if (e.button == 0 && slot.userData is BindSlotMeta m && m.OnClick != null) e.StopPropagation();
            });
            slot.RegisterCallback<PointerUpEvent>(e =>
            {
                if (e.button == 0 && slot.userData is BindSlotMeta m && m.OnClick != null)
                {
                    m.OnClick();
                    e.StopPropagation();
                }
            });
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
        readonly float[] weights;
        readonly bool horizontal;

        public SplitLayout(bool horizontal, VisualElement[] panes, float[] initialWeights)
        {
            this.horizontal = horizontal;
            this.panes = panes ?? Array.Empty<VisualElement>();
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
                if (i < this.panes.Length - 1) Add(BuildSplitter(i));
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

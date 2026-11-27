using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("Layout/Figma Auto Layout")]
    [DisallowMultipleComponent]
    public class FigmaAutoLayout : LayoutGroup, ILayoutSelfController
    {
        public enum Direction { Horizontal, Vertical }
        public enum Align { Min, Center, Max }

        public Direction direction;
        public float itemSpacing;
        public bool spaceBetween;
        public float paddingLeft, paddingRight, paddingTop, paddingBottom;
        public Align primaryAlign, counterAlign;
        public bool wrap;
        public float counterAxisSpacing;

        int Main => direction == Direction.Horizontal ? 0 : 1;
        float PadStart(int axis) => axis == 0 ? paddingLeft : paddingTop;
        float PadEnd(int axis) => axis == 0 ? paddingRight : paddingBottom;
        float Pads(int axis) => PadStart(axis) + PadEnd(axis);
        static float Factor(Align a) => a == Align.Center ? .5f : a == Align.Max ? 1 : 0;

        static FigmaLayoutItem ItemOf(RectTransform r) => r.GetComponent<FigmaLayoutItem>();

        static FigmaLayoutItem.Sizing SizingOf(RectTransform r, int axis)
        {
            var i = ItemOf(r);
            return i == null ? FigmaLayoutItem.Sizing.Fixed : axis == 0 ? i.horizontal : i.vertical;
        }

        static float Clamp(RectTransform r, int axis, float v)
        {
            var i = ItemOf(r);
            if (i == null) return v;
            float min = axis == 0 ? i.minWidth : i.minHeight, max = axis == 0 ? i.maxWidth : i.maxHeight;
            if (max >= 0) v = Mathf.Min(v, max);
            if (min >= 0) v = Mathf.Max(v, min);
            return v;
        }

        static float Natural(RectTransform r, int axis) =>
            Clamp(r, axis, SizingOf(r, axis) == FigmaLayoutItem.Sizing.Hug ? LayoutUtility.GetPreferredSize(r, axis) : r.rect.size[axis]);

        float Content(int axis)
        {
            var kids = rectChildren;
            if (kids.Count == 0) return Pads(axis);
            if (axis == Main)
            {
                if (wrap) return rectTransform.rect.size[axis];
                float sum = 0;
                foreach (var k in kids) sum += SizingOf(k, axis) == FigmaLayoutItem.Sizing.Fill ? Clamp(k, axis, 0) : Natural(k, axis);
                return Pads(axis) + sum + (spaceBetween ? 0 : itemSpacing * (kids.Count - 1));
            }
            if (wrap)
            {
                float total = 0;
                var lines = Lines();
                for (int i = 0; i < lines.Count; i++) total += lines[i].cross + (i > 0 ? counterAxisSpacing : 0);
                return Pads(axis) + total;
            }
            float m = 0;
            foreach (var k in kids) if (SizingOf(k, axis) != FigmaLayoutItem.Sizing.Fill) m = Mathf.Max(m, Natural(k, axis));
            return Pads(axis) + m;
        }

        public override void CalculateLayoutInputHorizontal()
        {
            base.CalculateLayoutInputHorizontal();
            var c = Content(0);
            SetLayoutInputForAxis(c, c, -1, 0);
        }

        public override void CalculateLayoutInputVertical()
        {
            var c = Content(1);
            SetLayoutInputForAxis(c, c, -1, 1);
        }

        void SelfSize(int axis)
        {
            if (SizingOf(rectTransform, axis) != FigmaLayoutItem.Sizing.Hug) return;
            var parent = transform.parent;
            var item = ItemOf(rectTransform);
            if (parent != null && parent.GetComponent<ILayoutGroup>() is Behaviour b && b.isActiveAndEnabled && !(item != null && item.ignoreLayout)) return;
            m_Tracker.Add(this, rectTransform, axis == 0 ? DrivenTransformProperties.SizeDeltaX : DrivenTransformProperties.SizeDeltaY);
            rectTransform.SetSizeWithCurrentAnchors((RectTransform.Axis)axis, LayoutUtility.GetPreferredSize(rectTransform, axis));
        }

        public override void SetLayoutHorizontal()
        {
            m_Tracker.Clear();
            SelfSize(0);
            if (wrap) { foreach (var k in rectChildren) SizeChild(k, 0, Natural(k, 0)); return; }
            Arrange(0);
        }

        public override void SetLayoutVertical()
        {
            SelfSize(1);
            if (wrap) { ArrangeWrap(); return; }
            Arrange(1);
        }

        void SizeChild(RectTransform k, int axis, float size)
        {
            if (SizingOf(k, axis) == FigmaLayoutItem.Sizing.Fixed) return;
            m_Tracker.Add(this, k, axis == 0 ? DrivenTransformProperties.SizeDeltaX : DrivenTransformProperties.SizeDeltaY);
            k.SetSizeWithCurrentAnchors((RectTransform.Axis)axis, size);
        }

        void Place(RectTransform k, int axis, float pos)
        {
            m_Tracker.Add(this, k, DrivenTransformProperties.Anchors | (axis == 0 ? DrivenTransformProperties.AnchoredPositionX : DrivenTransformProperties.AnchoredPositionY));
            var min = k.anchorMin; var max = k.anchorMax; var p = k.anchoredPosition;
            if (axis == 0) { min.x = max.x = 0; p.x = pos + k.pivot.x * k.rect.width; }
            else { min.y = max.y = 1; p.y = -pos - (1 - k.pivot.y) * k.rect.height; }
            k.anchorMin = min; k.anchorMax = max; k.anchoredPosition = p;
        }

        void Arrange(int axis)
        {
            var kids = rectChildren;
            var inner = rectTransform.rect.size[axis] - Pads(axis);
            if (axis != Main)
            {
                foreach (var k in kids)
                {
                    var fill = SizingOf(k, axis) == FigmaLayoutItem.Sizing.Fill;
                    var s = fill ? Clamp(k, axis, inner) : Natural(k, axis);
                    SizeChild(k, axis, s);
                    Place(k, axis, PadStart(axis) + (fill ? 0 : (inner - s) * Factor(counterAlign)));
                }
                return;
            }
            var sizes = new float[kids.Count];
            var open = new List<int>();
            float used = 0;
            for (int i = 0; i < kids.Count; i++)
            {
                if (SizingOf(kids[i], axis) == FigmaLayoutItem.Sizing.Fill) { open.Add(i); continue; }
                sizes[i] = Natural(kids[i], axis);
                used += sizes[i];
            }
            var gaps = kids.Count > 1 ? kids.Count - 1 : 0;
            var free = inner - used - (spaceBetween ? 0 : itemSpacing * gaps);
            while (open.Count > 0)
            {
                var share = Mathf.Max(0, free) / open.Count;
                int hit = -1;
                foreach (var i in open) if (Mathf.Abs(Clamp(kids[i], axis, share) - share) > 1e-4f) { hit = i; break; }
                if (hit < 0) { foreach (var i in open) sizes[i] = share; break; }
                sizes[hit] = Clamp(kids[hit], axis, share);
                free -= sizes[hit];
                open.Remove(hit);
            }
            float total = 0;
            foreach (var s in sizes) total += s;
            var spacing = spaceBetween ? (gaps > 0 ? Mathf.Max(0, (inner - total) / gaps) : 0) : itemSpacing;
            var pos = PadStart(axis) + (spaceBetween ? 0 : (inner - total - spacing * gaps) * Factor(primaryAlign));
            for (int i = 0; i < kids.Count; i++)
            {
                SizeChild(kids[i], axis, sizes[i]);
                Place(kids[i], axis, pos);
                pos += sizes[i] + spacing;
            }
        }

        struct Line { public int from, to; public float main, cross; }

        List<Line> Lines()
        {
            var kids = rectChildren;
            var inner = rectTransform.rect.size[Main] - Pads(Main);
            var lines = new List<Line>();
            var cur = new Line();
            for (int i = 0; i < kids.Count; i++)
            {
                var m = Natural(kids[i], Main);
                var c = Natural(kids[i], 1 - Main);
                if (i > cur.from && cur.main + itemSpacing + m > inner + 1e-3f)
                {
                    cur.to = i;
                    lines.Add(cur);
                    cur = new Line { from = i };
                }
                cur.main += (i > cur.from ? itemSpacing : 0) + m;
                cur.cross = Mathf.Max(cur.cross, c);
            }
            if (kids.Count > 0) { cur.to = kids.Count; lines.Add(cur); }
            return lines;
        }

        void ArrangeWrap()
        {
            var kids = rectChildren;
            int main = Main, cross = 1 - main;
            var inner = rectTransform.rect.size[main] - Pads(main);
            var crossAt = PadStart(cross);
            foreach (var line in Lines())
            {
                var pos = PadStart(main) + (inner - line.main) * Factor(primaryAlign);
                for (int i = line.from; i < line.to; i++)
                {
                    var k = kids[i];
                    var m = Natural(k, main);
                    var c = Natural(k, cross);
                    SizeChild(k, cross, c);
                    Place(k, main, pos);
                    Place(k, cross, crossAt + (line.cross - c) * Factor(counterAlign));
                    pos += m + itemSpacing;
                }
                crossAt += line.cross + counterAxisSpacing;
            }
        }
    }
}

using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    internal enum EditorIconKind
    {
        Exclude,
        Include,
        PassThrough,
        Unpass,
        Generate,
        Unpair,
        Pair,
        Jump,
        Swap,
        Ping,
        Pick,
        Add,
        Remove,
        Copy,
        Discard,
        RightPane,
        Linked,
        Error,
        Lock,
        ChevronUp,
        ChevronDown,
        ChevronLeft,
        ChevronRight,
    }

    internal static class EditorIcons
    {
        const float K = 0.55228475f;

        sealed class IconState
        {
            public EditorIconKind Kind;
        }

        public static VisualElement Create(EditorIconKind kind, float size = 14f)
        {
            var el = new VisualElement { pickingMode = PickingMode.Ignore };
            el.AddToClassList("f2u-vec-icon");
            if (size > 0f)
            {
                el.style.width = size;
                el.style.height = size;
            }
            el.style.flexShrink = 0f;
            var state = new IconState { Kind = kind };
            el.userData = state;
            el.generateVisualContent += ctx =>
            {
                if (el.userData is not IconState s) return;
                var box = Mathf.Min(el.contentRect.width, el.contentRect.height);
                if (box <= 0f) return;
                Paint(ctx.painter2D, s.Kind, box, el.resolvedStyle.color);
            };
            return el;
        }

        public static void SetKind(VisualElement el, EditorIconKind kind)
        {
            if (el == null) return;
            if (el.userData is IconState s)
            {
                if (s.Kind == kind) return;
                s.Kind = kind;
            }
            else
            {
                el.userData = new IconState { Kind = kind };
            }
            el.MarkDirtyRepaint();
        }

        public static void Paint(Painter2D p, EditorIconKind kind, float boxSize, Color tint)
        {
            if (p == null || boxSize <= 0f) return;

            var s = boxSize;
            var lw = Mathf.Max(1.1f, s * 0.105f);
            p.strokeColor = tint;
            p.fillColor = tint;
            p.lineWidth = lw;
            p.lineCap = LineCap.Round;
            p.lineJoin = LineJoin.Round;

            switch (kind)
            {
                case EditorIconKind.Exclude:
                    StrokeCircle(p, s, 0.50f, 0.50f, 0.36f);
                    StrokeLine(p, s, 0.25f, 0.75f, 0.75f, 0.25f);
                    break;

                case EditorIconKind.Include:
                    StrokeCircle(p, s, 0.50f, 0.50f, 0.36f);
                    StrokePlus(p, s, 0.50f, 0.50f, 0.19f);
                    break;

                case EditorIconKind.PassThrough:
                    StrokeLine(p, s, 0.12f, 0.50f, 0.30f, 0.50f);
                    StrokeLine(p, s, 0.70f, 0.50f, 0.88f, 0.50f);
                    StrokeLine(p, s, 0.50f, 0.14f, 0.50f, 0.84f);
                    StrokeChevron(p, s, 0.30f, 0.65f, 0.50f, 0.85f, 0.70f, 0.65f);
                    break;

                case EditorIconKind.Unpass:
                    FillRect(p, s, 0.16f, 0.54f, 0.40f, 0.30f);
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.66f, 0.74f));
                    p.LineTo(Pt(s, 0.82f, 0.74f));
                    p.LineTo(Pt(s, 0.82f, 0.28f));
                    p.LineTo(Pt(s, 0.32f, 0.28f));
                    p.Stroke();
                    StrokeChevron(p, s, 0.45f, 0.16f, 0.31f, 0.28f, 0.45f, 0.40f);
                    break;

                case EditorIconKind.Generate:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.44f, 0.14f));
                    p.LineTo(Pt(s, 0.72f, 0.28f));
                    p.LineTo(Pt(s, 0.72f, 0.50f));
                    p.Stroke();
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.44f, 0.14f));
                    p.LineTo(Pt(s, 0.16f, 0.28f));
                    p.LineTo(Pt(s, 0.16f, 0.62f));
                    p.LineTo(Pt(s, 0.44f, 0.78f));
                    p.LineTo(Pt(s, 0.54f, 0.72f));
                    p.Stroke();
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.16f, 0.28f));
                    p.LineTo(Pt(s, 0.44f, 0.44f));
                    p.LineTo(Pt(s, 0.72f, 0.28f));
                    p.Stroke();
                    StrokeLine(p, s, 0.44f, 0.44f, 0.44f, 0.78f);
                    StrokePlus(p, s, 0.76f, 0.76f, 0.14f);
                    break;

                case EditorIconKind.Linked:
                    PaintChainLink(p, s, 0f, 0f, 1f, drawBridge: true);
                    break;

                case EditorIconKind.Unpair:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.50f, 0.31f));
                    p.LineTo(Pt(s, 0.61f, 0.20f));
                    p.BezierCurveTo(Pt(s, 0.71f, 0.10f), Pt(s, 0.90f, 0.29f), Pt(s, 0.80f, 0.39f));
                    p.LineTo(Pt(s, 0.69f, 0.50f));
                    p.Stroke();
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.50f, 0.69f));
                    p.LineTo(Pt(s, 0.39f, 0.80f));
                    p.BezierCurveTo(Pt(s, 0.29f, 0.90f), Pt(s, 0.10f, 0.71f), Pt(s, 0.20f, 0.61f));
                    p.LineTo(Pt(s, 0.31f, 0.50f));
                    p.Stroke();
                    StrokeLine(p, s, 0.22f, 0.22f, 0.34f, 0.34f);
                    StrokeLine(p, s, 0.66f, 0.66f, 0.78f, 0.78f);
                    break;

                case EditorIconKind.Pair:
                    PaintChainLink(p, s, 0.04f, 0.04f, 0.74f, drawBridge: true);
                    StrokePlus(p, s, 0.76f, 0.76f, 0.14f);
                    break;

                case EditorIconKind.Jump:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.52f, 0.22f));
                    p.LineTo(Pt(s, 0.20f, 0.22f));
                    p.LineTo(Pt(s, 0.20f, 0.80f));
                    p.LineTo(Pt(s, 0.78f, 0.80f));
                    p.LineTo(Pt(s, 0.78f, 0.48f));
                    p.Stroke();
                    StrokeLine(p, s, 0.44f, 0.56f, 0.82f, 0.18f);
                    StrokeChevron(p, s, 0.56f, 0.18f, 0.82f, 0.18f, 0.82f, 0.44f);
                    break;

                case EditorIconKind.Swap:
                    StrokeLine(p, s, 0.18f, 0.34f, 0.80f, 0.34f);
                    StrokeChevron(p, s, 0.64f, 0.20f, 0.82f, 0.34f, 0.64f, 0.48f);
                    StrokeLine(p, s, 0.82f, 0.66f, 0.20f, 0.66f);
                    StrokeChevron(p, s, 0.36f, 0.52f, 0.18f, 0.66f, 0.36f, 0.80f);
                    break;

                case EditorIconKind.Ping:
                    StrokeCircle(p, s, 0.50f, 0.50f, 0.27f);
                    StrokeLine(p, s, 0.50f, 0.10f, 0.50f, 0.30f);
                    StrokeLine(p, s, 0.50f, 0.70f, 0.50f, 0.90f);
                    StrokeLine(p, s, 0.10f, 0.50f, 0.30f, 0.50f);
                    StrokeLine(p, s, 0.70f, 0.50f, 0.90f, 0.50f);
                    FillCircle(p, s, 0.50f, 0.50f, 0.08f);
                    break;

                case EditorIconKind.Pick:
                    StrokeRect(p, s, 0.16f, 0.20f, 0.68f, 0.60f);
                    FillCircle(p, s, 0.34f, 0.38f, 0.07f);
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.20f, 0.74f));
                    p.LineTo(Pt(s, 0.42f, 0.52f));
                    p.LineTo(Pt(s, 0.55f, 0.65f));
                    p.LineTo(Pt(s, 0.68f, 0.50f));
                    p.LineTo(Pt(s, 0.80f, 0.74f));
                    p.Stroke();
                    break;

                case EditorIconKind.Add:
                    StrokePlus(p, s, 0.50f, 0.50f, 0.30f);
                    break;

                case EditorIconKind.Remove:
                    StrokeLine(p, s, 0.24f, 0.24f, 0.76f, 0.76f);
                    StrokeLine(p, s, 0.76f, 0.24f, 0.24f, 0.76f);
                    break;

                case EditorIconKind.Copy:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.22f, 0.62f));
                    p.LineTo(Pt(s, 0.22f, 0.18f));
                    p.LineTo(Pt(s, 0.66f, 0.18f));
                    p.Stroke();
                    StrokeRect(p, s, 0.36f, 0.34f, 0.44f, 0.48f);
                    break;

                case EditorIconKind.Discard:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.38f, 0.76f));
                    p.BezierCurveTo(Pt(s, 0.60f, 0.86f), Pt(s, 0.82f, 0.72f), Pt(s, 0.80f, 0.50f));
                    p.BezierCurveTo(Pt(s, 0.78f, 0.28f), Pt(s, 0.48f, 0.18f), Pt(s, 0.26f, 0.40f));
                    p.Stroke();
                    StrokeChevron(p, s, 0.22f, 0.21f, 0.26f, 0.40f, 0.45f, 0.36f);
                    break;

                case EditorIconKind.RightPane:
                    p.fillColor = new Color(tint.r, tint.g, tint.b, tint.a * 0.45f);
                    FillRect(p, s, 0.56f, 0.20f, 0.30f, 0.60f);
                    p.fillColor = tint;
                    StrokeRect(p, s, 0.14f, 0.20f, 0.72f, 0.60f);
                    StrokeLine(p, s, 0.56f, 0.20f, 0.56f, 0.80f);
                    break;

                case EditorIconKind.Error:
                    p.BeginPath();
                    AddCircleSubpath(p, s, 0.50f, 0.50f, 0.40f);
                    AddRectSubpath(p, s, 0.445f, 0.26f, 0.11f, 0.30f);
                    AddRectSubpath(p, s, 0.445f, 0.64f, 0.11f, 0.11f);
                    p.Fill(FillRule.OddEven);
                    break;

                case EditorIconKind.Lock:
                    p.BeginPath();
                    p.MoveTo(Pt(s, 0.34f, 0.44f));
                    p.LineTo(Pt(s, 0.34f, 0.32f));
                    p.BezierCurveTo(Pt(s, 0.34f, 0.15f), Pt(s, 0.66f, 0.15f), Pt(s, 0.66f, 0.32f));
                    p.LineTo(Pt(s, 0.66f, 0.44f));
                    p.Stroke();
                    p.BeginPath();
                    AddRectSubpath(p, s, 0.24f, 0.44f, 0.52f, 0.38f);
                    AddCircleSubpath(p, s, 0.50f, 0.61f, 0.06f);
                    p.Fill(FillRule.OddEven);
                    break;

                case EditorIconKind.ChevronUp:
                    StrokeChevron(p, s, 0.25f, 0.62f, 0.50f, 0.35f, 0.75f, 0.62f);
                    break;

                case EditorIconKind.ChevronDown:
                    StrokeChevron(p, s, 0.25f, 0.38f, 0.50f, 0.65f, 0.75f, 0.38f);
                    break;

                case EditorIconKind.ChevronLeft:
                    StrokeChevron(p, s, 0.62f, 0.25f, 0.35f, 0.50f, 0.62f, 0.75f);
                    break;

                case EditorIconKind.ChevronRight:
                    StrokeChevron(p, s, 0.38f, 0.25f, 0.65f, 0.50f, 0.38f, 0.75f);
                    break;
            }
        }

        static Vector2 Pt(float s, float x, float y) => new Vector2(x * s, y * s);

        static void StrokeLine(Painter2D p, float s, float x0, float y0, float x1, float y1)
        {
            p.BeginPath();
            p.MoveTo(Pt(s, x0, y0));
            p.LineTo(Pt(s, x1, y1));
            p.Stroke();
        }

        static void StrokeChevron(Painter2D p, float s, float x0, float y0, float x1, float y1, float x2, float y2)
        {
            p.BeginPath();
            p.MoveTo(Pt(s, x0, y0));
            p.LineTo(Pt(s, x1, y1));
            p.LineTo(Pt(s, x2, y2));
            p.Stroke();
        }

        static void StrokePlus(Painter2D p, float s, float cx, float cy, float halfArm)
        {
            StrokeLine(p, s, cx - halfArm, cy, cx + halfArm, cy);
            StrokeLine(p, s, cx, cy - halfArm, cx, cy + halfArm);
        }

        static void StrokeRect(Painter2D p, float s, float x, float y, float w, float h)
        {
            p.BeginPath();
            AddRectSubpath(p, s, x, y, w, h);
            p.Stroke();
        }

        static void FillRect(Painter2D p, float s, float x, float y, float w, float h)
        {
            p.BeginPath();
            AddRectSubpath(p, s, x, y, w, h);
            p.Fill(FillRule.NonZero);
        }

        static void StrokeCircle(Painter2D p, float s, float cx, float cy, float r)
        {
            p.BeginPath();
            AddCircleSubpath(p, s, cx, cy, r);
            p.Stroke();
        }

        static void FillCircle(Painter2D p, float s, float cx, float cy, float r)
        {
            p.BeginPath();
            AddCircleSubpath(p, s, cx, cy, r);
            p.Fill(FillRule.NonZero);
        }

        static void AddRectSubpath(Painter2D p, float s, float x, float y, float w, float h)
        {
            p.MoveTo(Pt(s, x, y));
            p.LineTo(Pt(s, x + w, y));
            p.LineTo(Pt(s, x + w, y + h));
            p.LineTo(Pt(s, x, y + h));
            p.ClosePath();
        }

        static void AddCircleSubpath(Painter2D p, float s, float cx, float cy, float r)
        {
            var kr = r * K;
            p.MoveTo(Pt(s, cx + r, cy));
            p.BezierCurveTo(Pt(s, cx + r, cy + kr), Pt(s, cx + kr, cy + r), Pt(s, cx, cy + r));
            p.BezierCurveTo(Pt(s, cx - kr, cy + r), Pt(s, cx - r, cy + kr), Pt(s, cx - r, cy));
            p.BezierCurveTo(Pt(s, cx - r, cy - kr), Pt(s, cx - kr, cy - r), Pt(s, cx, cy - r));
            p.BezierCurveTo(Pt(s, cx + kr, cy - r), Pt(s, cx + r, cy - kr), Pt(s, cx + r, cy));
            p.ClosePath();
        }

        static void PaintChainLink(Painter2D p, float s, float ox, float oy, float scale, bool drawBridge)
        {
            Vector2 T(float x, float y) => new Vector2((ox + x * scale) * s, (oy + y * scale) * s);
            p.BeginPath();
            p.MoveTo(T(0.46f, 0.33f));
            p.LineTo(T(0.58f, 0.21f));
            p.BezierCurveTo(T(0.68f, 0.11f), T(0.89f, 0.32f), T(0.79f, 0.42f));
            p.LineTo(T(0.67f, 0.54f));
            p.Stroke();

            p.BeginPath();
            p.MoveTo(T(0.54f, 0.67f));
            p.LineTo(T(0.42f, 0.79f));
            p.BezierCurveTo(T(0.32f, 0.89f), T(0.11f, 0.68f), T(0.21f, 0.58f));
            p.LineTo(T(0.33f, 0.46f));
            p.Stroke();

            if (drawBridge)
            {
                p.BeginPath();
                p.MoveTo(T(0.39f, 0.61f));
                p.LineTo(T(0.61f, 0.39f));
                p.Stroke();
            }
        }
    }
}

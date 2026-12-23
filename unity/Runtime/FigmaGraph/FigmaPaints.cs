using System;
using System.Collections.Generic;
using UnityEngine;

namespace F2U
{
    public enum FigmaPaintType { SOLID, GRADIENT_LINEAR, GRADIENT_RADIAL, GRADIENT_ANGULAR, GRADIENT_DIAMOND, IMAGE, EMOJI, VIDEO, PATTERN, NOISE, CUSTOM }
    public enum FigmaBlendMode { PASS_THROUGH, NORMAL, DARKEN, MULTIPLY, LINEAR_BURN, COLOR_BURN, LIGHTEN, SCREEN, LINEAR_DODGE, COLOR_DODGE, OVERLAY, SOFT_LIGHT, HARD_LIGHT, DIFFERENCE, EXCLUSION, HUE, SATURATION, COLOR, LUMINOSITY, UNSET }

    [Serializable]
    public struct FigmaGradientStop
    {
        public float position;
        public Color color;
    }

    [Serializable]
    public struct FigmaAffine
    {
        public float m00, m01, m02, m10, m11, m12;

        public Vector2 Apply(Vector2 p) => new Vector2(
            m00 * p.x + m01 * p.y + m02,
            m10 * p.x + m11 * p.y + m12);
    }

    [Serializable]
    public struct FigmaPaintList
    {
        public List<FigmaPaint> layers;
    }

    [Serializable]
    public struct FigmaPaint
    {
        public FigmaPaintType type;
        public Color color;
        public float opacity;
        public bool visible;
        public FigmaBlendMode blendMode;
        public List<FigmaGradientStop> gradientStops;
        public FigmaAffine gradientTransform;
        public string imageScaleMode;
        public Sprite sprite;
    }

    public static class FigmaPaints
    {
        public static List<FigmaPaint> Kept(List<FigmaPaint> paints)
        {
            var kept = new List<FigmaPaint>();
            if (paints == null) return kept;
            foreach (var p in paints) if (p.visible) kept.Add(p);
            return kept;
        }

        public static int PaintHash(FigmaPaint p)
        {
            unchecked
            {
                var h = (int)p.type * 31 + p.color.GetHashCode();
                h = h * 31 + p.opacity.GetHashCode();
                h = h * 31 + p.visible.GetHashCode();
                h = h * 31 + (int)p.blendMode;
                h = h * 31 + (p.imageScaleMode?.GetHashCode() ?? 0);
                h = h * 31 + (p.sprite != null ? p.sprite.GetInstanceID() : 0);
                if (p.gradientStops != null)
                    foreach (var s in p.gradientStops)
                        h = h * 31 + s.position.GetHashCode() * 31 + s.color.GetHashCode();
                h = h * 31 + p.gradientTransform.m00.GetHashCode();
                h = h * 31 + p.gradientTransform.m01.GetHashCode();
                h = h * 31 + p.gradientTransform.m02.GetHashCode();
                h = h * 31 + p.gradientTransform.m10.GetHashCode();
                h = h * 31 + p.gradientTransform.m11.GetHashCode();
                h = h * 31 + p.gradientTransform.m12.GetHashCode();
                return h;
            }
        }

        public static Color Sample(FigmaPaint p, Vector2 uv)
        {
            Color c;
            if (p.type == FigmaPaintType.IMAGE)
            {
                c = Color.white;
            }
            else if (p.type == FigmaPaintType.SOLID || p.gradientStops == null || p.gradientStops.Count == 0)
            {
                c = p.color;
            }
            else
            {
                var g = p.gradientTransform.Apply(uv);
                var t = FigmaGraph.Paint.GradientParameter(
                    p.type == FigmaPaintType.GRADIENT_LINEAR ? FigmaGraph.Paint.GradientLinear
                    : p.type == FigmaPaintType.GRADIENT_RADIAL ? FigmaGraph.Paint.GradientRadial
                    : p.type == FigmaPaintType.GRADIENT_ANGULAR ? FigmaGraph.Paint.GradientAngular
                    : FigmaGraph.Paint.GradientDiamond,
                    new FigmaGraph.Paint.Vec2(g.x, g.y));
                c = Ramp(p.gradientStops, (float)t);
            }
            c.a *= p.opacity;
            return c;
        }

        static Color Ramp(List<FigmaGradientStop> stops, float t)
        {
            var n = stops.Count;
            if (n == 1) return stops[0].color;
            var sorted = new List<FigmaGradientStop>(stops);
            sorted.Sort((a, b) => a.position.CompareTo(b.position));
            if (t <= sorted[0].position) return sorted[0].color;
            if (t >= sorted[n - 1].position) return sorted[n - 1].color;
            for (var i = 1; i < n; i++)
            {
                if (t > sorted[i].position) continue;
                var a = sorted[i - 1];
                var b = sorted[i];
                var span = b.position - a.position;
                var f = span > 0 ? (t - a.position) / span : 0f;
                return Color.Lerp(a.color, b.color, f);
            }
            return sorted[n - 1].color;
        }

        public static Color Composite(List<FigmaPaint> kept, Vector2 uv)
        {
            var r = 0.0;
            var g = 0.0;
            var b = 0.0;
            var ca = 0.0;
            foreach (var p in kept)
            {
                var c = Sample(p, uv);
                var a = (double)c.a;
                var o = a + ca * (1.0 - a);
                if (o > 0.0)
                {
                    r = (c.r * a + r * ca * (1.0 - a)) / o;
                    g = (c.g * a + g * ca * (1.0 - a)) / o;
                    b = (c.b * a + b * ca * (1.0 - a)) / o;
                }
                ca = o;
            }
            return new Color((float)r, (float)g, (float)b, (float)ca);
        }
    }
}

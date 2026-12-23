using System;
using System.Collections.Generic;

namespace F2U
{
    public static class FigmaVectorMath
    {
        readonly struct Edge
        {
            public readonly double x, y, min, max, slope;
            public readonly int direction;
            public Edge(double x, double y, double u, double v)
            {
                this.x = x;
                this.y = y;
                min = Math.Min(y, v);
                max = Math.Max(y, v);
                slope = (u - x) / (v - y);
                direction = v > y ? 1 : -1;
            }
            public double At(double level) => x + (level - y) * slope;
        }

        // The fast polygon triangulator requires disjoint rings. For a compound
        // path that violates that assumption, sweep bands whose edges cannot
        // cross inside the band. Winding is evaluated once for each span.
        public static bool TryOverlappingFill(List<double[]> rings, bool evenOdd, out double[] vertices, out int[] indices)
        {
            const double eps = 1e-9;
            vertices = null;
            indices = null;
            var edges = new List<Edge>();
            var levels = new SortedSet<double>();
            foreach (var points in rings)
            {
                if (points == null || points.Length < 6 || points.Length % 2 != 0) return false;
                for (int i = 0, j = points.Length - 2; i < points.Length; j = i, i += 2)
                {
                    double x = points[i], y = points[i + 1];
                    if (double.IsNaN(x) || double.IsNaN(y) || double.IsInfinity(x) || double.IsInfinity(y)) return false;
                    if (Math.Abs(y - points[j + 1]) <= eps) continue;
                    edges.Add(new Edge(points[j], points[j + 1], x, y));
                    if (edges.Count > 1024) return false;
                    levels.Add(y);
                    levels.Add(points[j + 1]);
                }
            }
            for (int i = 0; i < edges.Count; i++)
            for (int j = i + 1; j < edges.Count; j++)
            {
                var a = edges[i];
                var b = edges[j];
                var start = Math.Max(a.min, b.min);
                var end = Math.Min(a.max, b.max);
                if (start >= end || a.slope == b.slope) continue;
                var cross = start + (b.At(start) - a.At(start)) / (a.slope - b.slope);
                if (cross > start + eps && cross < end - eps) levels.Add(cross);
                if (levels.Count > 4096) return false;
            }
            var active = new List<Edge>();
            var v = new List<double>();
            var t = new List<int>();
            var top = levels.Min;
            foreach (var bottom in levels)
            {
                if (bottom - top <= eps) continue;
                var mid = (top + bottom) / 2;
                active.Clear();
                foreach (var e in edges) if (e.min <= mid && e.max > mid) active.Add(e);
                active.Sort((a, b) => a.At(mid).CompareTo(b.At(mid)));
                int winding = 0;
                Edge left = default;
                foreach (var right in active)
                {
                    bool inside = evenOdd ? (winding & 1) != 0 : winding != 0;
                    winding += right.direction;
                    if (!inside) { left = right; continue; }
                    if (evenOdd ? (winding & 1) != 0 : winding != 0) continue;
                    double l0 = left.At(top), r0 = right.At(top), l1 = left.At(bottom), r1 = right.At(bottom);
                    if (r0 - l0 <= eps && r1 - l1 <= eps) continue;
                    int p = v.Count / 2;
                    if (p + 4 >= 65000) return false;
                    v.Add(l0); v.Add(top); v.Add(r0); v.Add(top);
                    v.Add(r1); v.Add(bottom); v.Add(l1); v.Add(bottom);
                    if (r0 - l0 > eps) { t.Add(p); t.Add(p + 1); t.Add(p + 2); }
                    if (r1 - l1 > eps) { t.Add(p); t.Add(p + 2); t.Add(p + 3); }
                }
                if (winding != 0) return false;
                top = bottom;
            }
            vertices = v.ToArray();
            indices = t.ToArray();
            return true;
        }

        public static double MiterLimitFromAngle(double strokeMiterAngleDegrees)
        {
            if (double.IsNaN(strokeMiterAngleDegrees) || double.IsInfinity(strokeMiterAngleDegrees)
                || strokeMiterAngleDegrees <= 0.0 || strokeMiterAngleDegrees >= 180.0)
                return 1.0;
            var halfRad = strokeMiterAngleDegrees * (Math.PI / 180.0) * 0.5;
            var s = Math.Sin(halfRad);
            return s > 1e-9 ? 1.0 / s : 1.0;
        }
    }

    public static class FigmaEffectMath
    {
        public static bool TrySpreadRect(float xMin, float yMin, float xMax, float yMax, float spread,
            out float outXMin, out float outYMin, out float outXMax, out float outYMax)
        {
            outXMin = xMin - spread;
            outYMin = yMin - spread;
            outXMax = xMax + spread;
            outYMax = yMax + spread;
            return outXMax > outXMin && outYMax > outYMin;
        }

        public static void ComputeInnerShadowBands(float xMin, float yMin, float xMax, float yMax,
            float offsetX, float offsetY,
            out float xBandL, out float xBandR, out float yBandB, out float yBandT)
        {
            xBandL = Clamp(xMin + Math.Max(0f, offsetX), xMin, xMax);
            xBandR = Clamp(xMax + Math.Min(0f, offsetX), xMin, xMax);
            yBandT = Clamp(yMax - Math.Max(0f, offsetY), yMin, yMax);
            yBandB = Clamp(yMin - Math.Min(0f, offsetY), yMin, yMax);
        }

        static float Clamp(float v, float min, float max) => v < min ? min : (v > max ? max : v);
    }

    public struct GradientVertex
    {
        public float X, Y, Z;
        public float Nx, Ny, Nz;
        public float Tx, Ty, Tz, Tw;
        public float U0x, U0y, U1x, U1y, U2x, U2y, U3x, U3y;
        public float R, G, B, A;

        public static GradientVertex Lerp(GradientVertex a, GradientVertex b, float f) => new GradientVertex
        {
            X = a.X + (b.X - a.X) * f,
            Y = a.Y + (b.Y - a.Y) * f,
            Z = a.Z + (b.Z - a.Z) * f,
            Nx = a.Nx + (b.Nx - a.Nx) * f,
            Ny = a.Ny + (b.Ny - a.Ny) * f,
            Nz = a.Nz + (b.Nz - a.Nz) * f,
            Tx = a.Tx + (b.Tx - a.Tx) * f,
            Ty = a.Ty + (b.Ty - a.Ty) * f,
            Tz = a.Tz + (b.Tz - a.Tz) * f,
            Tw = a.Tw + (b.Tw - a.Tw) * f,
            U0x = a.U0x + (b.U0x - a.U0x) * f,
            U0y = a.U0y + (b.U0y - a.U0y) * f,
            U1x = a.U1x + (b.U1x - a.U1x) * f,
            U1y = a.U1y + (b.U1y - a.U1y) * f,
            U2x = a.U2x + (b.U2x - a.U2x) * f,
            U2y = a.U2y + (b.U2y - a.U2y) * f,
            U3x = a.U3x + (b.U3x - a.U3x) * f,
            U3y = a.U3y + (b.U3y - a.U3y) * f,
            R = a.R + (b.R - a.R) * f,
            G = a.G + (b.G - a.G) * f,
            B = a.B + (b.B - a.B) * f,
            A = a.A + (b.A - a.A) * f,
        };
    }

    public static class FigmaGradientMesh
    {
        const int MaxTriangles = 4096;

        public static void SplitTriangles(List<GradientVertex> verts, List<int> tris, IList<float> stopPositions, Func<GradientVertex, float> paramOf)
        {
            if (verts == null || tris == null || stopPositions == null || stopPositions.Count == 0 || paramOf == null) return;
            var cuts = new List<float>();
            for (var i = 0; i < stopPositions.Count; i++)
            {
                var p = stopPositions[i];
                if (float.IsNaN(p) || float.IsInfinity(p)) continue;
                var dup = false;
                for (var j = 0; j < cuts.Count; j++)
                    if (Math.Abs(cuts[j] - p) < 1e-5f) { dup = true; break; }
                if (!dup) cuts.Add(p);
            }
            cuts.Sort();

            for (var c = 0; c < cuts.Count; c++)
            {
                if (tris.Count / 3 >= MaxTriangles) break;
                var cut = cuts[c];
                var nextTris = new List<int>(tris.Count);
                for (var i = 0; i + 2 < tris.Count; i += 3)
                {
                    if (nextTris.Count / 3 >= MaxTriangles)
                    {
                        nextTris.Add(tris[i]);
                        nextTris.Add(tris[i + 1]);
                        nextTris.Add(tris[i + 2]);
                        continue;
                    }
                    SplitOne(verts, tris[i], tris[i + 1], tris[i + 2], cut, paramOf, nextTris);
                }
                tris.Clear();
                tris.AddRange(nextTris);
            }
        }

        static void SplitOne(List<GradientVertex> verts, int i0, int i1, int i2, float cut,
            Func<GradientVertex, float> paramOf, List<int> outTris)
        {
            var t0 = paramOf(verts[i0]) - cut;
            var t1 = paramOf(verts[i1]) - cut;
            var t2 = paramOf(verts[i2]) - cut;
            const float eps = 1e-6f;
            var s0 = t0 >= -eps;
            var s1 = t1 >= -eps;
            var s2 = t2 >= -eps;
            if ((s0 && s1 && s2) || (!s0 && !s1 && !s2))
            {
                outTris.Add(i0); outTris.Add(i1); outTris.Add(i2);
                return;
            }
            if (s0 != s1 && s0 != s2) EmitSplit(verts, i0, i1, i2, t0, t1, t2, outTris);
            else if (s1 != s0 && s1 != s2) EmitSplit(verts, i1, i2, i0, t1, t2, t0, outTris);
            else EmitSplit(verts, i2, i0, i1, t2, t0, t1, outTris);
        }

        static void EmitSplit(List<GradientVertex> verts, int ia, int ib, int ic, float ta, float tb, float tc, List<int> outTris)
        {
            var va = verts[ia];
            var vb = verts[ib];
            var vc = verts[ic];
            var dab = ta - tb;
            var dac = ta - tc;
            if (Math.Abs(dab) < 1e-7f || Math.Abs(dac) < 1e-7f)
            {
                outTris.Add(ia); outTris.Add(ib); outTris.Add(ic);
                return;
            }
            var fab = Clamp01(ta / dab);
            var fac = Clamp01(ta / dac);
            var iab = verts.Count;
            verts.Add(GradientVertex.Lerp(va, vb, fab));
            var iac = verts.Count;
            verts.Add(GradientVertex.Lerp(va, vc, fac));
            outTris.Add(ia); outTris.Add(iab); outTris.Add(iac);
            outTris.Add(iab); outTris.Add(ib); outTris.Add(ic);
            outTris.Add(iab); outTris.Add(ic); outTris.Add(iac);
        }

        static float Clamp01(float f) => f < 0f ? 0f : (f > 1f ? 1f : f);
    }
}

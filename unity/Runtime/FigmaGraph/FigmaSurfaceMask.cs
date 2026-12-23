using System.Collections.Generic;
using FigmaGraph;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    public partial class FigmaSurface
    {
        // A Figma mask applies to following siblings, not to its own children.
        // Intersect the generated triangles without reparenting authored layers
        // or consuming a stencil bit. Coordinates here are local to the mask.
        static float Side(Vector2 a, Vector2 b, Vector2 p) =>
            (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

        bool TryMaskOutline(out List<Vector2> outline)
        {
            outline = new List<Vector2>();
            if (EffectiveSprite != null || booleanOperation != BooleanOperation.NONE || transform.childCount != 0)
                return false;
            var rect = rectTransform.rect;
            if (rect.width <= 0 || rect.height <= 0) return false;
            List<VectorMesh.Subpath> paths;
            if (IsVector)
            {
                try { paths = FlattenGeometry(); }
                catch (Path.PathError) { return false; }
            }
            else
            {
                CornerRadii(rect.width, rect.height, out var radii, out _);
                paths = RoundedRectSubpaths(rect.width, rect.height, radii);
            }
            if (paths.Count != 1 || !paths[0].Closed) return false;
            var pts = paths[0].Points;
            for (int i = 0; i + 1 < pts.Length; i += 2)
            {
                var p = new Vector2(rect.xMin + (float)pts[i], rect.yMax - (float)pts[i + 1]);
                if (outline.Count == 0 || p != outline[outline.Count - 1]) outline.Add(p);
            }
            int count = outline.Count;
            if (count > 1 && outline[0] == outline[count - 1]) outline.RemoveAt(--count);
            if (count < 3 || count > 256) return false;
            float sign = 0;
            for (int i = 0; i < count; i++)
            {
                float turn = Side(outline[i], outline[(i + 1) % count], outline[(i + 2) % count]);
                if (Mathf.Abs(turn) < 0.0001f) continue;
                if (sign * turn < 0) return false;  // concave or self-intersecting
                sign = Mathf.Sign(turn);
            }
            if (sign < 0) outline.Reverse();
            return sign != 0;
        }

        static UIVertex Cut(UIVertex a, UIVertex b, float t)
        {
            a.position = Vector3.Lerp(a.position, b.position, t);
            a.uv0 = Vector4.Lerp(a.uv0, b.uv0, t);
            a.color = Color32.Lerp(a.color, b.color, t);
            return a;
        }

        void SubmitClipped(VertexHelper dst)
        {
            var vertices = _stream;
            var triangles = _indices;
            for (var layer = transform; layer.parent != null; layer = layer.parent)
            {
                for (int i = layer.GetSiblingIndex() - 1; i >= 0; --i)
                {
                    var sibling = layer.parent.GetChild(i);
                    if (!sibling.TryGetComponent<FigmaSurface>(out var m) || !m.mask || !m.isActiveAndEnabled)
                        continue;
                    if (m.TryMaskOutline(out var path))
                    {
                        var toMask = m.transform.worldToLocalMatrix * transform.localToWorldMatrix;
                        m.ClipTriangles(path, toMask, ref vertices, ref triangles);
                        if (triangles.Count == 0) return;
                    }
                    break;
                }
                if (layer.TryGetComponent<Canvas>(out _)) break;
            }
            dst.AddUIVertexStream(vertices, triangles);
        }

        void ClipTriangles(List<Vector2> path, Matrix4x4 toMask,
            ref List<UIVertex> vertices, ref List<int> triangles)
        {
            var result = new List<UIVertex>();
            var indices = new List<int>();
            var polygon = new List<UIVertex>();
            var clipped = new List<UIVertex>();
            var fills = FigmaPaints.Kept(fillPaints.layers);
            var bounds = rectTransform.rect;
            for (int i = 0; i < triangles.Count; i += 3)
            {
                polygon.Clear();
                for (int j = 0; j < 3; ++j) polygon.Add(vertices[triangles[i + j]]);
                for (int e = 0; e < path.Count && polygon.Count > 0; ++e)
                {
                    var a = path[e];
                    var b = path[(e + 1) % path.Count];
                    clipped.Clear();
                    var last = polygon[polygon.Count - 1];
                    float old = Side(a, b, toMask.MultiplyPoint3x4(last.position));
                    foreach (var v in polygon)
                    {
                        float d = Side(a, b, toMask.MultiplyPoint3x4(v.position));
                        if ((old >= 0) != (d >= 0)) clipped.Add(Cut(last, v, old / (old - d)));
                        if (d >= 0) clipped.Add(v);
                        last = v;
                        old = d;
                    }
                    (polygon, clipped) = (clipped, polygon);
                }
                if (polygon.Count < 3) continue;
                int first = result.Count;
                if (first + polygon.Count >= 65000) return;
                foreach (var v in polygon)
                {
                    var next = v;
                    if (maskType != MaskType.OUTLINE && fills.Count != 0)
                    {
                        var loc = toMask.MultiplyPoint3x4(v.position);
                        var uv = new Vector2((loc.x - bounds.xMin) / bounds.width, (bounds.yMax - loc.y) / bounds.height);
                        var sample = FigmaPaints.Composite(fills, uv);
                        float alpha = sample.a * opacity * color.a;
                        if (maskType == MaskType.LUMINANCE) alpha *= sample.grayscale;
                        var tint = v.color;
                        tint.a = (byte)Mathf.RoundToInt(tint.a * Mathf.Clamp01(alpha));
                        next.color = tint;
                    }
                    result.Add(next);
                }
                for (int j = first + 2; j < result.Count; j++)
                {
                    indices.Add(first);
                    indices.Add(j - 1);
                    indices.Add(j);
                }
            }
            vertices = result;
            triangles = indices;
        }
    }
}

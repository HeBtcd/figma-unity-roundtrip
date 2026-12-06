using System;
using System.Collections.Generic;
using FigmaGraph;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("UI/Effects/Figma Vector")]
    [DisallowMultipleComponent]
    public class FigmaVector : BaseMeshEffect, IFigmaMirror
    {
        public enum StrokeAlign { CENTER, INSIDE, OUTSIDE, OFFSET }
        public enum StrokeCap { NONE, ROUND, SQUARE, ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_ARROW_LINES, TRIANGLE_ARROW_FILLED }
        public enum StrokeJoin { MITER, BEVEL, ROUND }
        public enum WindingRule { NONZERO, EVENODD }
        public enum BooleanOperation { UNION, INTERSECT, SUBTRACT, EXCLUDE }

        [Serializable]
        public struct Geometry
        {
            public string path;
            public WindingRule windingRule;
            public int overrideID;
        }

        public FigmaPaintList fillPaints;
        public List<FigmaPaint> strokePaints = new List<FigmaPaint>();
        public float strokeWeight;
        public StrokeAlign strokeAlign;
        public StrokeCap strokeCap;
        public StrokeJoin strokeJoin;
        public float strokeMiterAngle;
        public List<float> dashPattern = new List<float>();
        public List<Geometry> fillGeometry = new List<Geometry>();
        public BooleanOperation booleanOperation;

        int _key;
        readonly List<UIVertex> _stream = new List<UIVertex>();
        readonly List<int> _indices = new List<int>();

        List<VectorMesh.Subpath> Flattened()
        {
            var all = new List<VectorMesh.Subpath>();
            foreach (var g in fillGeometry)
                foreach (var s in Path.Flatten(g.path, 0.1, out _))
                    all.Add(new VectorMesh.Subpath { Points = s.Points, Closed = s.Closed });
            return all;
        }

        public IEnumerable<string> Unsupported()
        {
            var keptFills = FigmaPaints.Kept(fillPaints.layers);
            for (var i = 0; i < keptFills.Count; i++)
            {
                var p = keptFills[i];
                if (p.type != FigmaPaintType.SOLID && p.type != FigmaPaintType.GRADIENT_LINEAR)
                    yield return $"fillPaints[{i}].type {p.type}";
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH)
                    yield return $"fillPaints[{i}].blendMode {p.blendMode}";
                if (p.type != FigmaPaintType.SOLID && (p.gradientStops == null || p.gradientStops.Count == 0))
                    yield return $"fillPaints[{i}].gradientStops empty";
            }
            var keptStrokes = FigmaPaints.Kept(strokePaints);
            for (var i = 0; i < keptStrokes.Count; i++)
            {
                var p = keptStrokes[i];
                if (p.type != FigmaPaintType.SOLID && p.type != FigmaPaintType.GRADIENT_LINEAR)
                    yield return $"strokePaints[{i}].type {p.type}";
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH)
                    yield return $"strokePaints[{i}].blendMode {p.blendMode}";
                if (p.type != FigmaPaintType.SOLID && (p.gradientStops == null || p.gradientStops.Count == 0))
                    yield return $"strokePaints[{i}].gradientStops empty";
            }
            if (keptStrokes.Count > 0 && strokeWeight > 0)
            {
                if (strokeAlign != StrokeAlign.CENTER) yield return $"strokeAlign {strokeAlign}";
                if (strokeCap != StrokeCap.NONE && strokeCap != StrokeCap.ROUND && strokeCap != StrokeCap.SQUARE)
                    yield return $"strokeCap {strokeCap}";
            }
            if (dashPattern != null && dashPattern.Count > 0) yield return "dashPattern";
            for (var i = 0; i < fillGeometry.Count; i++)
                if (fillGeometry[i].windingRule != fillGeometry[0].windingRule)
                    yield return "mixed windingRule";
            if (fillGeometry != null && fillGeometry.Count > 0)
            {
                Path.PathError err = null;
                try { Flattened(); }
                catch (Path.PathError e) { err = e; }
                if (err != null) yield return $"fillGeometry {err.Reason}";
            }
        }

        public override void ModifyMesh(VertexHelper vh)
        {
            if (!IsActive()) return;
            var key = Fingerprint();
            if (key != _key) Rebuild(key);
            vh.Clear();
            if (_indices.Count > 0) vh.AddUIVertexStream(_stream, _indices);
        }

        int Fingerprint()
        {
            unchecked
            {
                var rect = graphic.rectTransform.rect;
                var h = rect.xMin.GetHashCode() * 31 + rect.yMin.GetHashCode();
                h = h * 31 + rect.width.GetHashCode();
                h = h * 31 + rect.height.GetHashCode();
                h = h * 31 + strokeWeight.GetHashCode();
                h = h * 31 + (int)strokeAlign;
                h = h * 31 + (int)strokeCap;
                h = h * 31 + (int)strokeJoin;
                h = h * 31 + strokeMiterAngle.GetHashCode();
                h = h * 31 + (dashPattern == null ? 0 : dashPattern.Count);
                if (fillPaints.layers != null)
                    foreach (var p in fillPaints.layers) h = h * 31 + PaintHash(p);
                foreach (var p in strokePaints) h = h * 31 + PaintHash(p);
                foreach (var g in fillGeometry)
                {
                    h = h * 31 + (g.path == null ? 0 : g.path.GetHashCode());
                    h = h * 31 + (int)g.windingRule;
                }
                return h;
            }
        }

        static int PaintHash(FigmaPaint p)
        {
            unchecked
            {
                var h = (int)p.type * 31 + p.color.GetHashCode();
                h = h * 31 + p.opacity.GetHashCode();
                h = h * 31 + p.visible.GetHashCode();
                h = h * 31 + (int)p.blendMode;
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

        void Rebuild(int key)
        {
            _key = key;
            _stream.Clear();
            _indices.Clear();
            if (fillGeometry == null || fillGeometry.Count == 0) return;
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            List<VectorMesh.Subpath> subpaths;
            try { subpaths = Flattened(); }
            catch (Path.PathError ex)
            {
                Debug.LogError($"Figma Vector on '{name}': {ex.Message}", this);
                return;
            }
            var fillRule = fillGeometry[0].windingRule == WindingRule.EVENODD ? "evenodd" : "nonzero";
            var rect = graphic.rectTransform.rect;
            var w = rect.width;
            var h = rect.height;

            VectorMesh.Mesh fill;
            try { fill = VectorMesh.FillMesh(subpaths, fillRule); }
            catch (VectorMesh.MeshError ex)
            {
                Debug.LogError($"Figma Vector on '{name}': {ex.Message}", this);
                return;
            }
            Emit(fill, FigmaPaints.Kept(fillPaints.layers), rect, w, h);

            if (strokeWeight > 0 && FigmaPaints.Kept(strokePaints).Count > 0)
            {
                var cap = strokeCap == StrokeCap.ROUND ? "round" : strokeCap == StrokeCap.SQUARE ? "square" : "none";
                var join = strokeJoin == StrokeJoin.ROUND ? "round" : strokeJoin == StrokeJoin.MITER ? "miter" : "bevel";
                var miterLimit = strokeMiterAngle > 0 ? 1.0 / Math.Sin(strokeMiterAngle * (Math.PI / 180.0) / 2.0) : 1.0;
                foreach (var s in subpaths)
                {
                    VectorMesh.Mesh stroke;
                    try { stroke = VectorMesh.StrokeMesh(s.Points, strokeWeight, cap, join, miterLimit, s.Closed); }
                    catch (VectorMesh.MeshError ex)
                    {
                        Debug.LogError($"Figma Vector on '{name}': {ex.Message}", this);
                        continue;
                    }
                    Emit(stroke, FigmaPaints.Kept(strokePaints), rect, w, h);
                }
            }
        }

        void Emit(VectorMesh.Mesh mesh, List<FigmaPaint> paints, Rect rect, float w, float h)
        {
            var b = _stream.Count;
            for (var i = 0; i < mesh.Vertices.Length / 2; i++)
            {
                var fx = (float)mesh.Vertices[i * 2];
                var fy = (float)mesh.Vertices[i * 2 + 1];
                var uv = new Vector2(w != 0 ? fx / w : 0f, h != 0 ? fy / h : 0f);
                var vert = UIVertex.simpleVert;
                vert.position = new Vector3(rect.xMin + fx, rect.yMax - fy);
                vert.color = FigmaPaints.Composite(paints, uv);
                _stream.Add(vert);
            }
            for (var i = 0; i < mesh.Indices.Length; i++)
                _indices.Add(b + mesh.Indices[i]);
        }
    }
}

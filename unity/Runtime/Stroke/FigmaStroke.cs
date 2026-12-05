using System;
using System.Collections.Generic;
using FigmaGraph;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("UI/Effects/Figma Stroke")]
    [DisallowMultipleComponent]
    public class FigmaStroke : BaseMeshEffect, IFigmaMirror
    {
        public enum PaintType { SOLID, GRADIENT_LINEAR, GRADIENT_RADIAL, GRADIENT_ANGULAR, GRADIENT_DIAMOND, IMAGE, EMOJI, VIDEO, PATTERN, NOISE, CUSTOM }
        public enum BlendMode { PASS_THROUGH, NORMAL, DARKEN, MULTIPLY, LINEAR_BURN, COLOR_BURN, LIGHTEN, SCREEN, LINEAR_DODGE, COLOR_DODGE, OVERLAY, SOFT_LIGHT, HARD_LIGHT, DIFFERENCE, EXCLUSION, HUE, SATURATION, COLOR, LUMINOSITY, UNSET }
        public enum StrokeAlign { CENTER, INSIDE, OUTSIDE, OFFSET }
        public enum StrokeJoin { MITER, BEVEL, ROUND }

        [Serializable]
        public struct Paint
        {
            public PaintType type;
            public Color color;
            public float opacity;
            public bool visible;
            public BlendMode blendMode;
        }

        public List<Paint> strokePaints = new List<Paint>();
        public float strokeWeight;
        public StrokeAlign strokeAlign;
        public StrokeJoin strokeJoin;
        public List<float> dashPattern = new List<float>();
        public bool borderStrokeWeightsIndependent;
        public float borderTopWeight, borderRightWeight, borderBottomWeight, borderLeftWeight;
        public float cornerRadius;
        public bool rectangleCornerRadiiIndependent;
        public float rectangleTopLeftCornerRadius, rectangleTopRightCornerRadius, rectangleBottomRightCornerRadius, rectangleBottomLeftCornerRadius;

        int _key;
        readonly List<UIVertex> _stream = new List<UIVertex>();
        readonly List<int> _indices = new List<int>();

        public IEnumerable<string> Unsupported()
        {
            for (var i = 0; i < strokePaints.Count; i++)
            {
                var p = strokePaints[i];
                if (!p.visible) continue;
                if (p.type != PaintType.SOLID) yield return $"strokePaints[{i}].type {p.type}";
                if (p.blendMode != BlendMode.NORMAL && p.blendMode != BlendMode.PASS_THROUGH) yield return $"strokePaints[{i}].blendMode {p.blendMode}";
            }
            if (dashPattern.Count > 0) yield return "dashPattern";
            if (strokeAlign == StrokeAlign.OFFSET) yield return "strokeAlign OFFSET";
            if (borderStrokeWeightsIndependent && !(borderTopWeight == borderRightWeight && borderTopWeight == borderBottomWeight && borderTopWeight == borderLeftWeight))
                yield return "border weights differ";
            if (graphic != null && graphic.mainTexture != Texture2D.whiteTexture) yield return $"{graphic.GetType().Name} is textured";
        }

        public override void ModifyMesh(VertexHelper vh)
        {
            if (!IsActive() || strokePaints.Count == 0) return;
            var key = Fingerprint();
            if (key != _key) Rebuild(key);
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
                h = h * 31 + (int)strokeJoin;
                h = h * 31 + (dashPattern == null ? 0 : dashPattern.Count);
                h = h * 31 + borderStrokeWeightsIndependent.GetHashCode();
                h = h * 31 + borderTopWeight.GetHashCode();
                h = h * 31 + borderRightWeight.GetHashCode();
                h = h * 31 + borderBottomWeight.GetHashCode();
                h = h * 31 + borderLeftWeight.GetHashCode();
                h = h * 31 + cornerRadius.GetHashCode();
                h = h * 31 + rectangleCornerRadiiIndependent.GetHashCode();
                h = h * 31 + rectangleTopLeftCornerRadius.GetHashCode();
                h = h * 31 + rectangleTopRightCornerRadius.GetHashCode();
                h = h * 31 + rectangleBottomRightCornerRadius.GetHashCode();
                h = h * 31 + rectangleBottomLeftCornerRadius.GetHashCode();
                foreach (var p in strokePaints)
                {
                    h = h * 31 + (int)p.type;
                    h = h * 31 + p.color.GetHashCode();
                    h = h * 31 + p.opacity.GetHashCode();
                    h = h * 31 + p.visible.GetHashCode();
                    h = h * 31 + (int)p.blendMode;
                }
                var tex = graphic != null ? graphic.mainTexture : null;
                h = h * 31 + (tex == null ? 0 : tex.GetHashCode());
                return h;
            }
        }

        void Rebuild(int key)
        {
            _key = key;
            _stream.Clear();
            _indices.Clear();

            var weight = borderStrokeWeightsIndependent ? borderTopWeight : strokeWeight;
            if (weight <= 0) return;
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            var radii = rectangleCornerRadiiIndependent
                ? new double[] { rectangleTopLeftCornerRadius, rectangleTopRightCornerRadius, rectangleBottomRightCornerRadius, rectangleBottomLeftCornerRadius }
                : new double[] { cornerRadius, cornerRadius, cornerRadius, cornerRadius };
            var rect = graphic.rectTransform.rect;
            VectorMesh.Mesh mesh;
            try
            {
                mesh = RectStroke.Build(rect.width, rect.height, radii, weight, (RectStroke.Align)(int)strokeAlign, (RectStroke.Join)(int)strokeJoin);
            }
            catch (RectStroke.StrokeError ex)
            {
                Debug.LogError($"Figma Stroke on '{name}': {ex.Message}", this);
                return;
            }

            var n = mesh.Vertices.Length / 2;
            foreach (var p in strokePaints)
            {
                if (!p.visible) continue;
                var c = p.color;
                c.a *= p.opacity;
                var color = (Color32)c;
                var b = _stream.Count;
                for (var i = 0; i < n; i++)
                {
                    var vert = UIVertex.simpleVert;
                    vert.position = new Vector3(rect.xMin + (float)mesh.Vertices[i * 2], rect.yMax - (float)mesh.Vertices[i * 2 + 1]);
                    vert.color = color;
                    _stream.Add(vert);
                }
                for (var i = 0; i < mesh.Indices.Length; i++)
                    _indices.Add(b + mesh.Indices[i]);
            }
        }
    }
}

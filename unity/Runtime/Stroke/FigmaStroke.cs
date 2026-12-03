using System;
using System.Collections.Generic;
using LiveGraph;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    // A Figma rectangle's stroke, drawn into the mesh of the Graphic on the same object: after its
    // fill, before its children, as in Figma. A mirror (IFigmaMirror): every field is the Figma field
    // of the same name and shape, written by structure alone; enums list Figma's members in Figma's
    // order. Geometry is LiveGraph.RectStroke over this object's rect.
    //
    // It renders exactly or not at all: a value it cannot render (a gradient, a dash, unequal side
    // weights, a textured Graphic, ...) is listed by Unsupported(), and then nothing is drawn.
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
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            var weight = borderStrokeWeightsIndependent ? borderTopWeight : strokeWeight;
            if (weight <= 0) return;
            var radii = rectangleCornerRadiiIndependent
                ? new double[] { rectangleTopLeftCornerRadius, rectangleTopRightCornerRadius, rectangleBottomRightCornerRadius, rectangleBottomLeftCornerRadius }
                : new double[] { cornerRadius, cornerRadius, cornerRadius, cornerRadius };
            var rect = graphic.rectTransform.rect;
            VectorMesh.Mesh mesh;
            try
            {
                mesh = RectStroke.Build(rect.width, rect.height, radii, weight, (RectStroke.Align)(int)strokeAlign, (RectStroke.Join)(int)strokeJoin);
            }
            catch (RectStroke.StrokeError e)
            {
                Debug.LogError($"Figma Stroke on '{name}': {e.Message}", this);
                return;
            }

            var n = mesh.Vertices.Length / 2;
            foreach (var p in strokePaints)
            {
                if (!p.visible) continue;
                var c = p.color;
                c.a *= p.opacity;
                var color = (Color32)c;
                var b = vh.currentVertCount;
                for (var i = 0; i < n; i++)
                    vh.AddVert(new Vector3(rect.xMin + (float)mesh.Vertices[i * 2], rect.yMax - (float)mesh.Vertices[i * 2 + 1]), color, Vector4.zero);
                for (var i = 0; i < mesh.Indices.Length; i += 3)
                    vh.AddTriangle(b + mesh.Indices[i], b + mesh.Indices[i + 1], b + mesh.Indices[i + 2]);
            }
        }
    }
}

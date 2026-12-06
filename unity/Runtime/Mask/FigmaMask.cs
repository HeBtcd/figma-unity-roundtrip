using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("UI/Effects/Figma Mask")]
    [DisallowMultipleComponent]
    [RequireComponent(typeof(RectMask2D))]
    [ExecuteAlways]
    public class FigmaMask : MonoBehaviour, IFigmaMirror
    {
        public enum MaskType { ALPHA, OUTLINE, LUMINANCE }

        public bool mask;
        public MaskType maskType;
        public bool frameMaskDisabled = true;

        public IEnumerable<string> Unsupported()
        {
            if (mask)
            {
                yield return "mask";
                if (maskType != MaskType.ALPHA) yield return $"maskType {maskType}";
            }
        }

        void OnEnable() => Apply();
        void OnValidate() => Apply();
        void OnDidApplyAnimationProperties() => Apply();

        void Apply()
        {
            var clip = GetComponent<RectMask2D>();
            if (clip != null) clip.enabled = !frameMaskDisabled;
        }
    }
}

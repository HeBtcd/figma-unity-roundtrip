using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("Layout/Figma Layout Item")]
    [DisallowMultipleComponent]
    public class FigmaLayoutItem : MonoBehaviour, ILayoutIgnorer
    {
        public enum Sizing { Fixed, Hug, Fill }

        public Sizing horizontal, vertical;
        public float minWidth = -1, maxWidth = -1, minHeight = -1, maxHeight = -1;
        public bool absolute;

        public bool ignoreLayout => absolute;

        void OnValidate() => LayoutRebuilder.MarkLayoutForRebuild((RectTransform)transform);
    }
}

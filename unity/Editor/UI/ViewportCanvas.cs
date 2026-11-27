using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    abstract class ViewportCanvas : VisualElement
    {
        protected float zoom = 1f;
        protected Vector2 pan;
        protected bool fitted = true;
        int dragButton = -1;
        Vector2 dragFrom, panFrom;
        bool dragged;

        protected ViewportCanvas()
        {
            AddToClassList("f2u-viewport");
            focusable = true;

            RegisterCallback<GeometryChangedEvent>(_ =>
            {
                if (fitted) Frame();
                else PlaceContent();
            });
            RegisterCallback<WheelEvent>(OnWheel);
            RegisterCallback<PointerDownEvent>(OnPointerDown);
            RegisterCallback<PointerMoveEvent>(OnPointerMove);
            RegisterCallback<PointerUpEvent>(OnPointerUp);
            RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.F)
                {
                    Frame();
                    e.StopPropagation();
                }
            });
        }

        protected abstract Vector2 ContentSize { get; }
        protected abstract void PlaceContent();
        protected virtual void OnCanvasClick(Vector2 localPos) { }

        public void Frame()
        {
            fitted = true;
            var size = ContentSize;
            var area = contentRect;
            if (size.x <= 0f || size.y <= 0f || float.IsNaN(area.width) || area.width <= 4f || area.height <= 4f)
            {
                PlaceContent();
                return;
            }
            var pad = Mathf.Min(area.width, area.height) * 0.06f;
            zoom = Mathf.Min((area.width - pad) / size.x, (area.height - pad) / size.y);
            zoom = Mathf.Max(zoom, 0.02f);
            pan = new Vector2((area.width - size.x * zoom) * 0.5f, (area.height - size.y * zoom) * 0.5f);
            PlaceContent();
        }

        void OnWheel(WheelEvent e)
        {
            var size = ContentSize;
            if (size.x <= 0f || size.y <= 0f) return;
            var at = (Vector2)e.localMousePosition;
            var world = (at - pan) / zoom;
            zoom = Mathf.Clamp(zoom * Mathf.Pow(1.1f, -e.delta.y / 3f), 0.02f, 16f);
            pan = at - world * zoom;
            fitted = false;
            PlaceContent();
            e.StopPropagation();
        }

        void OnPointerDown(PointerDownEvent e)
        {
            Focus();
            if (e.button != 0 && e.button != 2) return;
            if (e.clickCount == 2 && e.button == 0)
            {
                Frame();
                e.StopPropagation();
                return;
            }
            dragButton = e.button;
            dragFrom = e.localPosition;
            panFrom = pan;
            dragged = false;
            this.CapturePointer(e.pointerId);
            e.StopPropagation();
        }

        void OnPointerMove(PointerMoveEvent e)
        {
            if (dragButton < 0 || !this.HasPointerCapture(e.pointerId)) return;
            var delta = (Vector2)e.localPosition - dragFrom;
            if (!dragged && delta.sqrMagnitude < 9f) return;
            dragged = true;
            fitted = false;
            pan = panFrom + delta;
            PlaceContent();
            e.StopPropagation();
        }

        void OnPointerUp(PointerUpEvent e)
        {
            if (this.HasPointerCapture(e.pointerId)) this.ReleasePointer(e.pointerId);
            var button = dragButton;
            dragButton = -1;
            if (!dragged && button == 0) OnCanvasClick(e.localPosition);
            e.StopPropagation();
        }
    }
}

using System.Collections.Generic;

namespace F2U
{
    public interface IFigmaMirror
    {
        IEnumerable<string> Unsupported();
    }

    // The optional graph package owns the implementation. A generated
    // container can apply opacity once to graphics and text together.
    public interface IFigmaGroupOpacity
    {
        bool NeedsGroupOpacity(float alpha);
        void SetGroupOpacity(float alpha);
    }
}

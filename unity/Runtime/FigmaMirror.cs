using System.Collections.Generic;

namespace F2U
{
    // A component whose serialized fields mirror Figma's: each field has the name of the Figma field it
    // holds and the same shape (number, bool, string, enum by member name, Color {r,g,b,a}, vector
    // {x,y}, list, struct by field name). Roundtrip writes a Figma value into it by that structure
    // alone (unity/Editor/Mirror.cs), so a new Figma property needs a mirror field and a rule row, and
    // no translation code. Enum members are declared in Figma's order. A field Figma did not give is an
    // error, never a default.
    public interface IFigmaMirror
    {
        // What the component cannot render of the values it holds. It then renders nothing rather
        // than an approximation; sync reports each entry.
        IEnumerable<string> Unsupported();
    }
}

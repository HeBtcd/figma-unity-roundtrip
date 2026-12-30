using System.Collections.Generic;
using System.Linq;
using static F2U.LayoutRules;
using UnityEngine;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace F2U
{
    sealed class LayoutBindings : RoundtripCompanion<MonoBehaviour>, IRoundtripBindingProvider
    {
        static RoundtripBinding Flow(string guid,bool vertical,bool wrap=false) =>
            new RoundtripBinding(guid,"layoutMode",p=>ReadFlow(p,vertical,wrap),
                (_,f)=>WriteFlow(f,vertical,wrap),
                (wrap ? new[]{"m_spacing.x","m_spacing.y","m_ChildAlignment"} : new[]{"m_Spacing","m_ChildAlignment"}).Concat(Box).ToArray());

        public IEnumerable<RoundtripBinding> Bindings
        {
            get
            {
                yield return Flow("30649d3a9faa99c48a7b1166b86bf2a0",false);
                yield return Flow("59f8146938fff824cb5fd77236b75775",true);
                yield return new RoundtripBinding("8a8695521f0d02e499659fee002a26c2","layoutMode",p=>ReadGrid(p,false),
                    (so,f)=>WriteGrid(f,false,so.FindProperty("m_StartCorner").intValue,so.FindProperty("m_Constraint").intValue,
                        so.FindProperty("m_StartAxis").intValue,so.FindProperty("m_ConstraintCount").intValue),new[]{"m_CellSize.x","m_CellSize.y","m_Spacing.x","m_Spacing.y","m_ConstraintCount"}.Concat(Box).ToArray());
                yield return new RoundtripBinding("3245ec927659c4140ac4f8d17403cc18","layoutMode",
                    p=>new Map {["f2uFit"]=new[]{ReadFit(p)}},
                    (so,f)=>Fit(f,so.FindProperty("m_HorizontalFit").intValue,so.FindProperty("m_VerticalFit").intValue),
                    "m_HorizontalFit","m_VerticalFit"){
                    ReadMany=parts=>new Map {["f2uFit"]=parts.Select(ReadFit).ToList()}
                };
                yield return new RoundtripBinding("306cc8c2b49d7114eaa3623786fc2126","layoutPositioning",Element,
                    (_,f)=>new Map {["m_IgnoreLayout"]=f.At("layoutPositioning").Str() switch {
                        "ABSOLUTE"=>true,"AUTO"=>false,_=>throw Invalid("子项布局")
                    }},"m_IgnoreLayout"){
                    ReadMany=parts=>new Map {
                        ["layoutPositioning"]=parts.All(p=>p.At("m_IgnoreLayout").Num()==1)?"ABSOLUTE":"AUTO",
                        ["f2uElement"]=parts.Select(p=>Element(p).At("f2uElement")).ToList()
                    }
                };
            }
        }
    }
}

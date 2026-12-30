using System;
using System.Collections.Generic;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string, object>;
using Facts = System.Collections.Generic.IReadOnlyDictionary<string, object>;

namespace F2U
{
    static class LayoutRules
    {
        static readonly string[] Edges={"Left","Right","Top","Bottom"};
        static readonly string[] Align={"MIN","CENTER","MAX"};
        internal static readonly string[] Box=Edges.Select(s=>"m_Padding.m_"+s).ToArray();
        internal static Exception Invalid(string field) => new InvalidOperationException("当前布局无法无损转换，请核对 "+field);
        internal static double Number(Facts f,string k) => f!=null && f.TryGetValue(k,out var v) && v is double n && double.IsFinite(n) ? n : throw Invalid(k);
        static double Gap(Facts f) => f.At("counterAxisSpacing")==null ? Number(f,"itemSpacing") : Number(f,"counterAxisSpacing");
        static string Axis(bool vertical) => vertical ? "VERTICAL" : "HORIZONTAL";
        internal static void Require(Facts f,bool vertical,bool wrap)
        {
            var wrapping=f.At("layoutWrap").Str()??"NO_WRAP";
            if (f.At("layoutMode").Str()!=Axis(vertical) || wrapping!=(wrap?"WRAP":"NO_WRAP"))
                throw Invalid("布局方向或换行方式");
            if (f.At("primaryAxisAlignItems").Str()=="SPACE_BETWEEN" || f.At("counterAxisAlignItems").Str()=="BASELINE")
                throw Invalid("动态间距或基线对齐");
        }

        static Map Padding(Facts p) => Edges.ToDictionary(k=>"padding"+k,k=>(object)Number(p,"m_"+k));

        internal static Map ReadFlow(Facts p,bool vertical,bool wrap)
        {
            if (p.At("m_Enabled").Num()==0) return new Map();
            var r=Padding(p.At("m_Padding").Obj());
            var alignment=(int)Number(p,"m_ChildAlignment");
            r["layoutMode"]=Axis(vertical);
            r["layoutWrap"]=wrap?"WRAP":"NO_WRAP";
            r["itemSpacing"]=wrap ? Number(p.At("m_spacing").Obj(),"x") : Number(p,"m_Spacing");
            if (wrap) r["counterAxisSpacing"]=Number(p.At("m_spacing").Obj(),"y");
            r["primaryAxisAlignItems"]=Align[vertical?alignment/3:alignment%3];
            r["counterAxisAlignItems"]=Align[vertical?alignment%3:alignment/3];
            r["primaryAxisSizingMode"]="FIXED";
            r["counterAxisSizingMode"]="FIXED";
            r["f2uFlow"]=p.Where(x=>x.Key.StartsWith("m_Child",StringComparison.Ordinal)||x.Key=="m_ReverseArrangement"||x.Key=="m_childForceExpandHeight")
                .ToDictionary(x=>x.Key,x=>x.Value);
            return r;
        }

        internal static Map WriteFlow(Facts f,bool vertical,bool wrap)
        {
            Require(f,vertical,wrap);
            var r=new Map();
            foreach(var k in Edges) r["m_Padding.m_"+k]=Number(f,"padding"+k);
            int Index(string key)
            {
                var i=Array.IndexOf(Align,f.At(key).Str());
                if(i<0) throw Invalid(key);
                return i;
            }
            int main=Index("primaryAxisAlignItems"),cross=Index("counterAxisAlignItems");
            r["m_ChildAlignment"]=(double)(vertical ? main*3+cross : cross*3+main);
            r[wrap?"m_spacing.x":"m_Spacing"]=Number(f,"itemSpacing");
            if (wrap) r["m_spacing.y"]=Gap(f);
            return r;
        }

        internal static Map ReadGrid(Facts p,bool loop)
        {
            var size=p.At(loop?"mItemSize":"m_CellSize").Obj();
            var gap=p.At(loop?"mItemPadding":"m_Spacing").Obj();
            var data=Padding(p.At(loop?"mPadding":"m_Padding").Obj());
            data["width"]=Number(size,"x");
            data["height"]=Number(size,"y");
            data["itemSpacing"]=Number(gap,"x");
            data["counterAxisSpacing"]=Number(gap,"y");
            data["count"]=Number(p,loop?"mFixedRowOrColumnCount":"m_ConstraintCount");
            data["constraint"]=Number(p,loop?"mGridFixedType":"m_Constraint")+(loop?1:0);
            data["corner"]=Number(p,loop?"mArrangeType":"m_StartCorner");
            data["virtual"]=loop;
            data["enabled"]=p.At("m_Enabled").Num()==1;
            if(!loop) data["axis"]=Number(p,"m_StartAxis");
            var r=new Map {["f2uGrid"]=data};
            if(!loop && data["enabled"].Flag() && data["corner"].Num()==0 && data["axis"].Num()==0 && data["constraint"].Num()==0)
            {
                foreach(var edge in Edges)r["padding"+edge]=data["padding"+edge];
                r["layoutMode"]="HORIZONTAL";
                r["layoutWrap"]="WRAP";
                r["itemSpacing"]=data["itemSpacing"];
                r["counterAxisSpacing"]=data["counterAxisSpacing"];
                r["primaryAxisSizingMode"]="FIXED";
                r["counterAxisSizingMode"]="FIXED";
            }
            return r;
        }

        internal static Map WriteGrid(Facts f,bool loop,int corner,int constraint,int axis=0,int columns=0)
        {
            Require(f,false,true);
            if (corner!=0 || axis!=0 || (loop ? constraint!=0 : constraint==2))
                throw Invalid("网格起点或固定行");
            var cells=f.At("$items").Arr().Where(c=>c.At("positioning").Str()!="ABSOLUTE").Select(c=>c.Obj()).ToArray();
            if(cells.Length==0) throw Invalid("缺少网格子项");
            double w=Number(cells[0],"width"),h=Number(cells[0],"height"),dx=Number(f,"itemSpacing"),dy=Gap(f);
            var width=Number(f,"size.x")-Number(f,"paddingLeft")-Number(f,"paddingRight");
            if(w<=0 || h<=0 || dx<0 || dy<0 || width<w)throw Invalid("格子尺寸");
            int cols=checked((int)Math.Floor((width+dx+0.001)/(w+dx)));
            if(cols<=0 || cols>cells.Length)throw Invalid("列数证据不足");
            for(int i=0;i<cells.Length;i++)
            {
                var c=cells[i];
                if(Number(c,"width")!=w || Number(c,"height")!=h ||
                    Math.Abs(Number(c,"x")-Number(cells[0],"x")-(i%cols)*(w+dx))>0.01 ||
                    Math.Abs(Number(c,"y")-Number(cells[0],"y")-(i/cols)*(h+dy))>0.01)
                    throw Invalid("不规则网格");
            }
            if(loop) return new Map {["mFixedRowOrColumnCount"]=(double)cols,["mItemSize.x"]=w,["mItemSize.y"]=h,["mItemPadding.x"]=dx,["mItemPadding.y"]=dy};
            var result=new Map {["m_ConstraintCount"]=(double)(constraint==1?cols:columns),
                ["m_CellSize.x"]=w,["m_CellSize.y"]=h,["m_Spacing.x"]=dx,["m_Spacing.y"]=dy};
            foreach(var k in Edges)result["m_Padding.m_"+k]=Number(f,"padding"+k);
            return result;
        }

        internal static Map ReadFit(Facts p) => new Map {["horizontal"]=Number(p,"m_HorizontalFit"),
            ["vertical"]=Number(p,"m_VerticalFit"),["enabled"]=p.At("m_Enabled").Num()==1};

        internal static Map Fit(Facts f,int widthMode,int heightMode)
        {
            bool horizontal=f.At("layoutMode").Str()=="HORIZONTAL";
            if(!horizontal && f.At("layoutMode").Str()!="VERTICAL")throw Invalid("自适应轴向");
            double Mode(string axis,int current)
            {
                var mode=f.At("layoutSizing"+axis).Str() ?? f.At((horizontal==(axis=="Horizontal")?"primary":"counter")+"AxisSizingMode").Str();
                if(mode=="FIXED")return 0;
                if(mode=="AUTO" || mode=="HUG")return current==1?1:2;
                throw Invalid(axis);
            }
            return new Map {["m_HorizontalFit"]=Mode("Horizontal",widthMode),["m_VerticalFit"]=Mode("Vertical",heightMode)};
        }

        internal static Map Element(Facts p) => new Map { ["layoutPositioning"]=p.At("m_IgnoreLayout").Num()==1?"ABSOLUTE":"AUTO",
            ["f2uElement"]=new[]{"m_MinWidth","m_MinHeight","m_PreferredWidth","m_PreferredHeight","m_FlexibleWidth","m_FlexibleHeight","m_LayoutPriority"}
                .ToDictionary(k=>k,k=>p.At(k)) };
    }
}

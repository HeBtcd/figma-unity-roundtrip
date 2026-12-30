using System;
using System.Collections.Generic;

namespace F2U
{
    static class TextRules
    {
        internal static object ReadSize(IReadOnlyDictionary<string,object> data)
        {
            data.TryGetValue("m_enableAutoSizing",out var auto);
            var source = auto is true || auto is double d && d==1 ? "m_fontSizeBase" : "m_fontSize";
            if (auto != null && !(auto is bool) && !(auto is double flag && (flag==0 || flag==1)))
                throw new InvalidOperationException("TMP 自动字号状态无效。");
            if (!data.TryGetValue(source,out var raw) || !(raw is double size) || !(size>0) || size>float.MaxValue)
                throw new InvalidOperationException("无法读取 TMP 设计字号 " + source);
            return size;
        }

        internal static readonly IReadOnlyDictionary<string, string> HAlign = new Dictionary<string, string>
        {
            ["LEFT"] = "Left",
            ["CENTER"] = "Center",
            ["RIGHT"] = "Right",
            ["JUSTIFIED"] = "Justified",
        };

        internal static readonly IReadOnlyDictionary<string, string> VAlign = new Dictionary<string, string>
        {
            ["TOP"] = "Top",
            ["CENTER"] = "Middle",
            ["BOTTOM"] = "Bottom",
        };
    }
}

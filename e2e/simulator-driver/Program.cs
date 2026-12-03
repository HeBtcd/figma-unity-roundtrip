using System;
using System.Collections.Generic;
using HeBtcd.EditorSimulator.Core;

namespace F2U.ClosedLoopSimulatorDriver
{
    public static class Program
    {
        public static int Main()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                try
                {
                    var envelope = CanonicalJson.Parse(line);
                    Console.Out.WriteLine(Execute(envelope));
                    Console.Out.Flush();
                }
                catch (Exception ex)
                {
                    var error = new JsonObjectBuilder()
                        .Set("ok", false)
                        .Set("driverError", ex.Message)
                        .Build();
                    Console.Out.WriteLine(CanonicalJson.Write(error));
                    Console.Out.Flush();
                }
            }
            return 0;
        }

        static string Execute(JsonValue envelope)
        {
            if (!envelope.TryGetProperty("request", out var requestValue))
                throw new InvalidOperationException("envelope.request is required");
            var rawRequest = CanonicalJson.Write(requestValue);
            var parsed = Protocol.ParseRequest(rawRequest);
            if (!parsed.IsOk) throw new InvalidOperationException("simulator request parse failed: " + parsed.ErrorMessage);

            KernelDecision decision;
            SimulatorResponse response;
            if (parsed.Value is FindRequest)
            {
                var candidates = new List<ElementFact>();
                if (envelope.TryGetProperty("elements", out var elements) && elements.Kind == JsonKind.Array)
                    for (var i = 0; i < elements.ArrayValue.Count; i++) candidates.Add(Element(elements.ArrayValue[i]));
                decision = Kernel.DecideFind((FindRequest)parsed.Value, new FindObservation(null, candidates));
                response = Kernel.ProjectAnswerResponse(Evidence(parsed.Value, decision));
            }
            else if (parsed.Value is EventRequest)
            {
                if (!envelope.TryGetProperty("target", out var target)) throw new InvalidOperationException("event envelope.target is required");
                var rect = Rect(target, "rect");
                var enabled = Bool(target, "enabled", true);
                var visibility = new VisibilityInput(true, Array.Empty<VisibilityAncestor>(), rect, Array.Empty<RectF>(), null, enabled);
                var obs = new EventObservation(SessionState.Empty, null, visibility, true, true, null, null, true);
                decision = Kernel.DecideEvent((EventRequest)parsed.Value, obs);
                response = Kernel.ProjectEventResponse(Evidence(parsed.Value, decision));
            }
            else if (parsed.Value is ReleaseRequest)
            {
                var buttons = new List<int>();
                if (envelope.TryGetProperty("pressedButtons", out var pressed) && pressed.Kind == JsonKind.Array)
                    for (var i = 0; i < pressed.ArrayValue.Count; i++) buttons.Add((int)pressed.ArrayValue[i].IntegralValue);
                var obs = new ReleaseObservation(false, buttons, false, null, false);
                decision = Kernel.DecideRelease((ReleaseRequest)parsed.Value, obs);
                response = Kernel.ProjectReleaseResponse(Evidence(parsed.Value, decision));
            }
            else
            {
                throw new InvalidOperationException("closed-loop driver supports find, event, and release, not " + parsed.Value.Op);
            }

            var effects = new List<JsonValue>();
            var admit = decision as AdmitDecision;
            if (admit != null)
                for (var i = 0; i < admit.Effects.Count; i++) effects.Add(EffectJson(admit.Effects[i]));

            var kind = decision is RefusalDecision ? "refused" : decision is AnswerDecision ? "answer" : "admit";
            var output = new JsonObjectBuilder()
                .Set("ok", true)
                .Set("decision", kind)
                .Set("effects", JsonValue.FromArray(effects))
                .Set("response", response.ToJson())
                .Build();
            return CanonicalJson.Write(output);
        }

        static InteractionEvidence Evidence(SimulatorRequest request, KernelDecision decision)
        {
            var receipts = new List<EffectReceipt>();
            var admit = decision as AdmitDecision;
            if (admit != null)
                for (var i = 0; i < admit.Effects.Count; i++) receipts.Add(EffectReceipt.Performed(admit.Effects[i]));
            return new InteractionEvidence(request, SessionState.Empty, decision, receipts, SessionState.Empty);
        }

        static JsonValue EffectJson(SimulatorEffect effect)
        {
            var point = JsonValue.FromArray(new List<JsonValue>
            {
                JsonValue.FromDouble(effect.Point.X),
                JsonValue.FromDouble(effect.Point.Y),
            });
            return new JsonObjectBuilder()
                .Set("kind", effect.Kind.ToString())
                .Set("point", point)
                .Build();
        }

        static ElementFact Element(JsonValue value)
        {
            var cls = new List<string>();
            if (value.TryGetProperty("cls", out var rawCls) && rawCls.Kind == JsonKind.Array)
                for (var i = 0; i < rawCls.ArrayValue.Count; i++) cls.Add(rawCls.ArrayValue[i].StringValue ?? string.Empty);
            return new ElementFact(
                Text(value, "at"),
                Text(value, "name"),
                Text(value, "type"),
                cls,
                Rect(value, "rect"),
                Bool(value, "visible", true),
                Text(value, "display"),
                (float)Number(value, "opacity", 1.0),
                Bool(value, "enabled", true),
                Text(value, "pickingMode"),
                Bool(value, "focusable", false),
                Bool(value, "focused", false),
                Text(value, "text"));
        }

        static RectF Rect(JsonValue value, string key)
        {
            if (!value.TryGetProperty(key, out var raw) || raw.Kind != JsonKind.Array || raw.ArrayValue.Count != 4)
                throw new InvalidOperationException(key + " must be [x,y,w,h]");
            return new RectF(
                (float)raw.ArrayValue[0].NumberValue,
                (float)raw.ArrayValue[1].NumberValue,
                (float)raw.ArrayValue[2].NumberValue,
                (float)raw.ArrayValue[3].NumberValue);
        }

        static string Text(JsonValue value, string key)
        {
            return value.TryGetProperty(key, out var raw) && raw.Kind == JsonKind.String ? raw.StringValue : string.Empty;
        }

        static bool Bool(JsonValue value, string key, bool fallback)
        {
            return value.TryGetProperty(key, out var raw) && raw.Kind == JsonKind.Bool ? raw.BoolValue : fallback;
        }

        static double Number(JsonValue value, string key, double fallback)
        {
            return value.TryGetProperty(key, out var raw) && raw.Kind == JsonKind.Number ? raw.NumberValue : fallback;
        }
    }
}

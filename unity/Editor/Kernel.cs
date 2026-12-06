using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEditor;

namespace F2U
{
    static class Kernel
    {
        const string NodeKey = "Roundtrip.Node";
        const int ProcessTimeoutSeconds = 120;
        const int PipeDrainTimeoutMilliseconds = 5000;
        static string CliKey => "Roundtrip.Cli:" + ProjectRoot;
        static string AdapterKey => "Roundtrip.Adapter:" + ProjectRoot;
        static readonly SemaphoreSlim Turn = new SemaphoreSlim(1, 1);

        public static string Node
        {
            get => EditorPrefs.GetString(NodeKey, "node");
            set => EditorPrefs.SetString(NodeKey, value);
        }

        public static string Adapter
        {
            get
            {
                var overridePath = EditorPrefs.GetString(AdapterKey, "");
                if (!string.IsNullOrEmpty(overridePath)) return overridePath.Replace('\\', '/');
                var envPath = Environment.GetEnvironmentVariable("F2U_ADAPTER");
                if (!string.IsNullOrWhiteSpace(envPath)) return envPath.Trim().Replace('\\', '/');
                var bundled = Path.GetFullPath(Path.Combine(PackageRoot(), "..", "node_modules", "figma-adapter", "translator", "translator.bundle.mjs")).Replace('\\', '/');
                return File.Exists(bundled) ? bundled : null;
            }
            set
            {
                if (string.IsNullOrWhiteSpace(value)) EditorPrefs.DeleteKey(AdapterKey);
                else EditorPrefs.SetString(AdapterKey, value.Trim().Replace('\\', '/'));
            }
        }

        public static string ProjectRoot => Path.GetDirectoryName(UnityEngine.Application.dataPath).Replace('\\', '/');
        public static string WorkDirectory => ProjectRoot + "/Library/Roundtrip";

        public static string RenderScript =>
            Path.GetFullPath(Path.Combine(PackageRoot(), "..", "render", "figma-render.mjs")).Replace('\\', '/');

        static readonly Dictionary<string, (long stamp, Dictionary<string, object> ir)> IrCache = new Dictionary<string, (long, Dictionary<string, object>)>();

        public static async Task<Dictionary<string, object>> RenderIr(string docPath, string frameId)
        {
            if (string.IsNullOrEmpty(docPath) || string.IsNullOrEmpty(frameId)) return null;
            var abs = Path.IsPathRooted(docPath) ? docPath : Path.GetFullPath(Path.Combine(ProjectRoot, docPath));
            if (!File.Exists(abs)) return null;
            var stamp = File.GetLastWriteTimeUtc(abs).Ticks;
            var cacheKey = abs + "#" + frameId;
            if (IrCache.TryGetValue(cacheKey, out var hit) && hit.stamp == stamp) return hit.ir;
            var script = RenderScript;
            if (!File.Exists(script))
            {
                UnityEngine.Debug.LogWarning($"F2U RenderIr skipped: render script not found at '{script}'");
                return null;
            }
            var node = Node;
            var (json, renderError) = await Task.Run(() =>
            {
                try
                {
                    var info = new ProcessStartInfo
                    {
                        FileName = node,
                        Arguments = KernelArgs.Join(script, abs, frameId),
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8,
                        StandardErrorEncoding = Encoding.UTF8,
                    };
                    using (var process = Process.Start(info))
                    {
                        var output = process.StandardOutput.ReadToEndAsync();
                        var stderr = process.StandardError.ReadToEndAsync();
                        if (!process.WaitForExit(30000))
                        {
                            try { process.Kill(); }
                            catch (InvalidOperationException) { }
                            return ((Dictionary<string, object>)null, $"RenderIr timed out after 30s for '{abs}#{frameId}'");
                        }
                        if (process.ExitCode != 0)
                        {
                            var errText = stderr.Result?.Trim();
                            return ((Dictionary<string, object>)null, $"RenderIr exited with code {process.ExitCode}: {errText}");
                        }
                        var parsed = Json.Parse(output.Result).Obj();
                        return parsed != null
                            ? (parsed, (string)null)
                            : ((Dictionary<string, object>)null, $"RenderIr returned non-object JSON for '{abs}#{frameId}'");
                    }
                }
                catch (Exception ex)
                {
                    return ((Dictionary<string, object>)null, $"RenderIr failed ({ex.GetType().Name}): {ex.Message}");
                }
            });
            if (renderError != null) UnityEngine.Debug.LogWarning("F2U " + renderError);
            if (json != null) IrCache[cacheKey] = (stamp, json);
            return json;
        }

        public static string Cli
        {
            get
            {
                var overridePath = EditorPrefs.GetString(CliKey, "");
                if (!string.IsNullOrEmpty(overridePath)) return overridePath.Replace('\\', '/');
                return cli ??= Path.GetFullPath(Path.Combine(PackageRoot(), "..", "shell", "cli.mjs")).Replace('\\', '/');
            }
        }

        static string cli;

        static string PackageRoot([System.Runtime.CompilerServices.CallerFilePath] string source = "")
        {
            var editor = Path.GetDirectoryName(source);
            if (!string.IsNullOrEmpty(editor) && File.Exists(Path.Combine(editor, "Kernel.cs"))) return Path.GetDirectoryName(editor);
            var package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(Kernel).Assembly);
            return package != null ? package.resolvedPath : ProjectRoot;
        }

        internal static string PackageRootPath => PackageRoot().Replace('\\', '/');

        public static Dictionary<string, object> Request(Workspace workspace)
        {
            workspace.KernelRequests(out var pairs, out var records, out var made);
            return new Dictionary<string, object>
            {
                ["project"] = ProjectRoot,
                ["work"] = WorkDirectory,
                ["packages"] = new List<object> { PackageRootPath },
                ["docs"] = workspace.KernelDocs(),
                ["pairs"] = pairs,
                ["records"] = records,
                ["made"] = made,
            };
        }

        public static async Task<Dictionary<string, object>> Run(string command, Dictionary<string, object> request, Func<bool> wanted = null)
        {
            var node = Node;
            var cli = Cli;
            var adapter = Adapter;
            request["command"] = command;
            var clock = System.Diagnostics.Stopwatch.StartNew();
            var input = Json.Write(request);
            var written = clock.ElapsedMilliseconds;
            await Turn.WaitAsync();
            var waited = clock.ElapsedMilliseconds;
            try
            {
                if (wanted != null && !wanted()) return new Dictionary<string, object> { ["ok"] = false, ["superseded"] = true };
                var answer = await ServeOnce(node, cli, adapter, input);
                Recent.Enqueue($"{command} json={written} wait={waited - written} run={clock.ElapsedMilliseconds - waited} serve in={input.Length / 1024}k");
                while (Recent.Count > 40) Recent.Dequeue();
                return answer;
            }
            finally
            {
                Turn.Release();
            }
        }

        public static readonly Queue<string> Recent = new Queue<string>();

        static Task Exited(Process process)
        {
            if (process.HasExited) return Task.CompletedTask;
            var done = new TaskCompletionSource<bool>();
            process.EnableRaisingEvents = true;
            process.Exited += (_, __) => done.TrySetResult(true);
            if (process.HasExited) done.TrySetResult(true);
            return done.Task;
        }

        static async Task WriteInput(Process process, byte[] bytes)
        {
            await process.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length);
            process.StandardInput.BaseStream.Flush();
            process.StandardInput.Close();
        }

        static void Observe(Task task)
        {
            task.ContinueWith(t => { _ = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
        }

        static async Task<string> Drain(Task<string> task)
        {
            var done = await Task.WhenAny(task, Task.Delay(PipeDrainTimeoutMilliseconds));
            if (done != task)
            {
                Observe(task);
                return null;
            }
            return await task;
        }

        static string Short(string text)
        {
            if (text == null) return null;
            text = text.Trim();
            return text.Length <= 16384 ? text : text.Substring(0, 16384) + "\n...";
        }

        static void Kill(Process process)
        {
            try
            {
                if (!process.HasExited) process.Kill();
            }
            catch (InvalidOperationException) { }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning($"F2U kernel process stop failed ({ex.GetType().Name}): {ex.Message}");
            }
        }

        static async Task<Dictionary<string, object>> ServeOnce(string node, string cli, string adapter, string input)
        {
            if (!File.Exists(cli)) return Failure("kernel", $"Kernel CLI not found at '{cli}'");
            if (!string.IsNullOrEmpty(adapter) && !File.Exists(adapter)) return Failure("adapter", $"Figma adapter bundle not found at '{adapter}'");

            var args = string.IsNullOrEmpty(adapter)
                ? KernelArgs.Quote(cli)
                : KernelArgs.Join(cli, "--adapter", adapter);
            Process process;
            try
            {
                process = Process.Start(new ProcessStartInfo
                {
                    FileName = node,
                    Arguments = args,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8,
                });
            }
            catch (System.ComponentModel.Win32Exception ex)
            {
                return Failure("node", $"Unable to start Node.js ('{node}'): {ex.Message}");
            }
            catch (Exception ex)
            {
                return Failure("crash", $"{ex.GetType().Name}: {ex.Message}");
            }
            if (process == null) return Failure("node", node);

            using (process)
            {
                var stdout = process.StandardOutput.ReadToEndAsync();
                var stderr = process.StandardError.ReadToEndAsync();
                var bytes = new UTF8Encoding(false).GetBytes(input + "\n");
                Observe(WriteInput(process, bytes));
                var exited = Exited(process);
                var timeout = Task.Delay(TimeSpan.FromSeconds(ProcessTimeoutSeconds));
                if (await Task.WhenAny(exited, timeout) != exited)
                {
                    Kill(process);
                    await Task.WhenAny(exited, Task.Delay(PipeDrainTimeoutMilliseconds));
                    var timeoutOut = Short(await Drain(stdout));
                    var timeoutErr = Short(await Drain(stderr));
                    var timeoutDetail = $"kernel timed out after {ProcessTimeoutSeconds}s";
                    if (!string.IsNullOrEmpty(timeoutErr)) timeoutDetail += "\n" + timeoutErr;
                    if (!string.IsNullOrEmpty(timeoutOut)) timeoutDetail += "\nstdout:\n" + timeoutOut;
                    return Failure("timeout", timeoutDetail);
                }

                var output = await Drain(stdout);
                var error = await Drain(stderr);
                var text = output?.Trim();
                if (!string.IsNullOrEmpty(text))
                {
                    try
                    {
                        var answer = Json.Parse(text).Obj();
                        if (answer != null) return answer;
                    }
                    catch (Exception ex) when (ex is FormatException || ex is OverflowException)
                    {
                        return Failure("crash", $"invalid json from kernel ({ex.Message}): {Short(text)}");
                    }
                }
                if (!string.IsNullOrEmpty(error)) return Failure("crash", Short(error));
                if (process.ExitCode != 0) return Failure("crash", $"kernel exited with code {process.ExitCode}");
                return Failure("crash", string.IsNullOrEmpty(output) ? "kernel produced no output" : Short(output));
            }
        }

        static Dictionary<string, object> Failure(string kind, string detail) => new Dictionary<string, object>
        {
            ["ok"] = false,
            ["kind"] = kind,
            ["error"] = detail,
        };
    }
}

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
        const int WriteTimeoutSeconds = 30;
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
                var bundled = Path.GetFullPath(Path.Combine(PackageRoot(), "..", "figma-adapter", "translator", "translator.bundle.mjs")).Replace('\\', '/');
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
                        Arguments = $"\"{script}\" \"{abs}\" \"{frameId}\"",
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
                return cli ??= Path.GetFullPath(Path.Combine(PackageRoot(), "..", "core", "cli.mjs")).Replace('\\', '/');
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

        public static Dictionary<string, object> Request(Workspace workspace) => new Dictionary<string, object>
        {
            ["project"] = ProjectRoot,
            ["work"] = WorkDirectory,
            ["packages"] = new List<object> { PackageRootPath },
            ["docs"] = workspace.KernelDocs(),
            ["pairs"] = workspace.PairsRequest(),
            ["made"] = workspace.MadeRequest(),
        };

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
                var answer = await Task.Run(() => Serve(node, cli, adapter, input));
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

        static Process server;
        static string serverKey;
        static readonly object ServerErrorLock = new object();
        static readonly StringBuilder ServerError = new StringBuilder();

        [InitializeOnLoadMethod]
        static void StopOnReload()
        {
            AssemblyReloadEvents.beforeAssemblyReload += Stop;
            EditorApplication.quitting += Stop;
        }

        static void Stop()
        {
            var proc = server;
            server = null;
            serverKey = null;
            if (proc == null) return;
            try
            {
                if (!proc.HasExited) proc.Kill();
            }
            catch (InvalidOperationException) { /* already exited between HasExited and Kill */ }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning($"F2U kernel server stop failed ({ex.GetType().Name}): {ex.Message}");
            }
            finally
            {
                proc.Dispose();
            }
        }

        static void ClearServerError()
        {
            lock (ServerErrorLock) ServerError.Clear();
        }

        static string DrainServerError()
        {
            lock (ServerErrorLock)
            {
                var text = ServerError.ToString().Trim();
                ServerError.Clear();
                return text;
            }
        }

        static Dictionary<string, object> Serve(string node, string cli, string adapter, string input)
        {
            if (!File.Exists(cli)) return Failure("kernel", $"Kernel CLI not found at '{cli}'");
            if (!string.IsNullOrEmpty(adapter) && !File.Exists(adapter)) return Failure("adapter", $"Figma adapter bundle not found at '{adapter}'");

            var newest = 0L;
            var cliDir = Path.GetDirectoryName(cli);
            if (!string.IsNullOrEmpty(cliDir) && Directory.Exists(cliDir))
                foreach (var f in Directory.GetFiles(cliDir, "*.mjs", SearchOption.AllDirectories))
                    newest = Math.Max(newest, File.GetLastWriteTimeUtc(f).Ticks);
            if (!string.IsNullOrEmpty(adapter))
                newest = Math.Max(newest, File.GetLastWriteTimeUtc(adapter).Ticks);

            var key = node + "|" + cli + "|" + (adapter ?? "") + "|" + newest;
            try
            {
                if (server == null || server.HasExited || serverKey != key)
                {
                    Stop();
                    ClearServerError();
                    var args = string.IsNullOrEmpty(adapter)
                        ? $"\"{cli}\" --serve"
                        : $"\"{cli}\" --serve --adapter \"{adapter}\"";
                    server = Process.Start(new ProcessStartInfo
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
                    server.ErrorDataReceived += (_, e) =>
                    {
                        if (e.Data == null) return;
                        lock (ServerErrorLock)
                        {
                            if (ServerError.Length < 16384) ServerError.AppendLine(e.Data);
                        }
                    };
                    server.BeginErrorReadLine();
                    serverKey = key;
                }
                else
                {
                    ClearServerError();
                }

                var bytes = new UTF8Encoding(false).GetBytes(input + "\n");
                var write = server.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length);
                write.ContinueWith(t => { _ = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
                if (!write.Wait(TimeSpan.FromSeconds(WriteTimeoutSeconds)))
                {
                    Stop();
                    return Failure("timeout", "serve-write");
                }
                server.StandardInput.BaseStream.Flush();
                var read = server.StandardOutput.ReadLineAsync();
                if (!read.Wait(TimeSpan.FromSeconds(120)))
                {
                    Stop();
                    return Failure("timeout", "serve");
                }
                var line = read.Result;
                if (line == null)
                {
                    var err = DrainServerError();
                    Stop();
                    return Failure("crash", string.IsNullOrEmpty(err) ? "kernel server closed stdout" : err);
                }
                return Json.Parse(line).Obj() ?? Failure("crash", line);
            }
            catch (System.ComponentModel.Win32Exception ex)
            {
                Stop();
                return Failure("node", $"Unable to start Node.js ('{node}'): {ex.Message}");
            }
            catch (Exception ex)
            {
                var err = DrainServerError();
                Stop();
                var detail = string.IsNullOrEmpty(err)
                    ? $"{ex.GetType().Name}: {ex.Message}"
                    : $"{ex.GetType().Name}: {ex.Message}\n{err}";
                return Failure("crash", detail);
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

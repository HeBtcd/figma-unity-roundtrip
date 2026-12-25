using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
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
        const int ShutdownWaitMs = 250;
        const int MaxIrCacheEntries = 32;
        const string WorkspaceSyncMarker = "$wsSync";

        static string CliKey => "Roundtrip.Cli:" + ProjectRoot;
        static string AdapterKey => "Roundtrip.Adapter:" + ProjectRoot;

        static readonly object SessionLock = new object();
        static readonly object InvalidationLock = new object();
        static readonly HashSet<string> PendingInvalidatedPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        static SidecarSession activeSession;
        static int nextReqId;
        static long monotonicEpoch;

        public static long Epoch => Interlocked.Read(ref monotonicEpoch);

        [InitializeOnLoadMethod]
        static void HookLifecycle()
        {
            AssemblyReloadEvents.beforeAssemblyReload -= OnShutdownEvent;
            AssemblyReloadEvents.beforeAssemblyReload += OnShutdownEvent;
            EditorApplication.quitting -= OnShutdownEvent;
            EditorApplication.quitting += OnShutdownEvent;
        }

        static void OnShutdownEvent()
        {
            ShutdownSidecar();
            ClearIrCache();
        }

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

        public static readonly Queue<string> Recent = new Queue<string>();

        static readonly Dictionary<string, (long stamp, Dictionary<string, object> ir, LinkedListNode<string> lru)> IrCache =
            new Dictionary<string, (long, Dictionary<string, object>, LinkedListNode<string>)>(StringComparer.OrdinalIgnoreCase);
        static readonly LinkedList<string> IrLru = new LinkedList<string>();

        internal static void ClearIrCache()
        {
            IrCache.Clear();
            IrLru.Clear();
        }

        internal static void NotifyPathsInvalidated(IEnumerable<string> paths)
        {
            if (paths == null) return;
            lock (InvalidationLock)
            {
                foreach (var p in paths)
                {
                    if (!string.IsNullOrEmpty(p))
                        PendingInvalidatedPaths.Add(p.Replace('\\', '/'));
                }
            }
        }

        static List<string> TakeInvalidatedPaths()
        {
            lock (InvalidationLock)
            {
                if (PendingInvalidatedPaths.Count == 0) return null;
                var list = PendingInvalidatedPaths.ToList();
                PendingInvalidatedPaths.Clear();
                return list;
            }
        }

        public static Dictionary<string, object> Request(Workspace workspace)
        {
            return new Dictionary<string, object>
            {
                ["project"] = ProjectRoot,
                ["work"] = WorkDirectory,
                ["packages"] = new List<object> { PackageRootPath },
                ["generated"] = RoundtripSettings.Generated,
                [WorkspaceSyncMarker] = true,
            };
        }

        static Dictionary<string, object> BuildDidChangePayload(Workspace workspace, long epoch, bool refresh, List<string> invalidatedPaths)
        {
            workspace.KernelRequests(out var pairs, out var records, out var made, out var writtenOverrides, out var generatedComponents, out var prefabSlots);
            var msg = new Dictionary<string, object>
            {
                ["command"] = "workspace/didChange",
                ["epoch"] = (double)epoch,
                ["project"] = ProjectRoot,
                ["work"] = WorkDirectory,
                ["packages"] = new List<object> { PackageRootPath },
                ["generated"] = RoundtripSettings.Generated,
                ["docs"] = workspace.KernelDocs(),
                ["pairs"] = pairs,
                ["generatedComponents"] = generatedComponents,
                ["prefabSlots"] = prefabSlots,
                ["records"] = records,
                ["made"] = made,
                ["writtenOverrides"] = writtenOverrides,
            };
            if (refresh) msg["refresh"] = true;
            if (invalidatedPaths != null && invalidatedPaths.Count > 0)
                msg["invalidatedPaths"] = invalidatedPaths.Cast<object>().ToList();
            return msg;
        }

        public static async Task<Dictionary<string, object>> RenderIr(string docPath, string frameId)
        {
            if (string.IsNullOrEmpty(docPath) || string.IsNullOrEmpty(frameId)) return null;
            var abs = Path.IsPathRooted(docPath) ? docPath : Path.GetFullPath(Path.Combine(ProjectRoot, docPath));
            abs = abs.Replace('\\', '/');
            if (!File.Exists(abs)) return null;
            var stamp = File.GetLastWriteTimeUtc(abs).Ticks;
            var cacheKey = abs + "#" + frameId;
            if (IrCache.TryGetValue(cacheKey, out var hit) && hit.stamp == stamp)
            {
                IrLru.Remove(hit.lru);
                IrLru.AddLast(hit.lru);
                return hit.ir;
            }

            var ans = await Run("render-ir", new Dictionary<string, object>
            {
                ["project"] = ProjectRoot,
                ["work"] = WorkDirectory,
                ["docPath"] = abs,
                ["frameId"] = frameId,
            });
            if (!ans.At("ok").Flag())
            {
                var err = ans.At("error").Str();
                if (!ans.At("superseded").Flag() && !string.IsNullOrEmpty(err))
                    UnityEngine.Debug.LogWarning($"F2U RenderIr failed for '{abs}#{frameId}': {err}");
                return null;
            }
            var ir = ans.At("ir").Obj();
            if (ir != null)
            {
                if (IrCache.TryGetValue(cacheKey, out var old))
                    IrLru.Remove(old.lru);
                var node = IrLru.AddLast(cacheKey);
                IrCache[cacheKey] = (stamp, ir, node);
                while (IrCache.Count > MaxIrCacheEntries && IrLru.First != null)
                {
                    var evictKey = IrLru.First.Value;
                    IrLru.RemoveFirst();
                    IrCache.Remove(evictKey);
                }
            }
            return ir;
        }

        public static Task<Dictionary<string, object>> Run(string command, Dictionary<string, object> request, Ticket ticket, int ticketId)
        {
            return RunCore(command, request, ticket != null ? () => ticket.Current(ticketId) : (Func<bool>)null, ticket, ticketId);
        }

        public static Task<Dictionary<string, object>> Run(string command, Dictionary<string, object> request, Func<bool> wanted = null)
        {
            return RunCore(command, request, wanted, null, 0);
        }

        static async Task<Dictionary<string, object>> RunCore(
            string command,
            Dictionary<string, object> request,
            Func<bool> wanted,
            Ticket ticket,
            int ticketId)
        {
            if (wanted != null && !wanted())
                return Superseded();

            var node = Node;
            var cliPath = Cli;
            var adapter = Adapter;
            if (!File.Exists(cliPath)) return Failure("kernel", $"Kernel CLI not found at '{cliPath}'");
            if (!string.IsNullOrEmpty(adapter) && !File.Exists(adapter)) return Failure("adapter", $"Figma adapter bundle not found at '{adapter}'");

            var clock = Stopwatch.StartNew();

            var payload = request != null ? new Dictionary<string, object>(request) : new Dictionary<string, object>();
            var usesWorkspaceSync = payload.Remove(WorkspaceSyncMarker);
            var reqRefresh = payload.At("refresh").Flag();

            SidecarSession session;
            string startErrKind = null;
            string startErrDetail = null;
            lock (SessionLock)
            {
                if (activeSession == null || !activeSession.Matches(node, cliPath, adapter) || activeSession.IsDead)
                {
                    var old = activeSession;
                    activeSession = null;
                    if (old != null) old.CloseAsync();
                    activeSession = SidecarSession.Start(node, cliPath, adapter, out startErrKind, out startErrDetail);
                }
                session = activeSession;
            }
            if (session == null)
                return Failure(startErrKind ?? "crash", startErrDetail ?? "Failed to start sidecar");

            if (wanted != null && !wanted())
                return Superseded();

            string didChangeJson = null;
            Task syncBarrier = null;
            lock (session.SyncLock)
            {
                if (wanted != null && !wanted())
                    return Superseded();

                if (usesWorkspaceSync)
                {
                    var ws = Workspace.instance;
                    var wsVersion = ws.WorkspaceVersion;
                    var curDoc = ws.CurrentDoc ?? "";
                    var invalidated = TakeInvalidatedPaths();
                    var needsSync = session.NeedsWorkspaceSync(wsVersion, curDoc) || reqRefresh || (invalidated != null && invalidated.Count > 0);
                    if (needsSync)
                    {
                        var nextEpoch = Interlocked.Increment(ref monotonicEpoch);
                        var didChange = BuildDidChangePayload(ws, nextEpoch, reqRefresh, invalidated);
                        if (reqRefresh && (command == "sync" || command == "add")) didChange["verifyExports"] = true;
                        didChangeJson = Json.Write(didChange);
                        session.MarkWorkspaceSynced(wsVersion, curDoc, nextEpoch);
                        if (reqRefresh) payload.Remove("refresh");
                        syncBarrier = session.EnqueueDidChange(didChangeJson);
                    }
                    else
                    {
                        syncBarrier = session.CurrentSyncBarrier;
                    }
                }
                else
                {
                    syncBarrier = session.CurrentSyncBarrier;
                }
            }

            var reqId = Interlocked.Increment(ref nextReqId);
            payload["id"] = (double)reqId;
            payload["command"] = command;
            var reqJson = Json.Write(payload);
            var writtenMs = clock.ElapsedMilliseconds;

            if (wanted != null && !wanted())
                return Superseded();

            var pendingTask = session.RegisterPending(reqId);
            if (ticket != null)
            {
                ticket.RegisterCancel(ticketId, () =>
                {
                    session.CancelPending(reqId);
                });
            }

            try
            {
                if (syncBarrier != null)
                    await syncBarrier;
                if (wanted != null && !wanted())
                {
                    session.CancelPending(reqId);
                    return Superseded();
                }
                await session.SendLineAsync(reqJson);

                var timeoutTask = Task.Delay(TimeSpan.FromSeconds(ProcessTimeoutSeconds));
                var finished = await Task.WhenAny(pendingTask, timeoutTask);
                if (finished != pendingTask)
                {
                    session.FailPending(reqId, Failure("timeout", $"kernel timed out after {ProcessTimeoutSeconds}s"));
                    InvalidateSession(session);
                    return await pendingTask;
                }

                var answer = await pendingTask;
                if (answer.At("epoch") is double ep && (long)ep > Epoch)
                    Interlocked.Exchange(ref monotonicEpoch, (long)ep);

                Recent.Enqueue($"{command}#{reqId} json={writtenMs}ms total={clock.ElapsedMilliseconds}ms in={(reqJson.Length + (didChangeJson?.Length ?? 0)) / 1024}k");
                while (Recent.Count > 40) Recent.Dequeue();

                if (wanted != null && !wanted())
                    return Superseded();
                return answer;
            }
            catch (Exception ex)
            {
                session.FailPending(reqId, Failure("crash", $"{ex.GetType().Name}: {ex.Message}"));
                InvalidateSession(session);
                return Failure("crash", $"{ex.GetType().Name}: {ex.Message}");
            }
        }

        internal static void ShutdownSidecar()
        {
            SidecarSession old;
            lock (SessionLock)
            {
                old = activeSession;
                activeSession = null;
            }
            old?.CloseSync();
        }

        static void InvalidateSession(SidecarSession session)
        {
            lock (SessionLock)
            {
                if (ReferenceEquals(activeSession, session))
                    activeSession = null;
            }
            session.CloseAsync();
        }

        static Dictionary<string, object> Superseded() => new Dictionary<string, object>
        {
            ["ok"] = false,
            ["superseded"] = true,
        };

        static Dictionary<string, object> Failure(string kind, string detail) => new Dictionary<string, object>
        {
            ["ok"] = false,
            ["kind"] = kind,
            ["error"] = detail,
        };

        sealed class SidecarSession
        {
            readonly Process process;
            readonly string node;
            readonly string cli;
            readonly string adapter;
            readonly SemaphoreSlim writeLock = new SemaphoreSlim(1, 1);
            public readonly object SyncLock = new object();
            readonly ConcurrentDictionary<int, TaskCompletionSource<Dictionary<string, object>>> inflight =
                new ConcurrentDictionary<int, TaskCompletionSource<Dictionary<string, object>>>();
            readonly ConcurrentQueue<string> stderrTail = new ConcurrentQueue<string>();

            volatile bool closed;
            int syncedWsVersion = -1;
            string syncedDoc;
            Task syncBarrier = Task.CompletedTask;

            public Task CurrentSyncBarrier => syncBarrier;

            public Task EnqueueDidChange(string didChangeJson)
            {
                var prev = syncBarrier;
                var next = SendAfterAsync(prev, didChangeJson);
                syncBarrier = next;
                return next;
            }

            async Task SendAfterAsync(Task prior, string line)
            {
                try { if (prior != null) await prior.ConfigureAwait(false); }
                catch { }
                await SendLineAsync(line).ConfigureAwait(false);
            }

            public bool IsDead
            {
                get
                {
                    if (closed) return true;
                    try { return process.HasExited; }
                    catch { return true; }
                }
            }

            SidecarSession(Process process, string node, string cli, string adapter)
            {
                this.process = process;
                this.node = node;
                this.cli = cli;
                this.adapter = adapter;
                _ = Task.Run(ReadStdoutLoop);
                _ = Task.Run(ReadStderrLoop);
            }

            public bool Matches(string n, string c, string a) =>
                string.Equals(node, n, StringComparison.Ordinal)
                && string.Equals(cli, c, StringComparison.Ordinal)
                && string.Equals(adapter ?? "", a ?? "", StringComparison.Ordinal);

            public bool NeedsWorkspaceSync(int wsVersion, string doc) =>
                syncedWsVersion != wsVersion || !string.Equals(syncedDoc, doc, StringComparison.Ordinal);

            public void MarkWorkspaceSynced(int wsVersion, string doc, long epoch)
            {
                syncedWsVersion = wsVersion;
                syncedDoc = doc;
            }

            public static SidecarSession Start(string node, string cli, string adapter, out string errKind, out string errDetail)
            {
                errKind = null;
                errDetail = null;
                var args = string.IsNullOrEmpty(adapter)
                    ? KernelArgs.Join(cli, "--serve")
                    : KernelArgs.Join(cli, "--serve", "--adapter", adapter);
                // Resolved instances and reconciliation can exceed V8's default
                // heap on full design files. This is a ceiling, not a reservation.
                // Keep explicit Node settings and leave small machines alone.
                var nodeOptions = Environment.GetEnvironmentVariable("NODE_OPTIONS") ?? "";
                var heapMb = Math.Min(10240, UnityEngine.SystemInfo.systemMemorySize / 3);
                if (heapMb > 4096 && !nodeOptions.Replace('_', '-').Contains("--max-old-space-size"))
                    args = "--max-old-space-size=" + heapMb + " " + args;
                try
                {
                    var p = Process.Start(new ProcessStartInfo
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
                    if (p == null)
                    {
                        errKind = "node";
                        errDetail = node;
                        return null;
                    }
                    return new SidecarSession(p, node, cli, adapter);
                }
                catch (System.ComponentModel.Win32Exception ex)
                {
                    errKind = "node";
                    errDetail = $"Unable to start Node.js ('{node}'): {ex.Message}";
                    return null;
                }
                catch (Exception ex)
                {
                    errKind = "crash";
                    errDetail = $"{ex.GetType().Name}: {ex.Message}";
                    return null;
                }
            }

            public Task<Dictionary<string, object>> RegisterPending(int id)
            {
                var tcs = new TaskCompletionSource<Dictionary<string, object>>(TaskCreationOptions.RunContinuationsAsynchronously);
                inflight[id] = tcs;
                return tcs.Task;
            }

            public void FailPending(int id, Dictionary<string, object> result)
            {
                if (inflight.TryRemove(id, out var tcs))
                    tcs.TrySetResult(result);
            }

            public void CancelPending(int id)
            {
                if (inflight.TryRemove(id, out var tcs))
                    tcs.TrySetResult(Superseded());
                if (closed || IsDead) return;
                var cancelJson = "{\"command\":\"$/cancelRequest\",\"cancelId\":" + id + "}";
                _ = SendLineFireAndForget(cancelJson);
            }

            async Task SendLineFireAndForget(string line)
            {
                try { await SendLineAsync(line); }
                catch { }
            }

            public async Task SendLineAsync(string jsonLine)
            {
                if (closed || IsDead) throw new IOException("Sidecar process is not running");
                var bytes = Utf8NoBom.GetBytes(jsonLine + "\n");
                await writeLock.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (closed || IsDead) throw new IOException("Sidecar process is not running");
                    var stream = process.StandardInput.BaseStream;
                    await stream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
                    await stream.FlushAsync().ConfigureAwait(false);
                }
                finally
                {
                    writeLock.Release();
                }
            }

            async Task ReadStdoutLoop()
            {
                try
                {
                    string line;
                    while ((line = await process.StandardOutput.ReadLineAsync().ConfigureAwait(false)) != null)
                    {
                        if (string.IsNullOrWhiteSpace(line)) continue;
                        Dictionary<string, object> msg;
                        try
                        {
                            msg = Json.Parse(line).Obj();
                        }
                        catch (Exception ex)
                        {
                            stderrTail.Enqueue($"bad json from sidecar: {ex.Message}");
                            continue;
                        }
                        if (msg == null) continue;
                        if (msg.TryGetValue("id", out var rawId) && rawId is double d)
                        {
                            var id = (int)d;
                            if (inflight.TryRemove(id, out var tcs))
                                tcs.TrySetResult(msg);
                        }
                    }
                }
                catch (Exception ex)
                {
                    stderrTail.Enqueue($"stdout read failed: {ex.Message}");
                }
                finally
                {
                    OnProcessEnded();
                }
            }

            async Task ReadStderrLoop()
            {
                try
                {
                    string line;
                    while ((line = await process.StandardError.ReadLineAsync().ConfigureAwait(false)) != null)
                    {
                        stderrTail.Enqueue(line);
                        while (stderrTail.Count > 32) stderrTail.TryDequeue(out _);
                    }
                }
                catch { }
            }

            void OnProcessEnded()
            {
                closed = true;
                var detail = string.Join("\n", stderrTail.ToArray()).Trim();
                if (string.IsNullOrEmpty(detail))
                {
                    try
                    {
                        detail = process.HasExited ? $"kernel sidecar exited with code {process.ExitCode}" : "kernel sidecar closed unexpectedly";
                    }
                    catch
                    {
                        detail = "kernel sidecar closed unexpectedly";
                    }
                }
                if (detail.Length > 16384) detail = detail.Substring(0, 16384) + "\n...";
                var failure = Failure("crash", detail);
                foreach (var kv in inflight.ToArray())
                {
                    if (inflight.TryRemove(kv.Key, out var tcs))
                        tcs.TrySetResult(failure);
                }
                lock (SessionLock)
                {
                    if (ReferenceEquals(activeSession, this))
                        activeSession = null;
                }
            }

            public void CloseAsync()
            {
                if (closed) return;
                closed = true;
                _ = Task.Run(CloseSync);
            }

            public void CloseSync()
            {
                closed = true;
                foreach (var kv in inflight.ToArray())
                {
                    if (inflight.TryRemove(kv.Key, out var tcs))
                        tcs.TrySetResult(Superseded());
                }
                try { process.StandardInput.Close(); } catch { }
                try
                {
                    if (!process.HasExited && !process.WaitForExit(ShutdownWaitMs))
                    {
                        try { process.Kill(); } catch { }
                    }
                }
                catch { }
                try { process.Dispose(); } catch { }
            }
        }
    }
}

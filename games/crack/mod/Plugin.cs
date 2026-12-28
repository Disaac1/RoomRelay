using System.Collections.Concurrent;
using BepInEx;
using BepInEx.Configuration;
using BepInEx.Logging;
using HarmonyLib;
using kcp2k;
using Mirror;
using RoomRelay.Client;
using UnityEngine;

namespace CrackRoomRelay;

[BepInPlugin(PluginGuid, PluginName, PluginVersion)]
public sealed class Plugin : BaseUnityPlugin
{
    public const string PluginGuid = "com.roomrelay.crack";
    public const string PluginName = "CrackRoomRelay";
    public const string PluginVersion = "0.2.0";

    private static ManualLogSource? _log;
    private static readonly ConcurrentQueue<Action> MainThreadQueue = new();

    public static Plugin? Instance { get; private set; }
    public static Harmony? HarmonyInstance { get; private set; }

    public static ConfigEntry<bool> UseRoomRelay { get; private set; } = null!;
    public static ConfigEntry<string> RelayServerUrl { get; private set; } = null!;
    public static ConfigEntry<string> PlayerName { get; private set; } = null!;
    public static ConfigEntry<int> LocalHostPort { get; private set; } = null!;
    public static ConfigEntry<int> HolePunchTimeoutMs { get; private set; } = null!;
    public static ConfigEntry<string> StunServersCsv { get; private set; } = null!;

    public static SignalingClient? Signaling { get; private set; }
    public static LocalTunnelBridge? Bridge { get; private set; }
    public static string? ActiveRoomCode { get; set; }
    public static string StatusText { get; set; } = "Ready (F8 for Room Relay)";
    public static bool IsBusy { get; private set; }
    public static bool SuppressMenuIntercept { get; set; }

    /// <summary>Unique per-instance Steam64-shaped ID so peers sharing default crack configs never collide.</summary>
    public static readonly ulong SessionPeerId = GenerateUniquePeerId();

    private static ulong GenerateUniquePeerId()
    {
        var rng = new System.Random(Guid.NewGuid().GetHashCode());
        var offset = ((ulong)(uint)rng.Next() << 1) ^ (ulong)(uint)System.Diagnostics.Process.GetCurrentProcess().Id;
        return 76561198000000000UL + (offset % 999999999UL);
    }

    private static readonly object LogFileLock = new();
    private static readonly string DebugLogPath = Path.Combine(
        Path.GetDirectoryName(typeof(Plugin).Assembly.Location) ?? AppContext.BaseDirectory,
        $"debug-{System.Diagnostics.Process.GetCurrentProcess().Id}.log");

    private static void WriteDebugLog(string level, string msg)
    {
        try
        {
            lock (LogFileLock)
            {
                File.AppendAllText(DebugLogPath, $"[{DateTime.Now:HH:mm:ss.fff}] [{level}] {msg}{Environment.NewLine}");
            }
        }
        catch { }
    }

    private void Awake()
    {
        Instance = this;
        _log = Logger;

        UseRoomRelay = Config.Bind("General", "UseRoomRelay", true, "Route Host/Join through Room Relay (Mirror KCP) instead of Steam lobbies.");
        RelayServerUrl = Config.Bind("General", "RelayServerUrl", "https://room-relay.disaac1.workers.dev", "Base HTTPS URL of the room-relay Worker.");
        PlayerName = Config.Bind("General", "PlayerName", Environment.UserName, "In-game display name (overrides Steam/crack default name).");
        LocalHostPort = Config.Bind("Network", "LocalHostPort", 7777, "Local UDP port KcpTransport binds when hosting.");
        HolePunchTimeoutMs = Config.Bind("Network", "HolePunchTimeoutMs", 2500, "UDP hole punch timeout before using relay fallback.");
        StunServersCsv = Config.Bind("Network", "StunServers", "stun.l.google.com:19302,stun.cloudflare.com:3478", "Comma-separated STUN servers.");

        HarmonyInstance = new Harmony(PluginGuid);
        HarmonyInstance.PatchAll();

        var hostGo = new GameObject("CrackRoomRelay_Overlay");
        DontDestroyOnLoad(hostGo);
        hostGo.hideFlags = HideFlags.HideAndDontSave;
        hostGo.AddComponent<RelayOverlay>();

        LogInfo($"{PluginName} v{PluginVersion} loaded. Press F8 to toggle overlay. PeerId={SessionPeerId}");
        UpdateChecker.StartCheckAsync(
            RelayServerUrl.Value,
            "crack",
            PluginVersion,
            result => RunOnMainThread(() =>
            {
                StatusText = result.IsRequired
                    ? $"Update REQUIRED: v{result.LatestVersion} (press F8)"
                    : $"Update available: v{result.LatestVersion} (press F8)";
                if (result.IsRequired)
                    RelayOverlay.ShowOverlay();
            }),
            LogInfo);
    }

    private void OnDestroy()
    {
        _ = LeaveRoomAsync();
        HarmonyInstance?.UnpatchSelf();
    }

    public static void LogInfo(string msg) { _log?.LogInfo(msg); WriteDebugLog("INFO", msg); }
    public static void LogWarn(string msg) { _log?.LogWarning(msg); WriteDebugLog("WARN", msg); }
    public static void LogError(string msg) { _log?.LogError(msg); WriteDebugLog("ERR", msg); }

    public static void RunOnMainThread(Action action) => MainThreadQueue.Enqueue(action);

    public static void DrainMainThreadQueue()
    {
        while (MainThreadQueue.TryDequeue(out var action))
        {
            try
            {
                action();
            }
            catch (Exception ex)
            {
                LogError($"Main thread action failed: {ex}");
            }
        }
    }

    public static string GetEffectivePlayerName()
    {
        var name = PlayerName?.Value?.Trim();
        return string.IsNullOrEmpty(name) ? Environment.UserName : name!;
    }

    private static string[] GetStunServers() =>
        StunServersCsv.Value
            .Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(s => s.Trim())
            .Where(s => s.Length > 0)
            .ToArray();

    private static MyNetworkManager? GetNetworkManager() =>
        NetworkManager.singleton as MyNetworkManager;

    private static void ConfigureKcp(MyNetworkManager nm, string address, int port)
    {
        var kcp = nm.GetComponent<KcpTransport>();
        if (kcp == null)
            throw new InvalidOperationException("KcpTransport component not found on MyNetworkManager.");

        kcp.Port = (ushort)port;
        nm.networkAddress = address;
        nm.SetTransport("kcp");
    }

    public static async void StartHostFromMenu(int maxPlayers = 4, bool isPublic = false)
    {
        if (IsBusy)
        {
            LogWarn("StartHostFromMenu ignored: already busy.");
            return;
        }

        IsBusy = true;
        StatusText = "Creating Room Relay room...";
        LoadingScreen.Instance?.Show("Loading_Connecting");

        try
        {
            await CleanupBridgeAsync().ConfigureAwait(false);

            var signaling = new SignalingClient();
            var bridge = new LocalTunnelBridge(signaling, new RoomRelayOptions
            {
                GameId = "crack",
                ServerBaseUrl = RelayServerUrl.Value,
                StunServers = GetStunServers(),
                LocalHostPort = LocalHostPort.Value,
                HolePunchTimeoutMs = HolePunchTimeoutMs.Value,
                PeerId = SessionPeerId.ToString(),
                PlayerName = GetEffectivePlayerName(),
                PunchMagicPrefix = "CRCK_PUNCH_",
                LogInfo = LogInfo,
                LogWarn = LogWarn,
            });

            bridge.StatusChanged += s => RunOnMainThread(() => StatusText = s);
            bridge.PeerLeft += peerId => LogInfo($"Relay peer left: {peerId}");

            Signaling = signaling;
            Bridge = bridge;

            var code = await bridge.StartHostSessionAsync(Math.Max(2, maxPlayers)).ConfigureAwait(false);
            bridge.IsPublicLobby = isPublic;
            if (isPublic)
            {
                try
                {
                    await signaling.SetOpenLobbyAsync(open: true).ConfigureAwait(false);
                    LogInfo($"Published public lobby: code={code}");
                }
                catch (Exception ex)
                {
                    LogWarn($"Failed to publish public lobby: {ex.Message}");
                }
            }
            ActiveRoomCode = code;
            StatusText = isPublic ? $"Public room {code}" : $"Hosting room {code}";
            LogInfo($"Room Relay hosting started: code={code}, port={LocalHostPort.Value}, public={isPublic}");

            RunOnMainThread(() =>
            {
                try
                {
                    var nm = GetNetworkManager();
                    if (nm == null)
                    {
                        StatusText = "Error: MyNetworkManager not found";
                        LogError(StatusText);
                        return;
                    }

                    ConfigureKcp(nm, "127.0.0.1", LocalHostPort.Value);
                    if (SteamLobby.instance != null)
                        SteamLobby.instance.isConnecting = false;
                    nm.StartHost();
                }
                catch (Exception ex)
                {
                    StatusText = $"Host failed: {ex.Message}";
                    LogError($"Host StartHost failed: {ex}");
                    _ = CleanupBridgeAsync();
                }
                finally
                {
                    IsBusy = false;
                }
            });
        }
        catch (Exception ex)
        {
            LogError($"StartHostFromMenu failed: {ex}");
            RunOnMainThread(() =>
            {
                StatusText = $"Host failed: {ex.Message}";
                if (SteamLobby.instance != null)
                    SteamLobby.instance.isConnecting = false;
                LoadingScreen.Instance?.ShowError("Error_JoinFailed");
                IsBusy = false;
            });
            await CleanupBridgeAsync().ConfigureAwait(false);
        }
    }

    public static async void JoinRoomAsync(string rawCode)
    {
        var code = (rawCode ?? "").Trim().ToUpperInvariant();
        if (code.Length < 4)
        {
            StatusText = "Enter a valid room code.";
            return;
        }
        if (IsBusy) return;

        IsBusy = true;
        StatusText = $"Joining room {code}...";
        LoadingScreen.Instance?.Show("Loading_Connecting");

        try
        {
            await CleanupBridgeAsync().ConfigureAwait(false);

            var signaling = new SignalingClient();
            var bridge = new LocalTunnelBridge(signaling, new RoomRelayOptions
            {
                GameId = "crack",
                ServerBaseUrl = RelayServerUrl.Value,
                StunServers = GetStunServers(),
                LocalHostPort = LocalHostPort.Value,
                HolePunchTimeoutMs = HolePunchTimeoutMs.Value,
                PeerId = SessionPeerId.ToString(),
                PlayerName = GetEffectivePlayerName(),
                PunchMagicPrefix = "CRCK_PUNCH_",
                LogInfo = LogInfo,
                LogWarn = LogWarn,
            });

            bridge.StatusChanged += s => RunOnMainThread(() => StatusText = s);
            bridge.HostLeft += () => RunOnMainThread(() =>
            {
                StatusText = "Host left the room.";
                var nm = GetNetworkManager();
                if (nm != null && NetworkClient.active)
                    nm.ReturnToMenu("Error_HostLeft");
                _ = CleanupBridgeAsync();
            });

            Signaling = signaling;
            Bridge = bridge;

            var localPort = await bridge.StartClientSessionAsync(code).ConfigureAwait(false);
            ActiveRoomCode = code;
            StatusText = $"Connecting to {code} via local port {localPort}...";
            LogInfo($"Room Relay client tunnel ready: code={code}, localProxyPort={localPort}");

            RunOnMainThread(() =>
            {
                try
                {
                    var nm = GetNetworkManager();
                    if (nm == null)
                    {
                        StatusText = "Error: MyNetworkManager not found";
                        LogError(StatusText);
                        return;
                    }

                    ConfigureKcp(nm, "127.0.0.1", localPort);
                    nm.StartClient();
                }
                catch (Exception ex)
                {
                    StatusText = $"Join failed: {ex.Message}";
                    LogError($"Join StartClient failed: {ex}");
                    _ = CleanupBridgeAsync();
                }
                finally
                {
                    IsBusy = false;
                }
            });
        }
        catch (Exception ex)
        {
            LogError($"JoinRoomAsync failed: {ex}");
            RunOnMainThread(() =>
            {
                StatusText = $"Join failed: {ex.Message}";
                LoadingScreen.Instance?.ShowError("Error_JoinFailed");
                IsBusy = false;
            });
            await CleanupBridgeAsync().ConfigureAwait(false);
        }
    }

    public static async Task LeaveRoomAsync()
    {
        await CleanupBridgeAsync().ConfigureAwait(false);
        RunOnMainThread(() => StatusText = "Ready (F8 for Room Relay)");
    }

    public static async Task CleanupBridgeAsync()
    {
        var bridge = Bridge;
        Bridge = null;
        Signaling = null;
        ActiveRoomCode = null;
        if (bridge != null)
        {
            try
            {
                await bridge.DisposeAsync().ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                LogWarn($"CleanupBridgeAsync error: {ex.Message}");
            }
        }
    }
}

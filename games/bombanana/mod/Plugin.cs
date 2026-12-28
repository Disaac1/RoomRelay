using System.Collections.Concurrent;
using BepInEx;
using BepInEx.Configuration;
using BepInEx.Logging;
using BepInEx.Unity.IL2CPP;
using HarmonyLib;
using Il2CppInterop.Runtime.Injection;
using RoomRelay.Client;
using Unity.Netcode;
using Unity.Netcode.Transports.UTP;
using UnityEngine;

namespace BombananaRoomRelay;

[BepInPlugin(PluginGuid, PluginName, PluginVersion)]
public sealed class Plugin : BasePlugin
{
    public const string PluginGuid = "com.roomrelay.bombanana";
    public const string PluginName = "BombananaRoomRelay";
    public const string PluginVersion = "0.1.0";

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
    /// <summary>Unique per-instance Steam64-shaped ID so peers sharing default Goldberg configs never hit JOIN_DUPLICATE_PLAYER.</summary>
    public static readonly ulong SessionPeerSteamId = GenerateUniqueSteamId();

    private static ulong GenerateUniqueSteamId()
    {
        var rng = new System.Random(Guid.NewGuid().GetHashCode());
        var offset = ((ulong)(uint)rng.Next() << 1) ^ (ulong)(uint)Environment.ProcessId;
        return 76561198000000000UL + (offset % 999999999UL);
    }

    private static readonly object LogFileLock = new();
    private static readonly string DebugLogPath = Path.Combine(
        Path.GetDirectoryName(typeof(Plugin).Assembly.Location) ?? AppContext.BaseDirectory,
        $"debug-{Environment.ProcessId}.log");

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

    public override void Load()
    {
        Instance = this;
        _log = Log;

        UseRoomRelay = Config.Bind("General", "UseRoomRelay", true, "Route Host/Join through Room Relay (UnityTransport) instead of Steam lobbies.");
        RelayServerUrl = Config.Bind("General", "RelayServerUrl", "https://room-relay.disaac1.workers.dev", "Base HTTPS URL of the room-relay Worker.");
        PlayerName = Config.Bind("General", "PlayerName", Environment.UserName, "In-game display name (overrides Goldberg default name).");
        LocalHostPort = Config.Bind("Network", "LocalHostPort", 7777, "Local UDP port UnityTransport binds when hosting.");
        HolePunchTimeoutMs = Config.Bind("Network", "HolePunchTimeoutMs", 2500, "UDP hole punch timeout before using relay fallback.");
        StunServersCsv = Config.Bind("Network", "StunServers", "stun.l.google.com:19302,stun.cloudflare.com:3478", "Comma-separated STUN servers.");

        HarmonyInstance = new Harmony(PluginGuid);
        HarmonyInstance.PatchAll();

        ClassInjector.RegisterTypeInIl2Cpp<RelayOverlay>();
        var hostGo = new GameObject("BombananaRoomRelay_Overlay");
        UnityEngine.Object.DontDestroyOnLoad(hostGo);
        hostGo.hideFlags = HideFlags.HideAndDontSave;
        hostGo.AddComponent<RelayOverlay>();

        LogInfo($"{PluginName} v{PluginVersion} loaded. Press F8 to toggle overlay.");
        UpdateChecker.StartCheckAsync(
            RelayServerUrl.Value,
            "bombanana",
            PluginVersion,
            result => RunOnMainThread(() =>
            {
                StatusText = result.IsRequired
                    ? $"Update REQUIRED: v{result.LatestVersion} (press F8)"
                    : $"Update available: v{result.LatestVersion} (press F8)";
            }),
            LogInfo);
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
        return string.IsNullOrEmpty(name) ? Environment.UserName : name;
    }

    private static string[] GetStunServers() =>
        StunServersCsv.Value
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    public static UnityTransport? EnsureUnityTransport()
    {
        var nm = NetworkManager.Singleton;
        if (nm is null)
        {
            LogError("NetworkManager.Singleton is null.");
            return null;
        }

        var utp = nm.gameObject.GetComponent<UnityTransport>();
        if (utp is null)
        {
            utp = nm.gameObject.AddComponent<UnityTransport>();
            LogInfo("Added UnityTransport component to NetworkManager.");
        }

        nm.NetworkConfig.NetworkTransport = utp;
        return utp;
    }

    public static void StartRelayHost(bool isPrivate = false)
    {
        if (IsBusy) return;
        IsBusy = true;
        StatusText = "Creating room...";

        _ = Task.Run(async () =>
        {
            try
            {
                await ShutdownRelayAsync();
                var signaling = new SignalingClient();
                var bridge = new LocalTunnelBridge(signaling, new RoomRelayOptions
                {
                    GameId = "bombanana",
                    ServerBaseUrl = RelayServerUrl.Value,
                    StunServers = GetStunServers(),
                    LocalHostPort = LocalHostPort.Value,
                    HolePunchTimeoutMs = HolePunchTimeoutMs.Value,
                    PeerId = SessionPeerSteamId.ToString(),
                    PlayerName = GetEffectivePlayerName(),
                    PunchMagicPrefix = "BMBN_PUNCH_",
                    LogInfo = LogInfo,
                    LogWarn = LogWarn,
                });
                bridge.StatusChanged += s => StatusText = s;
                bridge.PeerLeft += OnPeerLeftInstant;
                bridge.HostLeft += OnHostLeftGraceful;

                Signaling = signaling;
                Bridge = bridge;

                var code = await bridge.StartHostSessionAsync(maxPlayers: 3);
                bridge.IsPublicLobby = !isPrivate;
                ActiveRoomCode = code;

                // Publish to the room-relay open lobby index unless PRIVATE ROOM is checked.
                try
                {
                    await signaling.SetOpenLobbyAsync(!isPrivate, lang: "en");
                    LogInfo($"Lobby visibility set: open={!isPrivate}");
                }
                catch (Exception oex)
                {
                    LogWarn($"SetOpenLobbyAsync failed: {oex.Message}");
                }

                RunOnMainThread(() =>
                {
                    try
                    {
                        var nm = NetworkManager.Singleton;
                        var utp = EnsureUnityTransport();
                        if (nm is null || utp is null)
                        {
                            StatusText = "Error: NetworkManager unavailable";
                            IsBusy = false;
                            return;
                        }

                        utp.SetConnectionData("127.0.0.1", (ushort)LocalHostPort.Value, "127.0.0.1");
                        if (nm.IsListening) nm.Shutdown();
                        var ok = nm.StartHost();
                        StatusText = ok ? $"Hosting room {code}" : "StartHost() returned false";
                        LogInfo($"Relay Host room={code} startHost={ok}");

                        if (ok)
                        {
                            var gnm = GameNetworkManager.Singleton;
                            if (gnm is not null)
                            {
                                var hostName = GetEffectivePlayerName();
                                if (gnm.clientIdToSteamNameMap is not null)
                                    gnm.clientIdToSteamNameMap[0UL] = hostName;

                                var localSteamId = SessionPeerSteamId;
                                if (gnm.clientIdToSteamIdMap is not null)
                                    gnm.clientIdToSteamIdMap[0UL] = localSteamId;

                                var existingLh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
                                LogInfo($"Post-StartHost: localClientId={nm.LocalClientId}, steamId={localSteamId}, hostName='{hostName}', existingLobbyHandler={(existingLh != null ? existingLh.name : "NULL")}, players={(existingLh?.Players != null ? existingLh.Players.Count : -1)}");

                                if (existingLh == null)
                                {
                                    // Find and spawn the LobbyHandler NetworkObject prefab from NetworkConfig.Prefabs
                                    try
                                    {
                                        var prefabs = nm.NetworkConfig?.Prefabs?.m_Prefabs;
                                        if (prefabs != null)
                                        {
                                            foreach (var np in prefabs)
                                            {
                                                var go = np?.Prefab;
                                                if (go == null) continue;
                                                var lhComp = go.GetComponent<LobbyHandler>();
                                                if (lhComp != null)
                                                {
                                                    var spawned = UnityEngine.Object.Instantiate(go);
                                                    var netObj = spawned.GetComponent<NetworkObject>();
                                                    if (netObj != null)
                                                    {
                                                        netObj.Spawn(false);
                                                        existingLh = spawned.GetComponent<LobbyHandler>();
                                                        LogInfo($"Spawned LobbyHandler prefab '{go.name}' (players={(existingLh?.Players != null ? existingLh.Players.Count : -1)})");
                                                    }
                                                    break;
                                                }
                                            }
                                        }
                                        if (existingLh == null)
                                            LogWarn("Could not find LobbyHandler prefab in NetworkConfig.Prefabs!");
                                    }
                                    catch (Exception pex)
                                    {
                                        LogWarn($"Failed spawning LobbyHandler prefab: {pex.Message}");
                                    }
                                }

                                try
                                {
                                    gnm.JoinHostPlayer();
                                    existingLh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
                                    LogInfo($"After JoinHostPlayer: lobbyHandler={(existingLh != null ? existingLh.name : "NULL")}, players={(existingLh?.Players != null ? existingLh.Players.Count : -1)}");
                                }
                                catch (Exception jex)
                                {
                                    LogWarn($"JoinHostPlayer() threw: {jex.Message}");
                                }

                                try
                                {
                                    gnm.OnConnectedLobby?.Invoke();
                                    LogInfo("Invoked GameNetworkManager.OnConnectedLobby");
                                }
                                catch (Exception cex)
                                {
                                    LogWarn($"OnConnectedLobby?.Invoke() threw: {cex.Message}");
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        LogError($"Failed starting UnityTransport host: {ex}");
                        StatusText = $"Host failed: {ex.Message}";
                    }
                    finally
                    {
                        IsBusy = false;
                    }
                });
            }
            catch (Exception ex)
            {
                LogError($"StartRelayHost failed: {ex}");
                StatusText = $"Host failed: {ex.Message}";
                IsBusy = false;
            }
        });
    }

    public static void StartRelayClient(string rawCode)
    {
        var code = rawCode?.Trim().ToUpperInvariant() ?? "";
        if (string.IsNullOrEmpty(code))
        {
            StatusText = "Enter a room code first";
            return;
        }
        if (IsBusy) return;
        IsBusy = true;
        StatusText = $"Joining {code}...";

        _ = Task.Run(async () =>
        {
            try
            {
                // Validate room code exists and has an active host before tearing down/connecting.
                var status = await SignalingClient.GetRoomStatusAsync(RelayServerUrl.Value, "bombanana", code);
                if (status is null || !status.Active)
                {
                    LogWarn($"Room '{code}' not found or inactive.");
                    StatusText = $"Room {code} not found";
                    IsBusy = false;
                    NotifyJoinFailed(LobbyConnectionFailureReason.NotFound, $"Room '{code}' was not found or the host has left.");
                    return;
                }

                await ShutdownRelayAsync();
                var signaling = new SignalingClient();
                var bridge = new LocalTunnelBridge(signaling, new RoomRelayOptions
                {
                    GameId = "bombanana",
                    ServerBaseUrl = RelayServerUrl.Value,
                    StunServers = GetStunServers(),
                    LocalHostPort = LocalHostPort.Value,
                    HolePunchTimeoutMs = HolePunchTimeoutMs.Value,
                    PeerId = SessionPeerSteamId.ToString(),
                    PlayerName = GetEffectivePlayerName(),
                    PunchMagicPrefix = "BMBN_PUNCH_",
                    LogInfo = LogInfo,
                    LogWarn = LogWarn,
                });
                bridge.StatusChanged += s => StatusText = s;
                bridge.PeerLeft += OnPeerLeftInstant;
                bridge.HostLeft += OnHostLeftGraceful;

                Signaling = signaling;
                Bridge = bridge;

                var localPort = await bridge.StartClientSessionAsync(code);
                ActiveRoomCode = code;

                RunOnMainThread(() =>
                {
                    try
                    {
                        var nm = NetworkManager.Singleton;
                        var utp = EnsureUnityTransport();
                        if (nm is null || utp is null)
                        {
                            StatusText = "Error: NetworkManager unavailable";
                            IsBusy = false;
                            return;
                        }

                        var localSteamId = SessionPeerSteamId;
                        var payload = GameNetworkManager.CreateConnectionPayload(localSteamId, 0UL);
                        if (payload is not null)
                            nm.NetworkConfig.ConnectionData = payload;
                        LogInfo($"Client ConnectionData steamId={localSteamId} bytes={payload?.Length ?? 0}");

                        utp.SetConnectionData("127.0.0.1", (ushort)localPort, "0.0.0.0");
                        if (nm.IsListening) nm.Shutdown();
                        var ok = nm.StartClient();
                        StatusText = ok ? $"Connecting to {code}..." : "StartClient() returned false";
                        LogInfo($"Relay Client room={code} localPort={localPort} startClient={ok}");
                    }
                    catch (Exception ex)
                    {
                        LogError($"Failed starting UnityTransport client: {ex}");
                        StatusText = $"Join failed: {ex.Message}";
                    }
                    finally
                    {
                        IsBusy = false;
                    }
                });
            }
            catch (Exception ex)
            {
                LogError($"StartRelayClient failed: {ex}");
                StatusText = $"Join failed: {ex.Message}";
                IsBusy = false;
                NotifyJoinFailed(LobbyConnectionFailureReason.NetworkStartFailed, ex.Message);
            }
        });
    }

    private static void NotifyJoinFailed(LobbyConnectionFailureReason reason, string details)
    {
        RunOnMainThread(() =>
        {
            try
            {
                var gnm = GameNetworkManager.Singleton;
                if (gnm == null) return;
                gnm.NotifyLobbyConnectionFailed(reason, details);
            }
            catch (Exception ex)
            {
                LogWarn($"NotifyJoinFailed threw: {ex.Message}");
            }
        });
    }

    private static void OnPeerLeftInstant(string peerIdStr)
    {
        if (!ulong.TryParse(peerIdStr, out var steamId))
            return;

        RunOnMainThread(() =>
        {
            try
            {
                var gnm = GameNetworkManager.Singleton;
                var nm = NetworkManager.Singleton;
                if (gnm == null || nm == null || !nm.IsHost) return;

                ulong matchedCid = 0UL;
                var map = gnm.clientIdToSteamIdMap;
                if (map != null)
                {
                    for (var cid = 1UL; cid <= 16UL; cid++)
                    {
                        if (map.ContainsKey(cid) && map[cid] == steamId)
                        {
                            matchedCid = cid;
                            break;
                        }
                    }
                }

                if (matchedCid == 0UL) return;
                LogInfo($"Instant peer_left: disconnecting clientId={matchedCid} (steamId={steamId})");
                if (nm.ConnectedClients != null && nm.ConnectedClients.ContainsKey(matchedCid))
                    nm.DisconnectClient(matchedCid, "Peer left");
                gnm.Callback_ServerClientDisconnected(matchedCid);
            }
            catch (Exception ex)
            {
                LogWarn($"OnPeerLeftInstant failed: {ex.Message}");
            }
        });
    }

    private static void OnHostLeftGraceful()
    {
        RunOnMainThread(() =>
        {
            try
            {
                LogInfo("Host left room — gracefully returning client to menu.");
                StatusText = "Host closed the room";
                var nm = NetworkManager.Singleton;
                if (nm != null && nm.IsListening)
                    nm.Shutdown();

                var gnm = GameNetworkManager.Singleton;
                gnm?.Disconnect(false);
                _ = Task.Run(ShutdownRelayAsync);
                gnm?.NotifyLobbyConnectionFailed(LobbyConnectionFailureReason.NotFound, "The host closed the room.");
            }
            catch (Exception ex)
            {
                LogWarn($"OnHostLeftGraceful failed: {ex.Message}");
            }
        });
    }

    public static async Task ShutdownRelayAsync()
    {
        var bridge = Bridge;
        Bridge = null;
        Signaling = null;
        ActiveRoomCode = null;
        if (bridge is not null)
        {
            try
            {
                await bridge.DisposeAsync();
            }
            catch { }
        }
    }
}

using HarmonyLib;
using MegaCrit.Sts2.Core.Modding;
using RoomRelay.Client;

namespace Sts2RoomRelay;

[ModInitializer(nameof(Initialize))]
public static class ModEntry
{
    public static ModConfig Config { get; private set; } = new();
    public static LocalTunnelBridge? Tunnel { get; private set; }

    private static Harmony? _harmony;
    private static readonly object LogLock = new();
    private static readonly string LogPath =
        Path.Combine(Path.GetDirectoryName(typeof(ModEntry).Assembly.Location) ?? AppContext.BaseDirectory, "debug.log");

    public static void Log(string message)
    {
        var line = $"[{DateTime.Now:HH:mm:ss.fff}] {message}";
        Console.WriteLine($"[Sts2RoomRelay] {line}");
        try
        {
            lock (LogLock)
            {
                var dir = Path.GetDirectoryName(LogPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.AppendAllText(LogPath, line + Environment.NewLine);
            }
        }
        catch
        {
            // Ignore logging errors.
        }
    }

    public static LocalTunnelBridge ResetTunnel()
    {
        var old = Tunnel;
        if (old is not null)
        {
            _ = Task.Run(async () =>
            {
                try { await old.DisposeAsync(); } catch { }
            });
        }

        // Fresh SignalingClient per tunnel eliminates DisconnectAsync/ConnectAsync races.
        var signaling = new SignalingClient();
        var tunnel = new LocalTunnelBridge(signaling, new RoomRelayOptions
        {
            GameId = "sts2",
            ServerBaseUrl = Config.RelayServerUrl,
            StunServers = Config.StunServers,
            LocalHostPort = Config.LocalEnetPort,
            HolePunchTimeoutMs = Config.HolePunchTimeoutMs,
            PeerId = Guid.NewGuid().ToString("N"),
            PlayerName = Config.PlayerName,
            PunchMagicPrefix = "STS2_PUNCH_",
            LogInfo = Log,
            LogWarn = Log,
        });
        tunnel.StatusChanged += status => Log(status);
        Tunnel = tunnel;
        return tunnel;
    }

    public static void Initialize()
    {
        Config = ModConfig.Load();
        Log($"Initializing (server: {Config.RelayServerUrl})");

        _harmony = new Harmony("com.custom.sts2roomrelay");
        _harmony.PatchAll();

        Log("Harmony patches applied.");
        UpdateChecker.StartCheckAsync(
            Config.RelayServerUrl,
            "sts2",
            "0.1.0",
            result => Log($"Update {(result.IsRequired ? "REQUIRED" : "available")}: v{result.LatestVersion} — {UpdateChecker.DownloadUrl}"),
            Log);
    }
}

using System.Text.Json;

namespace Sts2RoomRelay;

public sealed class RecentRoomEntry
{
    public string Code { get; set; } = "";
    public string HostName { get; set; } = "Host";
    public DateTime LastSeenUtc { get; set; } = DateTime.UtcNow;
}

public sealed class ModConfig
{
    /// <summary>Base HTTPS URL of your deployed Cloudflare Worker (no trailing slash).</summary>
    public string RelayServerUrl { get; set; } = "https://room-relay.disaac1.workers.dev";

    /// <summary>Public STUN servers used for NAT discovery and UDP hole punching.</summary>
    public string[] StunServers { get; set; } =
    [
        "stun.l.google.com:19302",
        "stun.cloudflare.com:3478",
    ];

    /// <summary>Local UDP port that STS2's built-in ENet host listens on.</summary>
    public int LocalEnetPort { get; set; } = 33771;

    /// <summary>Milliseconds to attempt direct UDP hole punching before falling back to WS relay.</summary>
    public int HolePunchTimeoutMs { get; set; } = 2500;

    /// <summary>When true, Host/Load/Join use Room Relay / Direct IP instead of Steam lobbies.</summary>
    public bool UseRoomRelay { get; set; } = true;

    /// <summary>Display name sent to the room host.</summary>
    public string PlayerName { get; set; } = Environment.UserName;

    /// <summary>Rooms and hosts played with in the past 7 days.</summary>
    public List<RecentRoomEntry> RecentRooms { get; set; } = [];

    public void RecordRecentRoom(string code, string hostName)
    {
        var normalized = code.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(normalized)) return;

        var cutoff = DateTime.UtcNow.AddDays(-7);
        RecentRooms.RemoveAll(r => r.LastSeenUtc < cutoff || string.Equals(r.Code, normalized, StringComparison.OrdinalIgnoreCase));
        RecentRooms.Insert(0, new RecentRoomEntry
        {
            Code = normalized,
            HostName = string.IsNullOrWhiteSpace(hostName) ? "Host" : hostName.Trim(),
            LastSeenUtc = DateTime.UtcNow,
        });
        if (RecentRooms.Count > 25) RecentRooms.RemoveRange(25, RecentRooms.Count - 25);
        Save();
    }

    public List<RecentRoomEntry> GetRecentRoomsLastWeek()
    {
        var cutoff = DateTime.UtcNow.AddDays(-7);
        return RecentRooms.Where(r => r.LastSeenUtc >= cutoff).OrderByDescending(r => r.LastSeenUtc).ToList();
    }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true,
    };

    public static string DefaultPath =>
        Path.Combine(Path.GetDirectoryName(typeof(ModConfig).Assembly.Location) ?? AppContext.BaseDirectory, "config.json");

    public static ModConfig Load(string? path = null)
    {
        path ??= DefaultPath;
        try
        {
            if (File.Exists(path))
            {
                var json = File.ReadAllText(path);
                var cfg = JsonSerializer.Deserialize<ModConfig>(json, JsonOptions);
                if (cfg is not null) return cfg;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Sts2RoomRelay] Failed to read config: {ex.Message}");
        }

        var defaults = new ModConfig();
        defaults.Save(path);
        return defaults;
    }

    public void Save(string? path = null)
    {
        path ??= DefaultPath;
        try
        {
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, JsonSerializer.Serialize(this, JsonOptions));
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Sts2RoomRelay] Failed to write config: {ex.Message}");
        }
    }
}

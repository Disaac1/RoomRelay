namespace RoomRelay.Client;

/// <summary>
/// Per-game configuration passed to the shared RoomRelay C# client.
/// Keeps the networking layer 100% engine-agnostic (Unity Mono, Unity IL2CPP, Godot C#).
/// </summary>
public sealed class RoomRelayOptions
{
    public string GameId { get; set; } = "";
    public string ServerBaseUrl { get; set; } = "https://room-relay.disaac1.workers.dev";
    public string[] StunServers { get; set; } = new[]
    {
        "stun.l.google.com:19302",
        "stun.cloudflare.com:3478",
    };
    public int LocalHostPort { get; set; } = 7777;
    public int HolePunchTimeoutMs { get; set; } = 2500;
    public string PeerId { get; set; } = "";
    public string PlayerName { get; set; } = "Player";
    public string PunchMagicPrefix { get; set; } = "RRLY_PUNCH_";
    public Action<string>? LogInfo { get; set; }
    public Action<string>? LogWarn { get; set; }
}

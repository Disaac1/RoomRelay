using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
#if USE_NEWTONSOFT
using Newtonsoft.Json;
#else
using System.Text.Json;
#endif

namespace RoomRelay.Client;

public sealed class CreateRoomResponse
{
    public string Code { get; set; } = "";
    public string Game { get; set; } = "";
    public string WsUrl { get; set; } = "";
    public int MaxPlayers { get; set; }
    public bool AllowRelay { get; set; }
}

public sealed class OpenLobbyRow
{
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Host { get; set; }
    public int Day { get; set; }
    public int Left { get; set; }
    public int Members { get; set; }
    public int Max { get; set; }
    public bool Lock { get; set; }
    public string? Lang { get; set; }
}

public sealed class OpenLobbiesResponse
{
    public List<OpenLobbyRow> Rows { get; set; } = new();
    public bool Capped { get; set; }
}

public sealed class RoomStatusResponse
{
    public bool Active { get; set; }
    public string Code { get; set; } = "";
    public string Game { get; set; } = "";
    public string? HostName { get; set; }
    public int Players { get; set; }
    public int MaxPlayers { get; set; }
    public bool AllowRelay { get; set; }
#if !USE_NEWTONSOFT
    public Dictionary<string, JsonElement>? Meta { get; set; }
#endif
}

public sealed class SignalingMessage
{
    public string Type { get; set; } = "";
    public string? Code { get; set; }
    public string? Role { get; set; }
    public int? Slot { get; set; }
    public int? FromSlot { get; set; }
    public int? ToSlot { get; set; }
    public string? PeerId { get; set; }
    public string? FromPeerId { get; set; }
    public string? Name { get; set; }
    public string? Endpoint { get; set; }
    public string? LocalEndpoint { get; set; }
    public string? Message { get; set; }
}

internal static class RelayJson
{
#if !USE_NEWTONSOFT
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };
#endif

    public static string Serialize(object value) =>
#if USE_NEWTONSOFT
        JsonConvert.SerializeObject(value);
#else
        JsonSerializer.Serialize(value, Options);
#endif

    public static T? Deserialize<T>(string json) =>
#if USE_NEWTONSOFT
        JsonConvert.DeserializeObject<T>(json);
#else
        JsonSerializer.Deserialize<T>(json, Options);
#endif
}

/// <summary>
/// Engine-agnostic WebSocket signaling + binary relay client for the shared room-relay v2 Worker.
/// Includes 25s keepalive pings and ReconnectAsync() for resilient long-lived sessions.
/// </summary>
public sealed class SignalingClient : IAsyncDisposable
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(10) };

    private ClientWebSocket? _ws;
    private CancellationTokenSource? _receiveCts;
    private Task? _receiveTask;
    private Task? _pingTask;
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private volatile bool _manualDisconnect;

    private string? _lastServerUrl;
    private string? _lastGameId;
    private string? _lastRoomCode;
    private bool _lastIsHost;
    private string? _lastPeerId;
    private string? _lastPlayerName;

    public string? RoomCode { get; private set; }
    public int AssignedSlot { get; private set; } = -1;
    public bool IsConnected => _ws?.State == WebSocketState.Open;

    public event Action<SignalingMessage>? JsonReceived;
    public event Action<byte, byte[]>? RelayPacketReceived;
    public event Action<string>? Disconnected;
    public event Action<string>? StatusChanged;

    public static async Task<CreateRoomResponse> CreateRoomAsync(
        string serverBaseUrl,
        string gameId,
        int maxPlayers = 8,
        CancellationToken ct = default,
        Dictionary<string, object>? meta = null)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        var payload = RelayJson.Serialize(new
        {
            maxPlayers,
            meta = meta ?? new Dictionary<string, object>(),
        });
        using var content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await Http.PostAsync($"{baseUrl}/api/v2/{gameId}/rooms", content, ct).ConfigureAwait(false);
        var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Room creation failed ({(int)response.StatusCode}): {text}");

        return RelayJson.Deserialize<CreateRoomResponse>(text)
            ?? throw new InvalidOperationException("Empty response creating room.");
    }

    public static async Task<RoomStatusResponse?> GetRoomStatusAsync(
        string serverBaseUrl,
        string gameId,
        string roomCode,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        var code = (roomCode ?? "").Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(code)) return null;
        using var response = await Http.GetAsync($"{baseUrl}/api/v2/{gameId}/rooms/{Uri.EscapeDataString(code)}", ct).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode) return null;
        var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
        return RelayJson.Deserialize<RoomStatusResponse>(text);
    }

    public static async Task<OpenLobbiesResponse> ListOpenLobbiesAsync(
        string serverBaseUrl,
        string gameId,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        using var response = await Http.GetAsync($"{baseUrl}/api/v2/{gameId}/lobbies", ct).ConfigureAwait(false);
        var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"Lobby list failed ({(int)response.StatusCode}): {text}");

        return RelayJson.Deserialize<OpenLobbiesResponse>(text) ?? new OpenLobbiesResponse();
    }

    public async Task ConnectAsync(
        string serverBaseUrl,
        string gameId,
        string roomCode,
        bool isHost,
        string peerId,
        string playerName,
        CancellationToken ct = default)
    {
        await DisconnectAsync().ConfigureAwait(false);

        var normalizedCode = roomCode.Trim().ToUpperInvariant();
        _lastServerUrl = serverBaseUrl;
        _lastGameId = gameId;
        _lastRoomCode = normalizedCode;
        _lastIsHost = isHost;
        _lastPeerId = peerId;
        _lastPlayerName = playerName;

        var baseUrl = serverBaseUrl.TrimEnd('/');
        var wsBase = baseUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? "wss://" + baseUrl.Substring(8)
            : baseUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                ? "ws://" + baseUrl.Substring(7)
                : baseUrl;

        var uri = new Uri(
            $"{wsBase}/ws/{gameId}/{normalizedCode}" +
            $"?role={(isHost ? "host" : "client")}" +
            $"&peerId={Uri.EscapeDataString(peerId)}" +
            $"&name={Uri.EscapeDataString(playerName)}");

        _manualDisconnect = false;
        _ws = new ClientWebSocket();
        await _ws.ConnectAsync(uri, ct).ConfigureAwait(false);

        RoomCode = normalizedCode;
        AssignedSlot = isHost ? 0 : -1;
        _receiveCts = new CancellationTokenSource();
        _receiveTask = Task.Run(() => ReceiveLoopAsync(_ws, _receiveCts.Token));
        _pingTask = Task.Run(() => PingLoopAsync(_receiveCts.Token));
        StatusChanged?.Invoke($"Connected to room {normalizedCode}");
    }

    public async Task ReconnectAsync(CancellationToken ct = default)
    {
        if (_lastServerUrl is null || _lastGameId is null || _lastRoomCode is null || _lastPeerId is null || _lastPlayerName is null)
            throw new InvalidOperationException("No previous signaling session to reconnect.");

        await ConnectAsync(_lastServerUrl, _lastGameId, _lastRoomCode, _lastIsHost, _lastPeerId, _lastPlayerName, ct).ConfigureAwait(false);
    }

    public Task SendSignalAsync(int toSlot, string endpoint, CancellationToken ct = default, string? localEndpoint = null)
    {
        var payload = localEndpoint is null
            ? (object)new { type = "signal", toSlot, endpoint }
            : new { type = "signal", toSlot, endpoint, localEndpoint };
        return SendJsonAsync(payload, ct);
    }

    public Task SendCloseRoomAsync(CancellationToken ct = default) =>
        SendJsonAsync(new { type = "close_room" }, ct);

    public Task SendModeReportAsync(bool isDirectP2P, CancellationToken ct = default) =>
        SendJsonAsync(new { type = "mode_report", mode = isDirectP2P ? "p2p" : "relay" }, ct);

    public Task SetOpenLobbyAsync(bool open, int day = 1, int left = 0, bool locked = false, string lang = "en", CancellationToken ct = default) =>
        SendJsonAsync(new { type = "set_open", open, day, left, @lock = locked, lang }, ct);

    public async Task SendJsonAsync(object payload, CancellationToken ct = default)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) return;

        var bytes = Encoding.UTF8.GetBytes(RelayJson.Serialize(payload));
        await _sendLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (ws.State == WebSocketState.Open)
                await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    public async Task SendRelayPacketAsync(byte targetSlot, byte[] payload, CancellationToken ct = default)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) return;
        if (payload.Length + 1 > 65536) return;

        var frame = new byte[payload.Length + 1];
        frame[0] = targetSlot;
        Buffer.BlockCopy(payload, 0, frame, 1, payload.Length);

        await _sendLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (ws.State == WebSocketState.Open)
                await ws.SendAsync(new ArraySegment<byte>(frame), WebSocketMessageType.Binary, true, ct).ConfigureAwait(false);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    private async Task PingLoopAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromSeconds(25), ct).ConfigureAwait(false);
                await SendJsonAsync(new { type = "ping" }, ct).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch { }
    }

    private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[65536];
        var reason = "Connection closed";

        try
        {
            using var ms = new MemoryStream();
            while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
            {
                ms.SetLength(0);
                WebSocketReceiveResult result;
                do
                {
                    result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct).ConfigureAwait(false);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        reason = result.CloseStatusDescription ?? "Closed by server";
                        return;
                    }
                    ms.Write(buffer, 0, result.Count);
                }
                while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Binary)
                {
                    var frame = ms.ToArray();
                    if (frame.Length >= 2)
                    {
                        var slot = frame[0];
                        var payload = new byte[frame.Length - 1];
                        Buffer.BlockCopy(frame, 1, payload, 0, payload.Length);
                        RelayPacketReceived?.Invoke(slot, payload);
                    }
                }
                else if (result.MessageType == WebSocketMessageType.Text)
                {
                    var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                    var msg = RelayJson.Deserialize<SignalingMessage>(json);
                    if (msg is null) continue;
                    if (msg.Type == "room_ready" && msg.Slot.HasValue)
                        AssignedSlot = msg.Slot.Value;
                    JsonReceived?.Invoke(msg);
                }
            }
        }
        catch (OperationCanceledException)
        {
            reason = "Disconnected";
        }
        catch (Exception ex)
        {
            reason = ex.Message;
        }
        finally
        {
            if (!_manualDisconnect)
                Disconnected?.Invoke(reason);
        }
    }

    public async Task DisconnectAsync()
    {
        _manualDisconnect = true;
        var cts = _receiveCts;
        _receiveCts = null;
        if (cts is not null)
        {
            try { cts.Cancel(); } catch { }
            cts.Dispose();
        }

        var ws = _ws;
        _ws = null;
        if (ws is not null)
        {
            try
            {
                if (ws.State == WebSocketState.Open)
                    await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None).ConfigureAwait(false);
            }
            catch { }
            ws.Dispose();
        }

        if (_receiveTask is not null)
        {
            try { await _receiveTask.ConfigureAwait(false); } catch { }
            _receiveTask = null;
        }

        if (_pingTask is not null)
        {
            try { await _pingTask.ConfigureAwait(false); } catch { }
            _pingTask = null;
        }

        RoomCode = null;
        AssignedSlot = -1;
    }

    public async ValueTask DisposeAsync()
    {
        await DisconnectAsync().ConfigureAwait(false);
        _sendLock.Dispose();
    }
}

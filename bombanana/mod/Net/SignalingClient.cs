using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace BombananaRoomRelay.Net;

public sealed record CreateRoomResponse(
    string Code,
    string Game,
    string WsUrl,
    int MaxPlayers,
    bool AllowRelay);

public sealed record OpenLobbyRow(
    string Code,
    string Name,
    string? Host,
    int Day,
    int Left,
    int Members,
    int Max,
    bool Lock,
    string? Lang);

public sealed record OpenLobbiesResponse(List<OpenLobbyRow> Rows, bool Capped);

public sealed record RoomStatusResponse(
    bool Active,
    string Code,
    string Game,
    string? HostName,
    int Players,
    int MaxPlayers,
    bool AllowRelay);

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

/// <summary>
/// WebSocket signaling + binary relay client for the shared room-relay v2 Cloudflare Worker.
/// </summary>
public sealed class SignalingClient : IAsyncDisposable
{
    public const string GameId = "bombanana";
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private ClientWebSocket? _ws;
    private CancellationTokenSource? _receiveCts;
    private Task? _receiveTask;
    private Task? _pingTask;
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private volatile bool _manualDisconnect;
    private string? _lastServerUrl;
    private string? _lastRoomCode;
    private bool _lastIsHost;
    private string? _lastPeerId;
    private string? _lastPlayerName;

    public string? RoomCode { get; private set; }
    public int AssignedSlot { get; private set; } = -1;
    public bool IsConnected => _ws?.State == WebSocketState.Open;

    public event Action<SignalingMessage>? JsonReceived;
    public event Action<byte, ReadOnlyMemory<byte>>? RelayPacketReceived;
    public event Action<string>? Disconnected;
    public event Action<string>? StatusChanged;

    public static async Task<CreateRoomResponse> CreateRoomAsync(
        string serverBaseUrl,
        int maxPlayers = 8,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        var body = new { maxPlayers, meta = new Dictionary<string, object>() };
        using var response = await Http.PostAsJsonAsync($"{baseUrl}/api/v2/{GameId}/rooms", body, JsonOptions, ct);
        if (!response.IsSuccessStatusCode)
        {
            var text = await response.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException($"Room creation failed ({(int)response.StatusCode}): {text}");
        }
        return (await response.Content.ReadFromJsonAsync<CreateRoomResponse>(JsonOptions, ct))
            ?? throw new InvalidOperationException("Empty response creating room.");
    }

    public async Task ConnectAsync(
        string serverBaseUrl,
        string roomCode,
        bool isHost,
        string peerId,
        string playerName,
        CancellationToken ct = default)
    {
        await DisconnectAsync();

        var normalizedCode = roomCode.Trim().ToUpperInvariant();
        _lastServerUrl = serverBaseUrl;
        _lastRoomCode = normalizedCode;
        _lastIsHost = isHost;
        _lastPeerId = peerId;
        _lastPlayerName = playerName;
        var baseUrl = serverBaseUrl.TrimEnd('/');
        var wsBase = baseUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? "wss://" + baseUrl[8..]
            : baseUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                ? "ws://" + baseUrl[7..]
                : baseUrl;

        var uri = new Uri(
            $"{wsBase}/ws/{GameId}/{normalizedCode}" +
            $"?role={(isHost ? "host" : "client")}" +
            $"&peerId={Uri.EscapeDataString(peerId)}" +
            $"&name={Uri.EscapeDataString(playerName)}");

        _manualDisconnect = false;
        _ws = new ClientWebSocket();
        await _ws.ConnectAsync(uri, ct);

        RoomCode = normalizedCode;
        AssignedSlot = isHost ? 0 : -1;
        _receiveCts = new CancellationTokenSource();
        _receiveTask = Task.Run(() => ReceiveLoopAsync(_ws, _receiveCts.Token));
        _pingTask = Task.Run(() => PingLoopAsync(_receiveCts.Token));
        StatusChanged?.Invoke($"Connected to room {normalizedCode}");
    }

    public async Task ReconnectAsync(CancellationToken ct = default)
    {
        if (_lastServerUrl is null || _lastRoomCode is null || _lastPeerId is null || _lastPlayerName is null)
            throw new InvalidOperationException("No previous signaling session to reconnect.");
        await ConnectAsync(_lastServerUrl, _lastRoomCode, _lastIsHost, _lastPeerId, _lastPlayerName, ct);
    }

    public static async Task<RoomStatusResponse?> GetRoomStatusAsync(
        string serverBaseUrl,
        string roomCode,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        var code = roomCode.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(code)) return null;
        using var response = await Http.GetAsync($"{baseUrl}/api/v2/{GameId}/rooms/{Uri.EscapeDataString(code)}", ct);
        if (!response.IsSuccessStatusCode) return null;
        return await response.Content.ReadFromJsonAsync<RoomStatusResponse>(JsonOptions, ct);
    }

    public static async Task<OpenLobbiesResponse> ListOpenLobbiesAsync(
        string serverBaseUrl,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        using var response = await Http.GetAsync($"{baseUrl}/api/v2/{GameId}/lobbies", ct);
        if (!response.IsSuccessStatusCode)
            return new OpenLobbiesResponse(new List<OpenLobbyRow>(), false);
        return (await response.Content.ReadFromJsonAsync<OpenLobbiesResponse>(JsonOptions, ct))
            ?? new OpenLobbiesResponse(new List<OpenLobbyRow>(), false);
    }

    public async Task SendSetOpenAsync(bool open, string lang = "en", CancellationToken ct = default)
    {
        await SendJsonAsync(new { type = "set_open", open, lang, lock_ = false }, ct);
    }

    public async Task SendCloseRoomAsync(CancellationToken ct = default)
    {
        await SendJsonAsync(new { type = "close_room" }, ct);
    }

    public async Task SendSignalAsync(int toSlot, string endpoint, CancellationToken ct = default, string? localEndpoint = null)
    {
        await SendJsonAsync(new { type = "signal", toSlot, endpoint, localEndpoint }, ct);
    }

    public async Task SendJsonAsync(object payload, CancellationToken ct = default)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) return;

        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, JsonOptions);
        await _sendLock.WaitAsync(ct);
        try
        {
            if (ws.State == WebSocketState.Open)
                await ws.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, ct);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    public async Task SendRelayPacketAsync(byte slot, ReadOnlyMemory<byte> payload, CancellationToken ct = default)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) return;

        var frame = new byte[1 + payload.Length];
        frame[0] = slot;
        payload.Span.CopyTo(frame.AsSpan(1));

        await _sendLock.WaitAsync(ct);
        try
        {
            if (ws.State == WebSocketState.Open)
                await ws.SendAsync(frame, WebSocketMessageType.Binary, endOfMessage: true, ct);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        using var ms = new MemoryStream();
        try
        {
            while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
            {
                ms.SetLength(0);
                WebSocketReceiveResult result;
                do
                {
                    result = await ws.ReceiveAsync(buffer, ct);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        var reason = result.CloseStatusDescription ?? "closed";
                        if (!_manualDisconnect) Disconnected?.Invoke(reason);
                        return;
                    }
                    ms.Write(buffer, 0, result.Count);
                } while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Text)
                {
                    var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                    var msg = JsonSerializer.Deserialize<SignalingMessage>(json, JsonOptions);
                    if (msg is null) continue;
                    if (msg.Type == "joined" && msg.Slot.HasValue)
                        AssignedSlot = msg.Slot.Value;
                    JsonReceived?.Invoke(msg);
                }
                else if (result.MessageType == WebSocketMessageType.Binary && ms.Length >= 2)
                {
                    var data = ms.ToArray();
                    RelayPacketReceived?.Invoke(data[0], data.AsMemory(1));
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            if (!_manualDisconnect) Disconnected?.Invoke(ex.Message);
        }
    }

    private async Task PingLoopAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromSeconds(25), ct);
                await SendJsonAsync(new { type = "ping" }, ct);
            }
        }
        catch (OperationCanceledException) { }
        catch { }
    }

    public async Task DisconnectAsync()
    {
        _manualDisconnect = true;
        _receiveCts?.Cancel();
        if (_ws is not null)
        {
            try
            {
                if (_ws.State == WebSocketState.Open)
                    await _ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
            }
            catch { }
            _ws.Dispose();
            _ws = null;
        }
        _receiveCts?.Dispose();
        _receiveCts = null;
        RoomCode = null;
        AssignedSlot = -1;
    }

    public async ValueTask DisposeAsync()
    {
        await DisconnectAsync();
        _sendLock.Dispose();
    }
}

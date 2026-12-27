using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Sts2RoomRelay.Net;

public sealed record CreateRoomResponse(
    string Code,
    string Game,
    string WsUrl,
    int MaxPlayers,
    bool AllowRelay);

public sealed record RoomStatusResponse(
    bool Active,
    string Code,
    string Game,
    string? HostName,
    int Players,
    int MaxPlayers,
    bool AllowRelay,
    Dictionary<string, System.Text.Json.JsonElement>? Meta = null);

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
    public string? Message { get; set; }
}

/// <summary>
/// WebSocket client for room creation, STUN endpoint signaling, and binary relay fallback
/// against the Cloudflare Worker + Durable Object server.
/// </summary>
public sealed class SignalingClient : IAsyncDisposable
{
    private const string GameId = "sts2";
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

    private string? _lastServerBaseUrl;
    private string? _lastRoomCode;
    private bool _lastIsHost;
    private string? _lastPeerId;
    private string? _lastPlayerName;
    private volatile bool _manualDisconnect;

    public string? RoomCode { get; private set; }
    public int AssignedSlot { get; private set; } = -1;
    public bool IsConnected => _ws?.State == WebSocketState.Open;

    public event Action<SignalingMessage>? JsonReceived;
    public event Action<byte, ReadOnlyMemory<byte>>? RelayPacketReceived;
    public event Action<string>? Disconnected;
    public event Action<string>? StatusChanged;

    public static async Task<bool> CheckHealthAsync(string serverBaseUrl, CancellationToken ct = default)
    {
        try
        {
            var baseUrl = serverBaseUrl.TrimEnd('/');
            using var res = await Http.GetAsync($"{baseUrl}/health", ct);
            return res.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    public static async Task<CreateRoomResponse> CreateRoomAsync(
        string serverBaseUrl,
        int maxPlayers = 4,
        string? gameVersion = null,
        CancellationToken ct = default)
    {
        var baseUrl = serverBaseUrl.TrimEnd('/');
        HttpResponseMessage response;
        try
        {
            var meta = string.IsNullOrWhiteSpace(gameVersion)
                ? new Dictionary<string, object>()
                : new Dictionary<string, object> { ["gameVersion"] = gameVersion };
            var body = new { maxPlayers, meta };
            response = await Http.PostAsJsonAsync($"{baseUrl}/api/v2/{GameId}/rooms", body, JsonOptions, ct);
        }
        catch (TaskCanceledException)
        {
            throw new InvalidOperationException("Relay server timed out — Direct IP still works.");
        }
        catch (HttpRequestException)
        {
            throw new InvalidOperationException("Relay server unreachable — Direct IP still works.");
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException(DescribeHttpStatus((int)response.StatusCode));
            }
            var result = await response.Content.ReadFromJsonAsync<CreateRoomResponse>(JsonOptions, ct);
            return result ?? throw new InvalidOperationException("Empty response from room server.");
        }
    }

    private static string DescribeHttpStatus(int statusCode) => statusCode switch
    {
        404 => "Room not found or host left.",
        403 => "Room is full.",
        409 => "Room already has a host.",
        429 => "Relay server busy — try again in a moment.",
        >= 500 => "Relay server error — Direct IP still works.",
        _ => $"Relay server returned HTTP {statusCode}.",
    };

    private static string DescribeConnectFailure(Exception ex)
    {
        var msg = ex.Message;
        if (msg.Contains("404")) return "Room not found or host left.";
        if (msg.Contains("403")) return "Room is full.";
        if (msg.Contains("409")) return "Room already has a host.";
        if (ex is TaskCanceledException) return "Connection timed out.";
        return "Could not reach relay server — Direct IP still works.";
    }

    public static async Task<RoomStatusResponse?> GetRoomStatusAsync(string serverBaseUrl, string code, CancellationToken ct = default)
    {
        try
        {
            var baseUrl = serverBaseUrl.TrimEnd('/');
            var normalized = Uri.EscapeDataString(code.Trim().ToUpperInvariant());
            return await Http.GetFromJsonAsync<RoomStatusResponse>($"{baseUrl}/api/v2/{GameId}/rooms/{normalized}", JsonOptions, ct);
        }
        catch
        {
            return null;
        }
    }

    public static async Task<List<OpenLobbyRow>> GetOpenLobbiesAsync(string serverBaseUrl, CancellationToken ct = default)
    {
        try
        {
            var baseUrl = serverBaseUrl.TrimEnd('/');
            var res = await Http.GetFromJsonAsync<OpenLobbiesResponse>($"{baseUrl}/api/v2/{GameId}/lobbies", JsonOptions, ct);
            return res?.Rows ?? [];
        }
        catch
        {
            return [];
        }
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

        _lastServerBaseUrl = serverBaseUrl;
        _lastRoomCode = roomCode.Trim().ToUpperInvariant();
        _lastIsHost = isHost;
        _lastPeerId = peerId;
        _lastPlayerName = playerName;
        _manualDisconnect = false;

        await OpenWebSocketAsync(ct);
    }

    private async Task OpenWebSocketAsync(CancellationToken ct)
    {
        var baseUrl = _lastServerBaseUrl!.TrimEnd('/');
        var wsBase = baseUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? "wss://" + baseUrl["https://".Length..]
            : baseUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                ? "ws://" + baseUrl["http://".Length..]
                : baseUrl;

        var code = _lastRoomCode!;
        var role = _lastIsHost ? "host" : "client";
        var uri = new Uri(
            $"{wsBase}/ws/{GameId}/{Uri.EscapeDataString(code)}?role={role}&peerId={Uri.EscapeDataString(_lastPeerId!)}&name={Uri.EscapeDataString(_lastPlayerName!)}");

        _ws?.Dispose();
        _ws = new ClientWebSocket();
        _ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        try
        {
            await _ws.ConnectAsync(uri, ct);
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException(DescribeConnectFailure(ex), ex);
        }

        RoomCode = code;
        _receiveCts?.Cancel();
        _receiveCts?.Dispose();
        _receiveCts = new CancellationTokenSource();
        var token = _receiveCts.Token;
        _receiveTask = Task.Run(() => ReceiveLoopAsync(_ws, token));
        _pingTask = Task.Run(() => KeepAlivePingLoopAsync(token));
    }

    private async Task KeepAlivePingLoopAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromSeconds(25), ct);
                if (_ws?.State == WebSocketState.Open)
                {
                    await SendJsonAsync(new { type = "ping" }, ct);
                }
            }
        }
        catch (OperationCanceledException) { }
        catch { }
    }

    public Task SendSignalAsync(int toSlot, string endpoint, CancellationToken ct = default) =>
        SendJsonAsync(new { type = "signal", toSlot, endpoint }, ct);

    public Task SendRelayEnableAsync(int toSlot, CancellationToken ct = default) =>
        SendJsonAsync(new { type = "relay_enable", toSlot }, ct);

    public Task SendSetOpenAsync(bool open, string lang = "en", bool locked = false, CancellationToken ct = default) =>
        SendJsonAsync(new { type = "set_open", open, day = 1, left = 0, @lock = locked, lang }, ct);

    public async Task SendJsonAsync(object payload, CancellationToken ct = default)
    {
        if (_ws?.State != WebSocketState.Open) return;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, JsonOptions);
        await _sendLock.WaitAsync(ct);
        try
        {
            await _ws.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, ct);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    /// <summary>
    /// Sends a raw ENet/UDP datagram through the WebSocket relay with a 1-byte slot header.
    /// Clients pass slot = 0; hosts pass the target client's slot (1..254).
    /// </summary>
    public async Task SendRelayPacketAsync(byte slot, ReadOnlyMemory<byte> payload, CancellationToken ct = default)
    {
        if (_ws?.State != WebSocketState.Open) return;
        var framed = new byte[payload.Length + 1];
        framed[0] = slot;
        payload.Span.CopyTo(framed.AsSpan(1));

        await _sendLock.WaitAsync(ct);
        try
        {
            await _ws.SendAsync(framed, WebSocketMessageType.Binary, endOfMessage: true, ct);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[16_384];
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
                        Disconnected?.Invoke(result.CloseStatusDescription ?? "Closed");
                        return;
                    }
                    ms.Write(buffer, 0, result.Count);
                } while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Binary)
                {
                    var len = (int)ms.Length;
                    if (len < 2) continue;
                    var raw = ms.ToArray();
                    RelayPacketReceived?.Invoke(raw[0], raw.AsMemory(1));
                }
                else if (result.MessageType == WebSocketMessageType.Text)
                {
                    var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                    var msg = JsonSerializer.Deserialize<SignalingMessage>(json, JsonOptions);
                    if (msg is null) continue;
                    if (msg.Type == "room_ready" && msg.Slot.HasValue)
                    {
                        AssignedSlot = msg.Slot.Value;
                    }
                    JsonReceived?.Invoke(msg);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Normal shutdown.
        }
        catch (Exception ex)
        {
            if (!_manualDisconnect && !string.IsNullOrEmpty(_lastRoomCode))
            {
                _ = Task.Run(() => TryReconnectAsync());
                return;
            }
            Disconnected?.Invoke(ex.Message);
        }
    }

    private async Task TryReconnectAsync()
    {
        for (var attempt = 1; attempt <= 5 && !_manualDisconnect; attempt++)
        {
            var delaySec = Math.Min(8, attempt * 2);
            StatusChanged?.Invoke($"Connection lost — reconnecting ({attempt}/5)...");
            await Task.Delay(TimeSpan.FromSeconds(delaySec));
            if (_manualDisconnect) return;
            try
            {
                await OpenWebSocketAsync(CancellationToken.None);
                StatusChanged?.Invoke($"Reconnected to room {_lastRoomCode}");
                return;
            }
            catch
            {
                // Keep retrying until exhausted.
            }
        }
        Disconnected?.Invoke("Relay connection lost.");
    }

    public async Task DisconnectAsync()
    {
        _manualDisconnect = true;
        _receiveCts?.Cancel();
        if (_ws is { State: WebSocketState.Open or WebSocketState.CloseReceived })
        {
            try
            {
                await _ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
            }
            catch
            {
                // Ignore close failures on already-broken sockets.
            }
        }

        if (_receiveTask is not null)
        {
            try { await _receiveTask; } catch { }
            _receiveTask = null;
        }
        if (_pingTask is not null)
        {
            try { await _pingTask; } catch { }
            _pingTask = null;
        }

        _ws?.Dispose();
        _ws = null;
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

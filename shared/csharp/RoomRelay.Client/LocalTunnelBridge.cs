using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;

namespace RoomRelay.Client;

public enum TunnelMode
{
    Disconnected,
    DirectP2P,
    WebSocketRelay,
}

/// <summary>
/// Engine-agnostic local UDP tunnel bridge supporting direct UDP hole-punching
/// with WebSocket binary relay fallback, peer_left P2P preservation, and infinite
/// capped exponential backoff reconnect (1s -> 15s) per docs/BEST_PRACTICES.md.
/// </summary>
public sealed class LocalTunnelBridge : IAsyncDisposable
{
    private readonly SignalingClient _signaling;
    private readonly RoomRelayOptions _options;
    private readonly CancellationTokenSource _cts = new();
    private readonly ConcurrentDictionary<byte, PeerBridge> _hostPeers = new();

    private UdpClient? _clientLocalProxy;
    private IPEndPoint? _clientGameSourceEp;
    private UdpClient? _clientWanSocket;
    private IPEndPoint? _clientPublicEp;
    private IPEndPoint? _clientRemoteWanEp;

    private volatile bool _disposing;
    private int _reconnecting;

    public TunnelMode Mode { get; private set; } = TunnelMode.Disconnected;
    public int ClientLocalPort => (_clientLocalProxy?.Client.LocalEndPoint as IPEndPoint)?.Port ?? 0;
    public string? ActiveRoomCode { get; private set; }
    public bool IsHost { get; private set; }
    public bool IsPublicLobby { get; set; }

    public event Action<string>? StatusChanged;
    public event Action<string>? PeerLeft;
    public event Action<string>? PeerNameSynced;
    public event Action? HostLeft;

    public LocalTunnelBridge(SignalingClient signaling, RoomRelayOptions options)
    {
        _signaling = signaling;
        _options = options;
        _signaling.RelayPacketReceived += OnRelayPacketReceived;
        _signaling.Disconnected += OnSignalingDisconnected;
        _signaling.StatusChanged += s => StatusChanged?.Invoke(s);
    }

    public static int NextBackoffSeconds(int currentSeconds) => Math.Min(currentSeconds * 2, 15);

    public async Task<string> StartHostSessionAsync(int maxPlayers = 8, CancellationToken ct = default, Dictionary<string, object>? meta = null)
    {
        var room = await SignalingClient.CreateRoomAsync(_options.ServerBaseUrl, _options.GameId, maxPlayers, ct, meta).ConfigureAwait(false);
        await _signaling.ConnectAsync(_options.ServerBaseUrl, _options.GameId, room.Code, isHost: true, "host", _options.PlayerName, ct).ConfigureAwait(false);
        _signaling.JsonReceived += OnHostSignalingMessage;
        ActiveRoomCode = room.Code;
        IsHost = true;
        Mode = TunnelMode.WebSocketRelay;
        StatusChanged?.Invoke($"Hosting {room.Code}");
        return room.Code;
    }

    public async Task SetLobbyOpenAsync(bool open, CancellationToken ct = default)
    {
        IsPublicLobby = open;
        await _signaling.SetOpenLobbyAsync(open, ct: ct).ConfigureAwait(false);
        StatusChanged?.Invoke(open ? "Lobby is now Public" : "Lobby is now Private (code only)");
    }

    public async Task<int> StartClientSessionAsync(string roomCode, CancellationToken ct = default)
    {
        var code = roomCode.Trim().ToUpperInvariant();
        _clientLocalProxy = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        _clientWanSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));

        var publicEp = await StunClient.DiscoverPublicEndPointAsync(_clientWanSocket, _options.StunServers, ct: ct).ConfigureAwait(false);
        _clientPublicEp = publicEp;
        _options.LogInfo?.Invoke(publicEp is not null
            ? $"Client STUN discovered {publicEp}"
            : "Client STUN failed (using relay fallback if allowed)");

        await _signaling.ConnectAsync(_options.ServerBaseUrl, _options.GameId, code, isHost: false, _options.PeerId, _options.PlayerName, ct).ConfigureAwait(false);
        _signaling.JsonReceived += OnClientSignalingMessage;

        var localPort = ((IPEndPoint)_clientWanSocket.Client.LocalEndPoint!).Port;
        var localEp = $"127.0.0.1:{localPort}";
        await _signaling.SendSignalAsync(0, publicEp?.ToString() ?? localEp, ct, localEndpoint: localEp).ConfigureAwait(false);

        ActiveRoomCode = code;
        IsHost = false;
        Mode = TunnelMode.WebSocketRelay;
        StatusChanged?.Invoke($"Joined {code} (negotiating P2P/relay)");
        _ = Task.Run(() => ClientLocalToRemoteLoopAsync(_cts.Token));
        return ClientLocalPort;
    }

    private async void OnHostSignalingMessage(SignalingMessage msg)
    {
        try
        {
            if (msg.Type == "peer_joined" && msg.Slot is > 0 and <= 254)
            {
                var slot = (byte)msg.Slot.Value;
                var peer = new PeerBridge(slot, _options.LocalHostPort);
                _hostPeers[slot] = peer;

                if (!string.IsNullOrWhiteSpace(msg.Name))
                {
                    StatusChanged?.Invoke($"{msg.Name} joined (negotiating P2P/relay)");
                    PeerNameSynced?.Invoke(msg.Name!);
                }

                var publicEp = await StunClient.DiscoverPublicEndPointAsync(peer.WanSocket, _options.StunServers, ct: _cts.Token).ConfigureAwait(false);
                peer.PublicWanEp = publicEp;
                var localPort = ((IPEndPoint)peer.WanSocket.Client.LocalEndPoint!).Port;
                var localEp = $"127.0.0.1:{localPort}";
                await _signaling.SendSignalAsync(slot, publicEp?.ToString() ?? localEp, _cts.Token, localEndpoint: localEp).ConfigureAwait(false);

                _ = Task.Run(() => HostLocalToRemoteLoopAsync(peer, _cts.Token));
            }
            else if (msg.Type == "signal" && msg.FromSlot is > 0 and <= 254 && !string.IsNullOrWhiteSpace(msg.Endpoint))
            {
                var slot = (byte)msg.FromSlot.Value;
                if (_hostPeers.TryGetValue(slot, out var peer) && StunClient.TryParseIpEndPoint(msg.Endpoint!, out var remoteEp))
                {
                    var targetEp = remoteEp;
                    if (peer.PublicWanEp is not null &&
                        peer.PublicWanEp.Address.Equals(remoteEp.Address) &&
                        !string.IsNullOrWhiteSpace(msg.LocalEndpoint) &&
                        StunClient.TryParseIpEndPoint(msg.LocalEndpoint!, out var localRemoteEp))
                    {
                        targetEp = localRemoteEp;
                        _options.LogInfo?.Invoke($"Host same-IP detected for slot {slot}, trying local endpoint {targetEp}");
                    }

                    peer.RemoteWanEp = targetEp;
                    var result = await UdpHolePuncher.TryPunchAsync(peer.WanSocket, targetEp, _options.HolePunchTimeoutMs, _options.PunchMagicPrefix, _cts.Token).ConfigureAwait(false);
                    _options.LogInfo?.Invoke($"Host punch slot {slot} -> {targetEp}: {result}");
                    if (result.Succeeded)
                    {
                        peer.DirectP2P = true;
                        Mode = TunnelMode.DirectP2P;
                        StatusChanged?.Invoke($"Direct P2P established (slot {slot})");
                        _ = Task.Run(() => HostRemoteToLocalLoopAsync(peer, _cts.Token));
                    }
                    try { await _signaling.SendModeReportAsync(result.Succeeded, _cts.Token).ConfigureAwait(false); } catch { }
                }
            }
            else if (msg.Type == "peer_left" && msg.Slot is > 0 and <= 254)
            {
                var slot = (byte)msg.Slot.Value;
                if (_hostPeers.TryGetValue(slot, out var existing) && existing.DirectP2P)
                {
                    // Keep the live Direct P2P UDP tunnel open if only the signaling WebSocket dropped.
                    _options.LogInfo?.Invoke($"Signaling peer_left for Direct P2P slot {slot} ({msg.PeerId}); keeping UDP tunnel alive.");
                }
                else if (_hostPeers.TryRemove(slot, out var removed))
                {
                    removed.Dispose();
                }
                if (!string.IsNullOrWhiteSpace(msg.PeerId))
                    PeerLeft?.Invoke(msg.PeerId!);
            }
        }
        catch (Exception ex)
        {
            _options.LogWarn?.Invoke($"OnHostSignalingMessage error: {ex.Message}");
        }
    }

    private async void OnClientSignalingMessage(SignalingMessage msg)
    {
        try
        {
            if (msg.Type == "signal" && msg.FromSlot == 0 && !string.IsNullOrWhiteSpace(msg.Endpoint) && _clientWanSocket is not null)
            {
                if (StunClient.TryParseIpEndPoint(msg.Endpoint!, out var hostEp))
                {
                    var targetEp = hostEp;
                    if (_clientPublicEp is not null &&
                        _clientPublicEp.Address.Equals(hostEp.Address) &&
                        !string.IsNullOrWhiteSpace(msg.LocalEndpoint) &&
                        StunClient.TryParseIpEndPoint(msg.LocalEndpoint!, out var localHostEp))
                    {
                        targetEp = localHostEp;
                        _options.LogInfo?.Invoke($"Client same-IP detected, trying local endpoint {targetEp}");
                    }

                    _clientRemoteWanEp = targetEp;
                    var result = await UdpHolePuncher.TryPunchAsync(_clientWanSocket, targetEp, _options.HolePunchTimeoutMs, _options.PunchMagicPrefix, _cts.Token).ConfigureAwait(false);
                    _options.LogInfo?.Invoke($"Client punch host {targetEp}: {result}");
                    if (result.Succeeded)
                    {
                        Mode = TunnelMode.DirectP2P;
                        StatusChanged?.Invoke($"Direct P2P connected to {ActiveRoomCode}");
                        _ = Task.Run(() => ClientRemoteToLocalLoopAsync(_cts.Token));
                    }
                }
            }
            else if (msg.Type == "host_left")
            {
                StatusChanged?.Invoke("Host left the room");
                HostLeft?.Invoke();
            }
            else if (msg.Type == "host_reconnecting")
            {
                StatusChanged?.Invoke("Host reconnecting...");
            }
        }
        catch (Exception ex)
        {
            _options.LogWarn?.Invoke($"OnClientSignalingMessage error: {ex.Message}");
        }
    }

    private void OnRelayPacketReceived(byte slot, byte[] payload)
    {
        try
        {
            if (IsHost)
            {
                if (!_hostPeers.TryGetValue(slot, out var peer))
                {
                    peer = new PeerBridge(slot, _options.LocalHostPort);
                    _hostPeers[slot] = peer;
                    _ = Task.Run(() => HostLocalToRemoteLoopAsync(peer, _cts.Token));
                }
                peer.LocalSocket.Send(payload, payload.Length, peer.LocalHostEp);
            }
            else if (_clientLocalProxy is not null && _clientGameSourceEp is not null)
            {
                _clientLocalProxy.Send(payload, payload.Length, _clientGameSourceEp);
            }
        }
        catch (Exception ex)
        {
            _options.LogWarn?.Invoke($"OnRelayPacketReceived error: {ex.Message}");
        }
    }

    private async Task HostLocalToRemoteLoopAsync(PeerBridge peer, CancellationToken ct)
    {
        var logged = false;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var packet = await peer.LocalSocket.ReceiveAsync().ConfigureAwait(false);
                if (!logged)
                {
                    logged = true;
                    _options.LogInfo?.Invoke($"Host forwarded first local->remote packet slot={peer.Slot} bytes={packet.Buffer.Length} direct={peer.DirectP2P}");
                }
                if (peer.DirectP2P && peer.RemoteWanEp is not null)
                    await peer.WanSocket.SendAsync(packet.Buffer, packet.Buffer.Length, peer.RemoteWanEp).ConfigureAwait(false);
                else
                    await _signaling.SendRelayPacketAsync(peer.Slot, packet.Buffer, ct).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch (Exception ex) { _options.LogWarn?.Invoke($"HostLocalToRemoteLoopAsync error: {ex.Message}"); }
    }

    private async Task HostRemoteToLocalLoopAsync(PeerBridge peer, CancellationToken ct)
    {
        var logged = false;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var packet = await peer.WanSocket.ReceiveAsync().ConfigureAwait(false);
                if (UdpHolePuncher.IsControlPacket(packet.Buffer, _options.PunchMagicPrefix)) continue;
                if (!logged)
                {
                    logged = true;
                    _options.LogInfo?.Invoke($"Host forwarded first remote->local packet slot={peer.Slot} bytes={packet.Buffer.Length} -> {peer.LocalHostEp}");
                }
                await peer.LocalSocket.SendAsync(packet.Buffer, packet.Buffer.Length, peer.LocalHostEp).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch (Exception ex) { _options.LogWarn?.Invoke($"HostRemoteToLocalLoopAsync error: {ex.Message}"); }
    }

    private async Task ClientLocalToRemoteLoopAsync(CancellationToken ct)
    {
        if (_clientLocalProxy is null) return;
        var logged = false;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var packet = await _clientLocalProxy.ReceiveAsync().ConfigureAwait(false);
                _clientGameSourceEp = packet.RemoteEndPoint;
                if (!logged)
                {
                    logged = true;
                    _options.LogInfo?.Invoke($"Client forwarded first local->remote packet bytes={packet.Buffer.Length} mode={Mode} remote={_clientRemoteWanEp}");
                }
                if (Mode == TunnelMode.DirectP2P && _clientWanSocket is not null && _clientRemoteWanEp is not null)
                    await _clientWanSocket.SendAsync(packet.Buffer, packet.Buffer.Length, _clientRemoteWanEp).ConfigureAwait(false);
                else
                    await _signaling.SendRelayPacketAsync(0, packet.Buffer, ct).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch (Exception ex) { _options.LogWarn?.Invoke($"ClientLocalToRemoteLoopAsync error: {ex.Message}"); }
    }

    private async Task ClientRemoteToLocalLoopAsync(CancellationToken ct)
    {
        if (_clientWanSocket is null || _clientLocalProxy is null) return;
        var logged = false;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var packet = await _clientWanSocket.ReceiveAsync().ConfigureAwait(false);
                if (UdpHolePuncher.IsControlPacket(packet.Buffer, _options.PunchMagicPrefix)) continue;
                if (!logged)
                {
                    logged = true;
                    _options.LogInfo?.Invoke($"Client forwarded first remote->local packet bytes={packet.Buffer.Length} -> {_clientGameSourceEp}");
                }
                if (_clientGameSourceEp is not null)
                    await _clientLocalProxy.SendAsync(packet.Buffer, packet.Buffer.Length, _clientGameSourceEp).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch (Exception ex) { _options.LogWarn?.Invoke($"ClientRemoteToLocalLoopAsync error: {ex.Message}"); }
    }

    private void OnSignalingDisconnected(string reason)
    {
        if (_disposing || _cts.IsCancellationRequested || string.IsNullOrEmpty(ActiveRoomCode))
            return;

        if (Interlocked.CompareExchange(ref _reconnecting, 1, 0) != 0)
            return;

        _options.LogWarn?.Invoke($"Signaling disconnected ({reason}); scheduling reconnect (mode={Mode})...");
        StatusChanged?.Invoke(Mode == TunnelMode.DirectP2P ? "Direct P2P (reconnecting signaling...)" : "Reconnecting relay...");
        _ = Task.Run(() => ReconnectLoopAsync(_cts.Token));
    }

    private async Task ReconnectLoopAsync(CancellationToken ct)
    {
        var delaySec = 1;
        try
        {
            while (!ct.IsCancellationRequested && !_disposing)
            {
                try
                {
                    await Task.Delay(TimeSpan.FromSeconds(delaySec), ct).ConfigureAwait(false);
                    await _signaling.ReconnectAsync(ct).ConfigureAwait(false);

                    if (IsHost && IsPublicLobby)
                    {
                        try { await _signaling.SetOpenLobbyAsync(open: true, ct: ct).ConfigureAwait(false); }
                        catch (Exception ex) { _options.LogWarn?.Invoke($"Re-publish public lobby failed: {ex.Message}"); }
                    }

                    _options.LogInfo?.Invoke($"Signaling reconnected (room={ActiveRoomCode}, host={IsHost}, mode={Mode}).");
                    StatusChanged?.Invoke(Mode == TunnelMode.DirectP2P
                        ? $"Direct P2P ({ActiveRoomCode})"
                        : $"Connected to {ActiveRoomCode}");
                    return;
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (Exception ex)
                {
                    delaySec = NextBackoffSeconds(delaySec);
                    _options.LogWarn?.Invoke($"Signaling reconnect attempt failed: {ex.Message} (retrying in {delaySec}s)");
                }
            }
        }
        finally
        {
            Interlocked.Exchange(ref _reconnecting, 0);
        }
    }

    public async ValueTask DisposeAsync()
    {
        _disposing = true;
        _cts.Cancel();
        if (IsHost)
        {
            try { await _signaling.SendCloseRoomAsync().ConfigureAwait(false); } catch { }
        }
        _signaling.JsonReceived -= OnHostSignalingMessage;
        _signaling.JsonReceived -= OnClientSignalingMessage;
        _signaling.RelayPacketReceived -= OnRelayPacketReceived;
        _signaling.Disconnected -= OnSignalingDisconnected;

        foreach (var peer in _hostPeers.Values) peer.Dispose();
        _hostPeers.Clear();
        _clientLocalProxy?.Dispose();
        _clientWanSocket?.Dispose();
        await _signaling.DisconnectAsync().ConfigureAwait(false);
        _cts.Dispose();
        Mode = TunnelMode.Disconnected;
        ActiveRoomCode = null;
    }

    private sealed class PeerBridge : IDisposable
    {
        public byte Slot { get; }
        public UdpClient LocalSocket { get; } = new(new IPEndPoint(IPAddress.Loopback, 0));
        public UdpClient WanSocket { get; } = new(new IPEndPoint(IPAddress.Any, 0));
        public IPEndPoint LocalHostEp { get; }
        public IPEndPoint? PublicWanEp { get; set; }
        public IPEndPoint? RemoteWanEp { get; set; }
        public bool DirectP2P { get; set; }

        public PeerBridge(byte slot, int localHostPort)
        {
            Slot = slot;
            LocalHostEp = new IPEndPoint(IPAddress.Loopback, localHostPort);
        }

        public void Dispose()
        {
            LocalSocket.Dispose();
            WanSocket.Dispose();
        }
    }
}

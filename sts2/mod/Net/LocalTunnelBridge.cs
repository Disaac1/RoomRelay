using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;

namespace Sts2RoomRelay.Net;

public enum TunnelMode
{
    Disconnected,
    DirectP2P,
    WebSocketRelay,
}

/// <summary>
/// Bridges STS2's built-in ENet transport on 127.0.0.1 to either a direct UDP hole-punched peer
/// or the Cloudflare WebSocket relay fallback.
/// </summary>
public sealed class LocalTunnelBridge : IAsyncDisposable
{
    private readonly SignalingClient _signaling;
    private readonly ModConfig _config;
    private readonly CancellationTokenSource _cts = new();

    // Host mode: one local UDP socket per remote client slot (1..254) talking to local ENet host.
    private readonly ConcurrentDictionary<byte, PeerBridge> _hostPeers = new();

    // Client mode: single local UDP proxy port that STS2's ENet client connects to.
    private UdpClient? _clientLocalProxy;
    private IPEndPoint? _clientEnetSourceEp;
    private UdpClient? _clientWanSocket;
    private IPEndPoint? _clientPublicEp;
    private IPEndPoint? _clientRemoteWanEp;

    public TunnelMode Mode { get; private set; } = TunnelMode.Disconnected;
    public int ClientLocalPort => (_clientLocalProxy?.Client.LocalEndPoint as IPEndPoint)?.Port ?? 0;

    public event Action<string>? StatusChanged;
    public event Action<string>? PeerNameSynced;

    public LocalTunnelBridge(SignalingClient signaling, ModConfig config)
    {
        _signaling = signaling;
        _config = config;
        _signaling.RelayPacketReceived += OnRelayPacketReceived;
        _signaling.Reconnected += OnSignalingReconnected;
        _signaling.StatusChanged += s => StatusChanged?.Invoke(s);
    }

    public bool IsPublicLobby { get; private set; }
    private bool _isHost;

    public async Task<string> StartHostSessionAsync(string? gameVersion = null, CancellationToken ct = default)
    {
        var room = await SignalingClient.CreateRoomAsync(_config.RelayServerUrl, maxPlayers: 4, gameVersion: gameVersion, ct: ct);
        await _signaling.ConnectAsync(_config.RelayServerUrl, room.Code, isHost: true, "host", _config.PlayerName, ct);

        _signaling.JsonReceived += OnHostSignalingMessage;
        _isHost = true;
        Mode = TunnelMode.WebSocketRelay; // Per-peer upgrades to DirectP2P when hole punch succeeds.
        IsPublicLobby = false;
        StatusChanged?.Invoke($"Hosting room {room.Code}");
        return room.Code;
    }

    public async Task SetLobbyOpenAsync(bool open, CancellationToken ct = default)
    {
        IsPublicLobby = open;
        await _signaling.SendSetOpenAsync(open, ct: ct);
        StatusChanged?.Invoke(open ? "Lobby is now Public" : "Lobby is now Private (code only)");
    }

    public async Task<int> StartClientSessionAsync(string roomCode, CancellationToken ct = default)
    {
        _clientLocalProxy = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        _clientWanSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));

        var publicEp = await StunClient.DiscoverPublicEndPointAsync(_clientWanSocket, _config.StunServers, ct: ct);
        _clientPublicEp = publicEp;
        ModEntry.Log(publicEp is not null
            ? $"Client STUN discovered public endpoint {publicEp}"
            : "Client STUN failed (no public endpoint returned)");

        var peerId = Guid.NewGuid().ToString("N")[..12];
        await _signaling.ConnectAsync(_config.RelayServerUrl, roomCode, isHost: false, peerId, _config.PlayerName, ct);
        _signaling.JsonReceived += OnClientSignalingMessage;

        if (publicEp is not null)
        {
            await _signaling.SendSignalAsync(0, publicEp.ToString(), ct);
        }

        // Default to relay until direct P2P hole punch succeeds.
        Mode = TunnelMode.WebSocketRelay;
        StatusChanged?.Invoke($"Joined room {roomCode.ToUpperInvariant()} (negotiating P2P / relay)");

        _ = Task.Run(() => ClientLocalToRemoteLoopAsync(_cts.Token));
        return ClientLocalPort;
    }

    private async void OnHostSignalingMessage(SignalingMessage msg)
    {
        if (msg.Type == "peer_joined" && msg.Slot is > 0 and <= 254)
        {
            var slot = (byte)msg.Slot.Value;
            var peer = new PeerBridge(slot, _config.LocalEnetPort);
            _hostPeers[slot] = peer;

            if (!string.IsNullOrWhiteSpace(msg.Name))
            {
                PeerNameSynced?.Invoke(msg.Name);
                StatusChanged?.Invoke($"{msg.Name} joined room (negotiating P2P / relay)");
            }

            var publicEp = await StunClient.DiscoverPublicEndPointAsync(peer.WanSocket, _config.StunServers, ct: _cts.Token);
            peer.PublicWanEp = publicEp;
            ModEntry.Log(publicEp is not null
                ? $"Host STUN for peer {slot} discovered {publicEp}"
                : $"Host STUN for peer {slot} failed (no public endpoint returned)");
            if (publicEp is not null)
            {
                await _signaling.SendSignalAsync(slot, publicEp.ToString(), _cts.Token);
            }

            _ = Task.Run(() => HostLocalToRemoteLoopAsync(peer, _cts.Token));
        }
        else if (msg.Type == "signal" && msg.FromSlot is > 0 and <= 254 && !string.IsNullOrEmpty(msg.Endpoint))
        {
            var slot = (byte)msg.FromSlot.Value;
            if (!_hostPeers.TryGetValue(slot, out var peer)) return;
            if (!IPEndPoint.TryParse(msg.Endpoint, out var remoteEp)) return;

            var sameIp = peer.PublicWanEp is not null && peer.PublicWanEp.Address.Equals(remoteEp.Address);
            ModEntry.Log($"Host punching peer {slot}: local={peer.PublicWanEp?.ToString() ?? "unknown"} -> remote={remoteEp}" +
                         (sameIp ? " (same public IP — NAT hairpinning required)" : ""));

            var punch = await UdpHolePuncher.TryPunchAsync(peer.WanSocket, remoteEp, _config.HolePunchTimeoutMs, _cts.Token);
            ModEntry.Log($"Host punch result for peer {slot}: {punch}");
            if (punch.Succeeded)
            {
                peer.RemoteWanEp = remoteEp;
                peer.UseDirectP2P = true;
                StatusChanged?.Invoke($"Peer {slot} connected via direct P2P");
                _ = Task.Run(() => HostWanToLocalLoopAsync(peer, _cts.Token));
            }
            else
            {
                peer.UseDirectP2P = false;
                await _signaling.SendRelayEnableAsync(slot, _cts.Token);
                StatusChanged?.Invoke($"Peer {slot} fell back to WebSocket relay");
            }
        }
        else if (msg.Type == "peer_left" && msg.Slot is > 0 and <= 254)
        {
            var slot = (byte)msg.Slot.Value;
            if (_hostPeers.TryGetValue(slot, out var existing) && existing.UseDirectP2P)
            {
                StatusChanged?.Invoke($"Signaling blip for peer {slot} (keeping P2P alive)");
            }
            else if (_hostPeers.TryRemove(slot, out var peer))
            {
                peer.Dispose();
                StatusChanged?.Invoke($"Peer {slot} disconnected");
            }
        }
    }

    private async void OnClientSignalingMessage(SignalingMessage msg)
    {
        if (msg.Type == "signal" && !string.IsNullOrEmpty(msg.Endpoint) && _clientWanSocket is not null)
        {
            if (!IPEndPoint.TryParse(msg.Endpoint, out var remoteEp)) return;
            var sameIp = _clientPublicEp is not null && _clientPublicEp.Address.Equals(remoteEp.Address);
            ModEntry.Log($"Client punching host: local={_clientPublicEp?.ToString() ?? "unknown"} -> remote={remoteEp}" +
                         (sameIp ? " (same public IP — NAT hairpinning required)" : ""));

            var punch = await UdpHolePuncher.TryPunchAsync(_clientWanSocket, remoteEp, _config.HolePunchTimeoutMs, _cts.Token);
            ModEntry.Log($"Client punch result: {punch}");
            if (punch.Succeeded)
            {
                _clientRemoteWanEp = remoteEp;
                Mode = TunnelMode.DirectP2P;
                StatusChanged?.Invoke("Connected via direct P2P");
                _ = Task.Run(() => ClientWanToLocalLoopAsync(_cts.Token));
            }
            else
            {
                Mode = TunnelMode.WebSocketRelay;
                StatusChanged?.Invoke("Direct P2P failed — using WebSocket relay");
            }
        }
        else if (msg.Type == "relay_enable")
        {
            Mode = TunnelMode.WebSocketRelay;
            StatusChanged?.Invoke("Using WebSocket relay fallback");
        }
        else if (msg.Type == "host_reconnecting")
        {
            StatusChanged?.Invoke("Host connection blip — waiting for reconnect...");
        }
        else if (msg.Type == "host_reconnected")
        {
            StatusChanged?.Invoke("Host reconnected");
        }
        else if (msg.Type == "host_left")
        {
            StatusChanged?.Invoke("Host left the room");
        }
    }

    private void OnRelayPacketReceived(byte slot, ReadOnlyMemory<byte> payload)
    {
        if (_clientLocalProxy is not null)
        {
            // Client mode: deliver relayed host packet to local ENet client.
            if (_clientEnetSourceEp is not null)
            {
                _clientLocalProxy.Send(payload.Span, _clientEnetSourceEp);
            }
            return;
        }

        // Host mode: deliver relayed client packet to that client's dedicated local socket.
        if (_hostPeers.TryGetValue(slot, out var peer))
        {
            peer.LocalSocket.Send(payload.Span);
        }
    }

    private async Task HostLocalToRemoteLoopAsync(PeerBridge peer, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var received = await peer.LocalSocket.ReceiveAsync(ct);
                if (peer.UseDirectP2P && peer.RemoteWanEp is not null)
                {
                    await peer.WanSocket.SendAsync(received.Buffer, peer.RemoteWanEp, ct);
                }
                else
                {
                    await _signaling.SendRelayPacketAsync(peer.Slot, received.Buffer, ct);
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch
            {
                // Ignore transient UDP errors.
            }
        }
    }

    private async Task HostWanToLocalLoopAsync(PeerBridge peer, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && peer.UseDirectP2P)
        {
            try
            {
                var received = await peer.WanSocket.ReceiveAsync(ct);
                if (UdpHolePuncher.IsControlPacket(received.Buffer)) continue;
                await peer.LocalSocket.SendAsync(received.Buffer, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch
            {
                // Ignore transient UDP errors.
            }
        }
    }

    private async Task ClientLocalToRemoteLoopAsync(CancellationToken ct)
    {
        if (_clientLocalProxy is null) return;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var received = await _clientLocalProxy.ReceiveAsync(ct);
                _clientEnetSourceEp = received.RemoteEndPoint;

                if (Mode == TunnelMode.DirectP2P && _clientWanSocket is not null && _clientRemoteWanEp is not null)
                {
                    await _clientWanSocket.SendAsync(received.Buffer, _clientRemoteWanEp, ct);
                }
                else
                {
                    await _signaling.SendRelayPacketAsync(0, received.Buffer, ct);
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch
            {
                // Ignore transient UDP errors.
            }
        }
    }

    private async Task ClientWanToLocalLoopAsync(CancellationToken ct)
    {
        if (_clientWanSocket is null || _clientLocalProxy is null) return;
        while (!ct.IsCancellationRequested && Mode == TunnelMode.DirectP2P)
        {
            try
            {
                var received = await _clientWanSocket.ReceiveAsync(ct);
                if (UdpHolePuncher.IsControlPacket(received.Buffer)) continue;
                if (_clientEnetSourceEp is not null)
                {
                    await _clientLocalProxy.SendAsync(received.Buffer, _clientEnetSourceEp, ct);
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch
            {
                // Ignore transient UDP errors.
            }
        }
    }

    private async void OnSignalingReconnected()
    {
        if (_isHost && IsPublicLobby)
        {
            try { await _signaling.SendSetOpenAsync(true, ct: _cts.Token); }
            catch { }
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        _signaling.RelayPacketReceived -= OnRelayPacketReceived;
        _signaling.Reconnected -= OnSignalingReconnected;
        _signaling.JsonReceived -= OnHostSignalingMessage;
        _signaling.JsonReceived -= OnClientSignalingMessage;

        foreach (var kv in _hostPeers) kv.Value.Dispose();
        _hostPeers.Clear();

        _clientLocalProxy?.Dispose();
        _clientWanSocket?.Dispose();
        await _signaling.DisposeAsync();
        _cts.Dispose();
        Mode = TunnelMode.Disconnected;
    }

    private sealed class PeerBridge : IDisposable
    {
        public byte Slot { get; }
        public UdpClient LocalSocket { get; }
        public UdpClient WanSocket { get; }
        public IPEndPoint? PublicWanEp { get; set; }
        public IPEndPoint? RemoteWanEp { get; set; }
        public bool UseDirectP2P { get; set; }

        public PeerBridge(byte slot, int localEnetPort)
        {
            Slot = slot;
            LocalSocket = new UdpClient();
            LocalSocket.Connect(IPAddress.Loopback, localEnetPort);
            WanSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
        }

        public void Dispose()
        {
            LocalSocket.Dispose();
            WanSocket.Dispose();
        }
    }
}

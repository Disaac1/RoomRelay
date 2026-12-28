using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;

namespace RoomRelay.Client;

/// <summary>
/// Minimal RFC 5389 STUN Binding Request client to discover the public IP:port mapping
/// of an existing <see cref="UdpClient"/> socket (for UDP hole punching).
/// Compatible with both netstandard2.1 and net6.0+.
/// </summary>
public static class StunClient
{
    private const ushort BindingRequest = 0x0001;
    private const ushort BindingSuccessResponse = 0x0101;
    private const uint MagicCookie = 0x2112A442;
    private const ushort AttrMappedAddress = 0x0001;
    private const ushort AttrXorMappedAddress = 0x0020;

    public static async Task<IPEndPoint?> DiscoverPublicEndPointAsync(
        UdpClient socket,
        IEnumerable<string> stunServers,
        int timeoutMs = 1500,
        CancellationToken ct = default)
    {
        foreach (var server in stunServers)
        {
            if (ct.IsCancellationRequested) break;
            if (!TryParseHostPort(server, out var host, out var port)) continue;

            try
            {
                var addresses = await Dns.GetHostAddressesAsync(host).ConfigureAwait(false);
                IPAddress? ipv4 = null;
                foreach (var addr in addresses)
                {
                    if (addr.AddressFamily == AddressFamily.InterNetwork)
                    {
                        ipv4 = addr;
                        break;
                    }
                }
                if (ipv4 is null) continue;

                var serverEp = new IPEndPoint(ipv4, port);
                var result = await QueryServerAsync(socket, serverEp, timeoutMs, ct).ConfigureAwait(false);
                if (result is not null) return result;
            }
            catch
            {
                // Try next STUN server.
            }
        }

        return null;
    }

    private static async Task<IPEndPoint?> QueryServerAsync(
        UdpClient socket,
        IPEndPoint serverEp,
        int timeoutMs,
        CancellationToken ct)
    {
        var txId = new byte[12];
        using (var rng = RandomNumberGenerator.Create())
        {
            rng.GetBytes(txId);
        }

        var request = new byte[20];
        WriteUInt16BigEndian(request, 0, BindingRequest);
        WriteUInt16BigEndian(request, 2, 0);
        WriteUInt32BigEndian(request, 4, MagicCookie);
        Buffer.BlockCopy(txId, 0, request, 8, 12);

        await socket.SendAsync(request, request.Length, serverEp).ConfigureAwait(false);

        var deadline = Environment.TickCount + timeoutMs;
        while (!ct.IsCancellationRequested)
        {
            var remaining = deadline - Environment.TickCount;
            if (remaining <= 0) break;

            var receiveTask = socket.ReceiveAsync();
            var delayTask = Task.Delay(remaining, ct);
            var completed = await Task.WhenAny(receiveTask, delayTask).ConfigureAwait(false);
            if (completed != receiveTask) break;

            var received = await receiveTask.ConfigureAwait(false);
            var parsed = ParseBindingResponse(received.Buffer, txId);
            if (parsed is not null) return parsed;
        }

        return null;
    }

    public static IPEndPoint? ParseBindingResponse(byte[] buffer, byte[] expectedTxId)
    {
        if (buffer.Length < 20 || expectedTxId.Length != 12) return null;
        if (ReadUInt16BigEndian(buffer, 0) != BindingSuccessResponse) return null;
        if (ReadUInt32BigEndian(buffer, 4) != MagicCookie) return null;
        for (var i = 0; i < 12; i++)
        {
            if (buffer[8 + i] != expectedTxId[i]) return null;
        }

        var msgLength = ReadUInt16BigEndian(buffer, 2);
        var offset = 20;
        var end = Math.Min(buffer.Length, 20 + msgLength);
        IPEndPoint? fallbackMapped = null;

        while (offset + 4 <= end)
        {
            var attrType = ReadUInt16BigEndian(buffer, offset);
            var attrLen = ReadUInt16BigEndian(buffer, offset + 2);
            offset += 4;
            if (offset + attrLen > end) break;

            if (attrType == AttrXorMappedAddress && attrLen >= 8 && buffer[offset + 1] == 0x01)
            {
                var xorPort = ReadUInt16BigEndian(buffer, offset + 2);
                var port = (ushort)(xorPort ^ (MagicCookie >> 16));
                var ipBytes = new byte[4];
                ipBytes[0] = (byte)(buffer[offset + 4] ^ ((MagicCookie >> 24) & 0xFF));
                ipBytes[1] = (byte)(buffer[offset + 5] ^ ((MagicCookie >> 16) & 0xFF));
                ipBytes[2] = (byte)(buffer[offset + 6] ^ ((MagicCookie >> 8) & 0xFF));
                ipBytes[3] = (byte)(buffer[offset + 7] ^ (MagicCookie & 0xFF));
                return new IPEndPoint(new IPAddress(ipBytes), port);
            }

            if (attrType == AttrMappedAddress && attrLen >= 8 && buffer[offset + 1] == 0x01)
            {
                var port = ReadUInt16BigEndian(buffer, offset + 2);
                var ipBytes = new byte[4];
                Buffer.BlockCopy(buffer, offset + 4, ipBytes, 0, 4);
                fallbackMapped = new IPEndPoint(new IPAddress(ipBytes), port);
            }

            offset += (attrLen + 3) & ~3;
        }

        return fallbackMapped;
    }

    public static bool TryParseHostPort(string raw, out string host, out int port)
    {
        host = "";
        port = 3478;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var trimmed = raw.Trim();
        if (trimmed.StartsWith("stun:", StringComparison.OrdinalIgnoreCase))
            trimmed = trimmed.Substring(5);

        var colon = trimmed.LastIndexOf(':');
        if (colon <= 0 || !int.TryParse(trimmed.Substring(colon + 1), out port) || port < 1 || port > 65535)
            return false;
        host = trimmed.Substring(0, colon);
        return !string.IsNullOrWhiteSpace(host);
    }

    public static bool TryParseIpEndPoint(string raw, out IPEndPoint endPoint)
    {
        endPoint = new IPEndPoint(IPAddress.Loopback, 0);
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var colon = raw.LastIndexOf(':');
        if (colon <= 0) return false;
        var hostPart = raw.Substring(0, colon);
        var portPart = raw.Substring(colon + 1);
        if (!IPAddress.TryParse(hostPart, out var ip)) return false;
        if (!int.TryParse(portPart, out var port) || port < 1 || port > 65535) return false;
        endPoint = new IPEndPoint(ip, port);
        return true;
    }

    private static ushort ReadUInt16BigEndian(byte[] buf, int offset) =>
        (ushort)((buf[offset] << 8) | buf[offset + 1]);

    private static uint ReadUInt32BigEndian(byte[] buf, int offset) =>
        ((uint)buf[offset] << 24) | ((uint)buf[offset + 1] << 16) | ((uint)buf[offset + 2] << 8) | buf[offset + 3];

    private static void WriteUInt16BigEndian(byte[] buf, int offset, ushort value)
    {
        buf[offset] = (byte)(value >> 8);
        buf[offset + 1] = (byte)(value & 0xFF);
    }

    private static void WriteUInt32BigEndian(byte[] buf, int offset, uint value)
    {
        buf[offset] = (byte)(value >> 24);
        buf[offset + 1] = (byte)((value >> 16) & 0xFF);
        buf[offset + 2] = (byte)((value >> 8) & 0xFF);
        buf[offset + 3] = (byte)(value & 0xFF);
    }
}

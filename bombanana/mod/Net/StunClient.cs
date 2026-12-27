using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;

namespace BombananaRoomRelay.Net;

/// <summary>
/// Minimal RFC 5389 STUN Binding Request client to discover the public IP:port mapping
/// of an existing <see cref="UdpClient"/> socket (for UDP hole punching).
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
            if (!TryParseHostPort(server, out var host, out var port)) continue;

            try
            {
                var addresses = await Dns.GetHostAddressesAsync(host, AddressFamily.InterNetwork, ct);
                if (addresses.Length == 0) continue;

                var serverEp = new IPEndPoint(addresses[0], port);
                var result = await QueryServerAsync(socket, serverEp, timeoutMs, ct);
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
        var txId = RandomNumberGenerator.GetBytes(12);
        var request = new byte[20];
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(0, 2), BindingRequest);
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(2, 2), 0);
        BinaryPrimitives.WriteUInt32BigEndian(request.AsSpan(4, 4), MagicCookie);
        txId.CopyTo(request.AsSpan(8, 12));

        await socket.SendAsync(request, serverEp, ct);

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(timeoutMs);

        while (!timeoutCts.IsCancellationRequested)
        {
            var received = await socket.ReceiveAsync(timeoutCts.Token);
            var parsed = ParseBindingResponse(received.Buffer, txId);
            if (parsed is not null) return parsed;
        }

        return null;
    }

    private static IPEndPoint? ParseBindingResponse(byte[] buffer, byte[] expectedTxId)
    {
        if (buffer.Length < 20) return null;
        if (BinaryPrimitives.ReadUInt16BigEndian(buffer.AsSpan(0, 2)) != BindingSuccessResponse) return null;
        if (BinaryPrimitives.ReadUInt32BigEndian(buffer.AsSpan(4, 4)) != MagicCookie) return null;
        if (!buffer.AsSpan(8, 12).SequenceEqual(expectedTxId)) return null;

        var msgLength = BinaryPrimitives.ReadUInt16BigEndian(buffer.AsSpan(2, 2));
        var offset = 20;
        var end = Math.Min(buffer.Length, 20 + msgLength);
        IPEndPoint? fallbackMapped = null;

        while (offset + 4 <= end)
        {
            var attrType = BinaryPrimitives.ReadUInt16BigEndian(buffer.AsSpan(offset, 2));
            var attrLen = BinaryPrimitives.ReadUInt16BigEndian(buffer.AsSpan(offset + 2, 2));
            offset += 4;
            if (offset + attrLen > end) break;

            var value = buffer.AsSpan(offset, attrLen);
            if (attrType == AttrXorMappedAddress && attrLen >= 8 && value[1] == 0x01)
            {
                var xorPort = BinaryPrimitives.ReadUInt16BigEndian(value.Slice(2, 2));
                var port = (ushort)(xorPort ^ (MagicCookie >> 16));
                Span<byte> ipBytes = stackalloc byte[4];
                Span<byte> cookieBytes = stackalloc byte[4];
                BinaryPrimitives.WriteUInt32BigEndian(cookieBytes, MagicCookie);
                for (var i = 0; i < 4; i++) ipBytes[i] = (byte)(value[4 + i] ^ cookieBytes[i]);
                return new IPEndPoint(new IPAddress(ipBytes), port);
            }

            if (attrType == AttrMappedAddress && attrLen >= 8 && value[1] == 0x01)
            {
                var port = BinaryPrimitives.ReadUInt16BigEndian(value.Slice(2, 2));
                var ip = new IPAddress(value.Slice(4, 4));
                fallbackMapped = new IPEndPoint(ip, port);
            }

            offset += (attrLen + 3) & ~3;
        }

        return fallbackMapped;
    }

    private static bool TryParseHostPort(string raw, out string host, out int port)
    {
        host = "";
        port = 3478;
        var trimmed = raw.Trim();
        if (trimmed.StartsWith("stun:", StringComparison.OrdinalIgnoreCase))
            trimmed = trimmed[5..];

        var colon = trimmed.LastIndexOf(':');
        if (colon <= 0 || !int.TryParse(trimmed[(colon + 1)..], out port)) return false;
        host = trimmed[..colon];
        return !string.IsNullOrWhiteSpace(host);
    }
}

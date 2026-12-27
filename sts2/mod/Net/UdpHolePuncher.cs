using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Sts2RoomRelay.Net;

public sealed record PunchResult(
    bool Succeeded,
    int ProbesSent,
    int ProbesReceived,
    int AcksReceived,
    long ElapsedMs,
    string? LastError)
{
    public override string ToString() =>
        $"ok={Succeeded}, sent={ProbesSent}, rxProbe={ProbesReceived}, rxAck={AcksReceived}, ms={ElapsedMs}" +
        (LastError is null ? "" : $", err={LastError}");
}

/// <summary>
/// Attempts simultaneous UDP hole punching between two peers using magic-prefixed probe packets
/// so probes never collide with ENet datagrams.
/// </summary>
public static class UdpHolePuncher
{
    private static readonly byte[] ProbePacket = Encoding.ASCII.GetBytes("STS2_PUNCH_PING");
    private static readonly byte[] AckPacket = Encoding.ASCII.GetBytes("STS2_PUNCH_PONG");

    public static bool IsControlPacket(ReadOnlySpan<byte> data) =>
        data.SequenceEqual(ProbePacket) || data.SequenceEqual(AckPacket);

    public static async Task<PunchResult> TryPunchAsync(
        UdpClient socket,
        IPEndPoint remoteEndPoint,
        int timeoutMs = 2500,
        CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeoutMs);

        var probesSent = 0;
        var probesReceived = 0;
        var acksReceived = 0;
        string? lastError = null;

        var receiveTask = Task.Run(async () =>
        {
            while (!cts.IsCancellationRequested)
            {
                try
                {
                    var result = await socket.ReceiveAsync(cts.Token);
                    if (result.Buffer.AsSpan().SequenceEqual(ProbePacket))
                    {
                        probesReceived++;
                        await socket.SendAsync(AckPacket, result.RemoteEndPoint, cts.Token);
                    }
                    else if (result.Buffer.AsSpan().SequenceEqual(AckPacket))
                    {
                        acksReceived++;
                        cts.Cancel();
                        return;
                    }
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (Exception ex)
                {
                    lastError = ex.Message;
                }
            }
        }, CancellationToken.None);

        try
        {
            while (!cts.IsCancellationRequested)
            {
                await socket.SendAsync(ProbePacket, remoteEndPoint, cts.Token);
                probesSent++;
                await Task.Delay(150, cts.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // Either succeeded or timed out.
        }
        catch (Exception ex)
        {
            lastError = ex.Message;
        }

        await receiveTask;
        sw.Stop();
        return new PunchResult(acksReceived > 0, probesSent, probesReceived, acksReceived, sw.ElapsedMilliseconds, lastError);
    }
}

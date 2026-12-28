using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace CrackRoomRelay.Net;

public sealed class PunchResult
{
    public bool Succeeded { get; set; }
    public int ProbesSent { get; set; }
    public int ProbesReceived { get; set; }
    public int AcksReceived { get; set; }
    public long ElapsedMs { get; set; }
    public string? LastError { get; set; }

    public override string ToString() =>
        $"ok={Succeeded}, sent={ProbesSent}, rxProbe={ProbesReceived}, rxAck={AcksReceived}, ms={ElapsedMs}" +
        (LastError is null ? "" : $", err={LastError}");
}

/// <summary>
/// Simultaneous UDP hole punching using magic-prefixed probe packets so probes never collide
/// with Mirror KCP datagrams.
/// </summary>
public static class UdpHolePuncher
{
    private static readonly byte[] ProbePacket = Encoding.ASCII.GetBytes("CRCK_PUNCH_PING");
    private static readonly byte[] AckPacket = Encoding.ASCII.GetBytes("CRCK_PUNCH_PONG");

    public static bool IsControlPacket(byte[] data) =>
        ByteEquals(data, ProbePacket) || ByteEquals(data, AckPacket);

    private static bool ByteEquals(byte[] a, byte[] b)
    {
        if (a.Length != b.Length) return false;
        for (var i = 0; i < a.Length; i++)
        {
            if (a[i] != b[i]) return false;
        }
        return true;
    }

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
                    var rxTask = socket.ReceiveAsync();
                    var delayTask = Task.Delay(100, cts.Token);
                    var done = await Task.WhenAny(rxTask, delayTask).ConfigureAwait(false);
                    if (done != rxTask) continue;

                    var result = await rxTask.ConfigureAwait(false);
                    if (ByteEquals(result.Buffer, ProbePacket))
                    {
                        probesReceived++;
                        await socket.SendAsync(AckPacket, AckPacket.Length, result.RemoteEndPoint).ConfigureAwait(false);
                    }
                    else if (ByteEquals(result.Buffer, AckPacket))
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
        });

        try
        {
            while (!cts.IsCancellationRequested)
            {
                await socket.SendAsync(ProbePacket, ProbePacket.Length, remoteEndPoint).ConfigureAwait(false);
                probesSent++;
                await Task.Delay(150, cts.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            lastError = ex.Message;
        }

        try { await receiveTask.ConfigureAwait(false); } catch { }
        sw.Stop();
        return new PunchResult
        {
            Succeeded = acksReceived > 0,
            ProbesSent = probesSent,
            ProbesReceived = probesReceived,
            AcksReceived = acksReceived,
            ElapsedMs = sw.ElapsedMilliseconds,
            LastError = lastError,
        };
    }
}

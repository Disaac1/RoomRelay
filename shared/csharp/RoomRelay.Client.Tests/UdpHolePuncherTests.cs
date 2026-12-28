using System.Net;
using System.Net.Sockets;
using RoomRelay.Client;
using Xunit;

namespace RoomRelay.Client.Tests;

public sealed class UdpHolePuncherTests
{
    [Fact]
    public void IsControlPacket_RecognizesProbeAndAckOnly()
    {
        Assert.True(UdpHolePuncher.IsControlPacket(UdpHolePuncher.BuildProbe("TEST_"), "TEST_"));
        Assert.True(UdpHolePuncher.IsControlPacket(UdpHolePuncher.BuildAck("TEST_"), "TEST_"));
        Assert.False(UdpHolePuncher.IsControlPacket(new byte[] { 1, 2, 3, 4 }, "TEST_"));
        Assert.False(UdpHolePuncher.IsControlPacket(UdpHolePuncher.BuildProbe("OTHER_"), "TEST_"));
    }

    [Fact]
    public async Task TryPunchAsync_SucceedsOverLoopback()
    {
        using var a = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        using var b = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        var epA = (IPEndPoint)a.Client.LocalEndPoint!;
        var epB = (IPEndPoint)b.Client.LocalEndPoint!;

        var taskA = UdpHolePuncher.TryPunchAsync(a, epB, timeoutMs: 2000, prefix: "UNIT_");
        var taskB = UdpHolePuncher.TryPunchAsync(b, epA, timeoutMs: 2000, prefix: "UNIT_");

        var results = await Task.WhenAll(taskA, taskB);
        Assert.True(results[0].Succeeded);
        Assert.True(results[1].Succeeded);
    }

    [Fact]
    public void NextBackoffSeconds_CapsAt15()
    {
        Assert.Equal(2, LocalTunnelBridge.NextBackoffSeconds(1));
        Assert.Equal(4, LocalTunnelBridge.NextBackoffSeconds(2));
        Assert.Equal(8, LocalTunnelBridge.NextBackoffSeconds(4));
        Assert.Equal(15, LocalTunnelBridge.NextBackoffSeconds(8));
        Assert.Equal(15, LocalTunnelBridge.NextBackoffSeconds(15));
    }
}

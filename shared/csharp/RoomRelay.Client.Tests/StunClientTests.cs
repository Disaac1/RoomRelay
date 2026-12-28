using System.Net;
using RoomRelay.Client;
using Xunit;

namespace RoomRelay.Client.Tests;

public sealed class StunClientTests
{
    [Theory]
    [InlineData("stun.l.google.com:19302", "stun.l.google.com", 19302)]
    [InlineData("stun:stun.cloudflare.com:3478", "stun.cloudflare.com", 3478)]
    [InlineData("  127.0.0.1:7777  ", "127.0.0.1", 7777)]
    public void TryParseHostPort_Valid(string input, string expectedHost, int expectedPort)
    {
        Assert.True(StunClient.TryParseHostPort(input, out var host, out var port));
        Assert.Equal(expectedHost, host);
        Assert.Equal(expectedPort, port);
    }

    [Theory]
    [InlineData("")]
    [InlineData("no-port")]
    [InlineData(":3478")]
    [InlineData("host:99999")]
    public void TryParseHostPort_Invalid(string input)
    {
        Assert.False(StunClient.TryParseHostPort(input, out _, out _));
    }

    [Fact]
    public void TryParseIpEndPoint_ValidAndInvalid()
    {
        Assert.True(StunClient.TryParseIpEndPoint("24.179.161.244:58801", out var ep));
        Assert.Equal(IPAddress.Parse("24.179.161.244"), ep.Address);
        Assert.Equal(58801, ep.Port);

        Assert.False(StunClient.TryParseIpEndPoint("not-an-ip:1234", out _));
        Assert.False(StunClient.TryParseIpEndPoint("127.0.0.1:0", out _));
    }

    [Fact]
    public void ParseBindingResponse_XorMappedAddress()
    {
        var txId = new byte[] { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 };
        // Header (20) + XOR-MAPPED-ADDRESS attr (12) = 32 bytes
        var buf = new byte[32];
        buf[0] = 0x01; buf[1] = 0x01; // Binding Success Response
        buf[2] = 0x00; buf[3] = 0x0C; // Length = 12
        buf[4] = 0x21; buf[5] = 0x12; buf[6] = 0xA4; buf[7] = 0x42; // Magic Cookie
        Buffer.BlockCopy(txId, 0, buf, 8, 12);

        // Attr: type=0x0020, len=8, reserved=0, family=0x01 (IPv4)
        buf[20] = 0x00; buf[21] = 0x20;
        buf[22] = 0x00; buf[23] = 0x08;
        buf[24] = 0x00; buf[25] = 0x01;

        // Encode port 12345 XOR 0x2112
        var xorPort = (ushort)(12345 ^ 0x2112);
        buf[26] = (byte)(xorPort >> 8);
        buf[27] = (byte)(xorPort & 0xFF);

        // Encode IP 203.0.113.42 XOR 0x2112A442
        buf[28] = (byte)(203 ^ 0x21);
        buf[29] = (byte)(0 ^ 0x12);
        buf[30] = (byte)(113 ^ 0xA4);
        buf[31] = (byte)(42 ^ 0x42);

        var parsed = StunClient.ParseBindingResponse(buf, txId);
        Assert.NotNull(parsed);
        Assert.Equal(IPAddress.Parse("203.0.113.42"), parsed!.Address);
        Assert.Equal(12345, parsed.Port);
    }

    [Fact]
    public void ParseBindingResponse_RejectsMismatchedTxId()
    {
        var txId = new byte[12];
        var wrongTx = new byte[] { 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9 };
        var buf = new byte[20];
        buf[0] = 0x01; buf[1] = 0x01;
        buf[4] = 0x21; buf[5] = 0x12; buf[6] = 0xA4; buf[7] = 0x42;
        Buffer.BlockCopy(txId, 0, buf, 8, 12);

        Assert.Null(StunClient.ParseBindingResponse(buf, wrongTx));
    }
}

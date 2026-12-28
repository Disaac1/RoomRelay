using RoomRelay.Client;
using Xunit;

namespace RoomRelay.Client.Tests;

public sealed class UpdateCheckerTests
{
    [Fact]
    public void Evaluate_UpToDate_ReturnsFalse()
    {
        var res = UpdateChecker.Evaluate("0.2.0", new VersionInfo { LatestVersion = "0.2.0", MinVersion = "0.1.0" });
        Assert.False(res.HasUpdate);
        Assert.False(res.IsRequired);
    }

    [Fact]
    public void Evaluate_NewerLatest_ReturnsOptionalUpdate()
    {
        var res = UpdateChecker.Evaluate("0.1.0", new VersionInfo { LatestVersion = "v0.1.5", MinVersion = "0.1.0" });
        Assert.True(res.HasUpdate);
        Assert.False(res.IsRequired);
        Assert.Equal("v0.1.5", res.LatestVersion);
    }

    [Fact]
    public void Evaluate_BelowMinVersion_ReturnsRequiredUpdate()
    {
        var res = UpdateChecker.Evaluate("0.1.0", new VersionInfo { LatestVersion = "0.3.0", MinVersion = "0.2.0" });
        Assert.True(res.HasUpdate);
        Assert.True(res.IsRequired);
        Assert.Equal("0.3.0", res.LatestVersion);
    }

    [Fact]
    public void Evaluate_NullOrInvalid_ReturnsFalse()
    {
        Assert.False(UpdateChecker.Evaluate("0.1.0", null).HasUpdate);
        Assert.False(UpdateChecker.Evaluate("bad", new VersionInfo { LatestVersion = "1.0.0" }).HasUpdate);
        Assert.False(UpdateChecker.Evaluate("0.1.0", new VersionInfo { LatestVersion = "nope" }).HasUpdate);
    }
}

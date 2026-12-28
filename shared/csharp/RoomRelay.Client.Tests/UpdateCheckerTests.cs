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

    [Fact]
    public void StageDllFromZip_ExtractsMatchingDllToDotNew()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "rrly-upd-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            using var ms = new MemoryStream();
            using (var zip = new System.IO.Compression.ZipArchive(ms, System.IO.Compression.ZipArchiveMode.Create, leaveOpen: true))
            {
                var entry = zip.CreateEntry("BepInEx/plugins/CrackRoomRelay/CrackRoomRelay.dll");
                using var w = new StreamWriter(entry.Open());
                w.Write("DLL_BYTES_TEST");
            }
            ms.Position = 0;

            var targetDll = Path.Combine(tempDir, "CrackRoomRelay.dll");
            Assert.True(UpdateChecker.StageDllFromZip(ms, targetDll));
            Assert.True(File.Exists(targetDll + ".new"));
            Assert.Equal("DLL_BYTES_TEST", File.ReadAllText(targetDll + ".new"));
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public void StageDllFromZip_ReturnsFalseWhenMissing()
    {
        using var ms = new MemoryStream();
        using (var zip = new System.IO.Compression.ZipArchive(ms, System.IO.Compression.ZipArchiveMode.Create, leaveOpen: true))
        {
            var entry = zip.CreateEntry("README.txt");
            using var w = new StreamWriter(entry.Open());
            w.Write("hello");
        }
        ms.Position = 0;

        Assert.False(UpdateChecker.StageDllFromZip(ms, Path.Combine(Path.GetTempPath(), "NonExistent.dll")));
    }

    [Fact]
    public void VerifySha256_ValidatesCorrectAndRejectsMismatch()
    {
        var data = System.Text.Encoding.UTF8.GetBytes("hello roomrelay");
        var actual = UpdateChecker.ComputeSha256Hex(data);
        Assert.Equal(64, actual.Length);
        Assert.True(UpdateChecker.VerifySha256(data, actual));
        Assert.True(UpdateChecker.VerifySha256(data, actual.ToUpperInvariant()));
        Assert.False(UpdateChecker.VerifySha256(data, null));
        Assert.False(UpdateChecker.VerifySha256(data, ""));
        Assert.False(UpdateChecker.VerifySha256(data, new string('0', 64)));
    }

    [Theory]
    [InlineData("https://github.com/Disaac1/RoomRelay/releases/download/crack-v0.1.0/CrackRoomRelay-Mod.zip", true)]
    [InlineData("https://objects.githubusercontent.com/some/asset", true)]
    [InlineData("https://release-assets.githubusercontent.com/some/asset", true)]
    [InlineData("http://objects.githubusercontent.com/some/asset", false)]
    [InlineData("https://evil-github.com/asset", false)]
    public void IsTrustedRedirectHost_ValidatesGitHubHttps(string url, bool expected)
    {
        Assert.Equal(expected, UpdateChecker.IsTrustedRedirectHost(new Uri(url)));
    }

    [Theory]
    [InlineData("https://github.com/Disaac1/RoomRelay/releases/download/crack-v0.1.0/CrackRoomRelay-Mod.zip", true)]
    [InlineData("http://github.com/Disaac1/RoomRelay/releases/download/crack-v0.1.0/CrackRoomRelay-Mod.zip", false)]
    [InlineData("https://github.com/EvilUser/RoomRelay/releases/download/crack-v0.1.0/CrackRoomRelay-Mod.zip", false)]
    [InlineData("https://evil.example/CrackRoomRelay-Mod.zip", false)]
    [InlineData("", false)]
    public void IsTrustedDownloadUrl_EnforcesExactRepoAndHttps(string url, bool expected)
    {
        Assert.Equal(expected, UpdateChecker.IsTrustedDownloadUrl(url));
    }
}

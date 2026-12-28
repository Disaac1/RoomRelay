using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;

namespace RoomRelay.Client;

public sealed class VersionInfo
{
    public string? Game { get; set; }
    public string? LatestVersion { get; set; }
    public string? MinVersion { get; set; }
    public string? DownloadUrl { get; set; }
    public string? Sha256 { get; set; }
    public string? ReleaseNotes { get; set; }
}

public readonly struct UpdateCheckResult
{
    public bool HasUpdate { get; }
    public bool IsRequired { get; }
    public string? LatestVersion { get; }

    public UpdateCheckResult(bool hasUpdate, bool isRequired, string? latestVersion)
    {
        HasUpdate = hasUpdate;
        IsRequired = isRequired;
        LatestVersion = latestVersion;
    }
}

/// <summary>
/// Lightweight background check against GET /api/v2/:game/version plus safe
/// stage-and-swap self-update (downloads zip, stages .dll.new, swaps after game exit).
/// Falls back cleanly to opening DownloadUrl in the browser if staging fails.
/// </summary>
public static class UpdateChecker
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    public static bool HasUpdate { get; private set; }
    public static bool IsRequired { get; private set; }
    public static bool IsDownloading { get; private set; }
    public static bool UpdateStaged { get; private set; }
    public static string? LatestVersion { get; private set; }
    public static string? DownloadUrl { get; private set; }
    public static string? ExpectedSha256 { get; private set; }
    public static string? ReleaseNotes { get; private set; }
    public static string? LastError { get; private set; }

    public static UpdateCheckResult Evaluate(string currentVersion, VersionInfo? info)
    {
        if (info == null) return new UpdateCheckResult(false, false, null);
        var current = ParseVersion(currentVersion);
        if (current == null) return new UpdateCheckResult(false, false, null);

        var latest = ParseVersion(info.LatestVersion);
        var min = ParseVersion(info.MinVersion);
        var hasUpdate = latest != null && latest > current;
        var isRequired = min != null && min > current;
        if (!hasUpdate && !isRequired) return new UpdateCheckResult(false, false, null);

        return new UpdateCheckResult(true, isRequired, info.LatestVersion ?? info.MinVersion);
    }

    public static Version? ParseVersion(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var clean = raw!.Trim().TrimStart('v', 'V');
        return Version.TryParse(clean, out var v) ? v : null;
    }

    public static void StartCheckAsync(
        string serverBaseUrl,
        string gameId,
        string currentVersion,
        Action<UpdateCheckResult>? onUpdateFound = null,
        Action<string>? logInfo = null)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                var baseUrl = serverBaseUrl.TrimEnd('/');
                var json = await Http.GetStringAsync($"{baseUrl}/api/v2/{gameId}/version").ConfigureAwait(false);
                var info = RelayJson.Deserialize<VersionInfo>(json);
                var result = Evaluate(currentVersion, info);
                if (!result.HasUpdate) return;

                HasUpdate = true;
                IsRequired = result.IsRequired;
                LatestVersion = result.LatestVersion;
                DownloadUrl = info?.DownloadUrl;
                ExpectedSha256 = info?.Sha256;
                ReleaseNotes = info?.ReleaseNotes;

                logInfo?.Invoke($"Update {(result.IsRequired ? "REQUIRED" : "available")}: v{LatestVersion} (current v{currentVersion})");
                onUpdateFound?.Invoke(result);
            }
            catch
            {
                // Silent fail — never block launch if offline or endpoint unreachable.
            }
        });
    }

    public const string TrustedDownloadPrefix = "https://github.com/Disaac1/RoomRelay/releases/download/";

    public static bool IsTrustedDownloadUrl(string? url) =>
        !string.IsNullOrWhiteSpace(url) &&
        url!.Trim().StartsWith(TrustedDownloadPrefix, StringComparison.OrdinalIgnoreCase);

    public static string ComputeSha256Hex(byte[] data)
    {
        using var sha = SHA256.Create();
        var hash = sha.ComputeHash(data);
        var sb = new StringBuilder(hash.Length * 2);
        foreach (var b in hash) sb.Append(b.ToString("x2"));
        return sb.ToString();
    }

    public static bool IsTrustedRedirectHost(Uri? uri)
    {
        if (uri == null || !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            return false;
        var host = uri.Host.ToLowerInvariant();
        return host == "github.com" || host.EndsWith(".githubusercontent.com", StringComparison.Ordinal);
    }

    public static bool VerifySha256(byte[] data, string? expectedHex)
    {
        if (string.IsNullOrWhiteSpace(expectedHex)) return false; // fail closed
        var actual = ComputeSha256Hex(data);
        return string.Equals(actual, expectedHex!.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Extracts the target DLL from a release zip stream into <paramref name="targetDllPath"/>.new.
    /// Returns true if the DLL was found and staged cleanly.
    /// </summary>
    public static bool StageDllFromZip(Stream zipStream, string targetDllPath)
    {
        var fileName = Path.GetFileName(targetDllPath);
        using var archive = new ZipArchive(zipStream, ZipArchiveMode.Read, leaveOpen: true);
        var entry = archive.Entries.FirstOrDefault(e =>
            string.Equals(e.Name, fileName, StringComparison.OrdinalIgnoreCase));
        if (entry is null) return false;

        var dir = Path.GetDirectoryName(targetDllPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var stagedPath = targetDllPath + ".new";
        byte[] dllBytes;
        using (var src = entry.Open())
        using (var buf = new MemoryStream())
        {
            src.CopyTo(buf);
            dllBytes = buf.ToArray();
        }
        File.WriteAllBytes(stagedPath, dllBytes);
        File.WriteAllText(stagedPath + ".sha256", ComputeSha256Hex(dllBytes));
        return true;
    }

    /// <summary>
    /// Downloads the release zip and stages <paramref name="targetDllPath"/>.new.
    /// Zero shell scripts or hidden processes are spawned (Windows Defender clean):
    /// a tiny BepInEx preloader swaps .dll.new into place before plugins load on next launch.
    /// </summary>
    public static async Task<bool> DownloadAndStageAsync(
        string targetDllPath,
        Action<string>? onStatus = null,
        Action<string>? logInfo = null,
        CancellationToken ct = default)
    {
        if (IsDownloading || UpdateStaged) return UpdateStaged;
        if (string.IsNullOrWhiteSpace(DownloadUrl))
        {
            LastError = "No download URL configured.";
            return false;
        }
        if (!IsTrustedDownloadUrl(DownloadUrl))
        {
            LastError = "Untrusted download URL (must be Disaac1/RoomRelay GitHub Releases).";
            onStatus?.Invoke("Update aborted: untrusted download URL.");
            logInfo?.Invoke($"Self-update aborted: untrusted URL '{DownloadUrl}'.");
            return false;
        }

        IsDownloading = true;
        LastError = null;
        onStatus?.Invoke($"Downloading v{LatestVersion}...");
        try
        {
            using var response = await Http.GetAsync(DownloadUrl!, ct).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            var finalUri = response.RequestMessage?.RequestUri;
            if (finalUri != null && !IsTrustedRedirectHost(finalUri))
            {
                LastError = $"Untrusted redirect host '{finalUri.Host}'.";
                onStatus?.Invoke("Update aborted: untrusted redirect host.");
                logInfo?.Invoke($"Self-update aborted: untrusted redirect URI '{finalUri}'.");
                return false;
            }
            var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
            if (!VerifySha256(bytes, ExpectedSha256))
            {
                LastError = "SHA-256 checksum mismatch — download aborted.";
                onStatus?.Invoke("Update aborted: checksum mismatch!");
                logInfo?.Invoke($"Self-update aborted: SHA-256 mismatch (expected {ExpectedSha256}, got {ComputeSha256Hex(bytes)}).");
                return false;
            }
            using var ms = new MemoryStream(bytes);
            if (!StageDllFromZip(ms, targetDllPath))
            {
                LastError = $"'{Path.GetFileName(targetDllPath)}' not found inside release zip.";
                onStatus?.Invoke($"Update failed: {LastError}");
                return false;
            }

            UpdateStaged = true;
            onStatus?.Invoke($"v{LatestVersion} downloaded — restart the game to apply!");
            logInfo?.Invoke($"Staged update {targetDllPath}.new (preloader will apply on next launch).");
            return true;
        }
        catch (Exception ex)
        {
            LastError = ex.Message;
            onStatus?.Invoke("Download failed — use Manual Link.");
            logInfo?.Invoke($"Self-update download failed: {ex.Message}");
            return false;
        }
        finally
        {
            IsDownloading = false;
        }
    }
}

using System.Net.Http;

namespace RoomRelay.Client;

public sealed class VersionInfo
{
    public string? Game { get; set; }
    public string? LatestVersion { get; set; }
    public string? MinVersion { get; set; }
    public string? DownloadUrl { get; set; }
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
/// Lightweight background check against GET /api/v2/:game/version.
/// </summary>
public static class UpdateChecker
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(8) };

    public static bool HasUpdate { get; private set; }
    public static bool IsRequired { get; private set; }
    public static string? LatestVersion { get; private set; }
    public static string? DownloadUrl { get; private set; }
    public static string? ReleaseNotes { get; private set; }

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
}

using System.Net.Http;
using Newtonsoft.Json;

namespace CrackRoomRelay;

/// <summary>
/// Lightweight background check against GET /api/v2/crack/version so players
/// are notified when a newer (or required) version of CrackRoomRelay is available.
/// </summary>
public static class UpdateChecker
{
    public sealed class VersionInfo
    {
        public string? Game { get; set; }
        public string? LatestVersion { get; set; }
        public string? MinVersion { get; set; }
        public string? DownloadUrl { get; set; }
        public string? ReleaseNotes { get; set; }
    }

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(8) };

    public static bool HasUpdate { get; private set; }
    public static bool IsRequired { get; private set; }
    public static string? LatestVersion { get; private set; }
    public static string? DownloadUrl { get; private set; }
    public static string? ReleaseNotes { get; private set; }

    public static void StartCheckAsync(string serverBaseUrl, string currentVersion)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                var baseUrl = serverBaseUrl.TrimEnd('/');
                var json = await Http.GetStringAsync($"{baseUrl}/api/v2/crack/version").ConfigureAwait(false);
                var info = JsonConvert.DeserializeObject<VersionInfo>(json);
                if (info == null) return;

                var current = ParseVersion(currentVersion);
                var latest = ParseVersion(info.LatestVersion);
                var min = ParseVersion(info.MinVersion);
                if (current == null) return;

                var hasUpdate = latest != null && latest > current;
                var isRequired = min != null && min > current;
                if (!hasUpdate && !isRequired) return;

                HasUpdate = true;
                IsRequired = isRequired;
                LatestVersion = info.LatestVersion ?? info.MinVersion;
                DownloadUrl = info.DownloadUrl;
                ReleaseNotes = info.ReleaseNotes;

                Plugin.LogInfo($"Update {(isRequired ? "REQUIRED" : "available")}: v{LatestVersion} (current v{currentVersion})");
                Plugin.RunOnMainThread(() =>
                {
                    Plugin.StatusText = isRequired
                        ? $"Update REQUIRED: v{LatestVersion} (press F8)"
                        : $"Update available: v{LatestVersion} (press F8)";
                    if (isRequired)
                        RelayOverlay.ShowOverlay();
                });
            }
            catch
            {
                // Silent fail — never block launch if offline or endpoint unreachable.
            }
        });
    }

    private static Version? ParseVersion(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var clean = raw!.Trim().TrimStart('v', 'V');
        return Version.TryParse(clean, out var v) ? v : null;
    }
}

using System.Diagnostics;
using System.IO.Compression;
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
        using (var src = entry.Open())
        using (var dst = File.Create(stagedPath))
        {
            src.CopyTo(dst);
        }
        return true;
    }

    /// <summary>
    /// Downloads the release zip, stages <paramref name="targetDllPath"/>.new, and schedules
    /// a tiny detached helper that swaps the DLL as soon as the current game process exits.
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

        IsDownloading = true;
        LastError = null;
        onStatus?.Invoke($"Downloading v{LatestVersion}...");
        try
        {
            var bytes = await Http.GetByteArrayAsync(DownloadUrl!).ConfigureAwait(false);
            using var ms = new MemoryStream(bytes);
            if (!StageDllFromZip(ms, targetDllPath))
            {
                LastError = $"'{Path.GetFileName(targetDllPath)}' not found inside release zip.";
                onStatus?.Invoke($"Update failed: {LastError}");
                return false;
            }

            ScheduleSwapOnExit(targetDllPath);
            UpdateStaged = true;
            onStatus?.Invoke($"v{LatestVersion} ready — restart the game to apply!");
            logInfo?.Invoke($"Staged update {targetDllPath}.new and scheduled swap on exit.");
            return true;
        }
        catch (Exception ex)
        {
            LastError = ex.Message;
            onStatus?.Invoke($"Download failed — use manual Download button.");
            logInfo?.Invoke($"Self-update download failed: {ex.Message}");
            return false;
        }
        finally
        {
            IsDownloading = false;
        }
    }

    private static void ScheduleSwapOnExit(string targetDllPath)
    {
        var stagedPath = targetDllPath + ".new";
        var dir = Path.GetDirectoryName(targetDllPath) ?? AppContext.BaseDirectory;
        var pid = Process.GetCurrentProcess().Id;
        var batPath = Path.Combine(dir, "_apply_roomrelay_update.cmd");

        var script = string.Join("\r\n", new[]
        {
            "@echo off",
            ":wait",
            $"tasklist /FI \"PID eq {pid}\" 2>NUL | find /I \"{pid}\" >NUL",
            "if not errorlevel 1 (",
            "  ping -n 2 127.0.0.1 >NUL",
            "  goto wait",
            ")",
            $"if exist \"{stagedPath}\" move /Y \"{stagedPath}\" \"{targetDllPath}\" >NUL",
            "del \"%~f0\" >NUL 2>&1",
        });

        File.WriteAllText(batPath, script);
        Process.Start(new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = $"/c \"{batPath}\"",
            CreateNoWindow = true,
            UseShellExecute = false,
            WindowStyle = ProcessWindowStyle.Hidden,
        });
    }
}

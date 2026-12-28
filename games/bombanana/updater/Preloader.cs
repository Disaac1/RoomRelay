using System;
using System.IO;
using System.Security.Cryptography;
using BepInEx.Preloader.Core.Patching;

namespace BombananaRoomRelayUpdater;

/// <summary>
/// Pure managed BepInEx 6 IL2CPP preloader patcher that applies SHA-256 verified
/// *.dll.new updates inside BepInEx\plugins\ before plugins load (zero scripts).
/// </summary>
[PatcherPluginInfo("com.roomrelay.bombanana.updater", "BombananaRoomRelayUpdater", "0.1.0")]
public sealed class Preloader : BasePatcher
{
    public override void Initialize()
    {
        try
        {
            var patcherDir = Path.GetDirectoryName(typeof(Preloader).Assembly.Location);
            if (string.IsNullOrEmpty(patcherDir)) return;

            var bepInExDir = Path.GetDirectoryName(patcherDir);
            if (string.IsNullOrEmpty(bepInExDir)) return;

            var pluginsDir = Path.Combine(bepInExDir, "plugins");
            if (!Directory.Exists(pluginsDir)) return;

            foreach (var staged in Directory.GetFiles(pluginsDir, "*.dll.new", SearchOption.AllDirectories))
            {
                var target = staged.Substring(0, staged.Length - 4);
                var hashPath = staged + ".sha256";
                try
                {
                    if (!File.Exists(hashPath))
                    {
                        Log.LogWarning($"Skipping {staged}: missing .sha256 sidecar.");
                        File.Delete(staged);
                        continue;
                    }

                    var expected = File.ReadAllText(hashPath).Trim().ToLowerInvariant();
                    var actual = ComputeSha256Hex(File.ReadAllBytes(staged));
                    if (!string.Equals(expected, actual, StringComparison.Ordinal))
                    {
                        Log.LogWarning($"Skipping {staged}: SHA-256 mismatch.");
                        File.Delete(staged);
                        File.Delete(hashPath);
                        continue;
                    }

                    if (File.Exists(target)) File.Delete(target);
                    File.Move(staged, target);
                    File.Delete(hashPath);
                    Log.LogInfo($"Applied verified update: {target}");
                }
                catch (Exception ex)
                {
                    Log.LogWarning($"Failed to apply {staged}: {ex.Message}");
                }
            }
        }
        catch (Exception ex)
        {
            Log.LogWarning($"Preloader error: {ex.Message}");
        }
    }

    private static string ComputeSha256Hex(byte[] data)
    {
        using var sha = SHA256.Create();
        var hash = sha.ComputeHash(data);
        var chars = new char[hash.Length * 2];
        const string hex = "0123456789abcdef";
        for (var i = 0; i < hash.Length; i++)
        {
            chars[i * 2] = hex[hash[i] >> 4];
            chars[i * 2 + 1] = hex[hash[i] & 0xF];
        }
        return new string(chars);
    }
}

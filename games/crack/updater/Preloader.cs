using System;
using System.Collections.Generic;
using System.IO;
using Mono.Cecil;

namespace RoomRelayUpdater;

/// <summary>
/// Pure managed BepInEx 5 preloader patcher that applies staged *.dll.new updates
/// inside BepInEx\plugins\ before any plugin DLL is loaded (zero cmd.exe / zero scripts).
/// </summary>
public static class Preloader
{
    public static IEnumerable<string> TargetDLLs { get; } = Array.Empty<string>();

    public static void Patch(AssemblyDefinition assembly) { }

    public static void Initialize()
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
                var target = staged.Substring(0, staged.Length - 4); // strip ".new"
                var hashPath = staged + ".sha256";
                try
                {
                    if (!File.Exists(hashPath))
                    {
                        Console.WriteLine($"[RoomRelayUpdater] Skipping {staged}: missing .sha256 sidecar.");
                        File.Delete(staged);
                        continue;
                    }

                    var expected = File.ReadAllText(hashPath).Trim().ToLowerInvariant();
                    var actual = ComputeSha256Hex(File.ReadAllBytes(staged));
                    if (!string.Equals(expected, actual, StringComparison.Ordinal))
                    {
                        Console.WriteLine($"[RoomRelayUpdater] Skipping {staged}: SHA-256 mismatch (expected {expected}, got {actual}).");
                        File.Delete(staged);
                        File.Delete(hashPath);
                        continue;
                    }

                    if (File.Exists(target))
                        File.Delete(target);
                    File.Move(staged, target);
                    File.Delete(hashPath);
                    Console.WriteLine($"[RoomRelayUpdater] Applied verified update: {target}");
                }
                catch (Exception ex)
                {
                    Console.WriteLine($"[RoomRelayUpdater] Failed to apply {staged}: {ex.Message}");
                }
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[RoomRelayUpdater] Preloader error: {ex.Message}");
        }
    }

    private static string ComputeSha256Hex(byte[] data)
    {
        using var sha = System.Security.Cryptography.SHA256.Create();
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

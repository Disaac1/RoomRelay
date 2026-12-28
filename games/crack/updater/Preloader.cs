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
                try
                {
                    if (File.Exists(target))
                        File.Delete(target);
                    File.Move(staged, target);
                    Console.WriteLine($"[RoomRelayUpdater] Applied staged update: {target}");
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
}

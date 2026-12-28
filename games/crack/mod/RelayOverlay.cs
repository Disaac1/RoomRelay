using Mirror;
using RoomRelay.Client;
using UnityEngine;
using UnityEngine.InputSystem;

namespace CrackRoomRelay;

/// <summary>
/// Minimal IMGUI overlay (F8 to toggle) for joining/managing Room Relay rooms in CRACK.
/// </summary>
public sealed class RelayOverlay : MonoBehaviour
{
    private static bool _visible;
    private Rect _windowRect = new(24, 24, 340, 320);
    private string _joinCode = "";
    private string _nameInput = "";

    private void Start()
    {
        _nameInput = Plugin.GetEffectivePlayerName();
    }

    public static void ShowOverlay() => _visible = true;
    public static void ToggleOverlay() => _visible = !_visible;

    private void Update()
    {
        Plugin.DrainMainThreadQueue();

        try
        {
            var kb = Keyboard.current;
            if (kb != null && kb.f8Key.wasPressedThisFrame)
                _visible = !_visible;
        }
        catch { }
    }

    private void OnGUI()
    {
        if (!_visible) return;
        _windowRect = GUI.Window(948271, _windowRect, DrawWindow, $"CRACK Room Relay v{Plugin.PluginVersion}  (F8)");
    }

    private void DrawWindow(int windowId)
    {
        GUILayout.Space(4);

        if (UpdateChecker.HasUpdate)
        {
            var prevColor = GUI.color;
            GUI.color = UpdateChecker.UpdateStaged
                ? new Color(0.45f, 1f, 0.55f)
                : UpdateChecker.IsRequired ? new Color(1f, 0.45f, 0.45f) : new Color(1f, 0.85f, 0.35f);
            GUILayout.Label(UpdateChecker.UpdateStaged
                ? $"<b>v{UpdateChecker.LatestVersion} staged — restart game to apply!</b>"
                : UpdateChecker.IsRequired
                    ? $"<b>UPDATE REQUIRED: v{UpdateChecker.LatestVersion}</b>"
                    : $"<b>Update available: v{UpdateChecker.LatestVersion}</b>");
            GUI.color = prevColor;
            if (!string.IsNullOrEmpty(UpdateChecker.ReleaseNotes))
                GUILayout.Label(UpdateChecker.ReleaseNotes);
            if (!UpdateChecker.UpdateStaged && !string.IsNullOrEmpty(UpdateChecker.DownloadUrl))
            {
                GUILayout.BeginHorizontal();
                GUI.enabled = !UpdateChecker.IsDownloading;
                if (GUILayout.Button(UpdateChecker.IsDownloading ? "Downloading..." : "Install Update"))
                {
                    var dllPath = typeof(Plugin).Assembly.Location;
                    _ = UpdateChecker.DownloadAndStageAsync(
                        dllPath,
                        s => Plugin.RunOnMainThread(() => Plugin.StatusText = s),
                        Plugin.LogInfo);
                }
                GUI.enabled = true;
                if (GUILayout.Button("Manual Link", GUILayout.Width(96)))
                    Application.OpenURL(UpdateChecker.DownloadUrl);
                GUILayout.EndHorizontal();
            }
            GUILayout.Space(4);
        }

        var useRelay = GUILayout.Toggle(Plugin.UseRoomRelay.Value, "Use Room Relay (bypass Steam lobbies)");
        if (useRelay != Plugin.UseRoomRelay.Value)
            Plugin.UseRoomRelay.Value = useRelay;

        GUILayout.Space(4);
        GUILayout.Label($"Status: {Plugin.StatusText}");

        if (!string.IsNullOrEmpty(Plugin.ActiveRoomCode))
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label($"Room Code: <b>{Plugin.ActiveRoomCode}</b>");
            if (GUILayout.Button("Copy", GUILayout.Width(64)))
                GUIUtility.systemCopyBuffer = Plugin.ActiveRoomCode;
            GUILayout.EndHorizontal();

            if (Plugin.Bridge != null)
                GUILayout.Label($"Mode: {Plugin.Bridge.Mode}");
        }

        GUILayout.Space(6);
        GUILayout.Label("Display Name:");
        GUILayout.BeginHorizontal();
        _nameInput = GUILayout.TextField(_nameInput, 32);
        if (GUILayout.Button("Save", GUILayout.Width(64)))
        {
            Plugin.PlayerName.Value = _nameInput.Trim();
            Plugin.StatusText = $"Name set to '{Plugin.GetEffectivePlayerName()}'";
        }
        GUILayout.EndHorizontal();

        GUILayout.Space(6);
        GUILayout.Label("Join Room Code:");
        GUILayout.BeginHorizontal();
        _joinCode = GUILayout.TextField(_joinCode, 10).ToUpperInvariant();
        GUI.enabled = !Plugin.IsBusy && !NetworkClient.active && !NetworkServer.active;
        if (GUILayout.Button("Join", GUILayout.Width(64)))
            Plugin.JoinRoomAsync(_joinCode);
        GUI.enabled = true;
        GUILayout.EndHorizontal();

        GUILayout.Space(6);
        GUILayout.Label("To host: click any Save Slot in the main menu.");

        GUILayout.Space(6);
        if (!string.IsNullOrEmpty(Plugin.ActiveRoomCode) || NetworkServer.active || NetworkClient.active)
        {
            if (GUILayout.Button("Leave Room / Disconnect"))
            {
                if (NetworkManager.singleton is MyNetworkManager nm)
                    nm.ReturnToMenu();
                _ = Plugin.LeaveRoomAsync();
            }
        }

        if (GUILayout.Button("Close (F8)"))
            _visible = false;

        GUI.DragWindow();
    }
}

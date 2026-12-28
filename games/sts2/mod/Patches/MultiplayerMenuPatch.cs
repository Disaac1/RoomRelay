using Godot;
using HarmonyLib;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer.Connection;
using MegaCrit.Sts2.Core.Nodes.Screens.CharacterSelect;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Platform;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;
using RoomRelay.Client;

namespace Sts2RoomRelay.Patches;

/// <summary>
/// Shared STS2-inspired theme helpers (dark slate/wood, aged gold borders, warm cream text,
/// and the game's own loaded font when available).
/// </summary>
internal static class Sts2Theme
{
    public static readonly Color PanelBg = new(0.085f, 0.095f, 0.125f, 0.94f);
    public static readonly Color InputBg = new(0.055f, 0.062f, 0.082f, 0.95f);
    public static readonly Color GoldBorder = new(0.76f, 0.62f, 0.34f, 0.92f);
    public static readonly Color GoldBright = new(0.96f, 0.85f, 0.56f, 1.0f);
    public static readonly Color CreamText = new(0.93f, 0.89f, 0.80f, 1.0f);
    public static readonly Color MutedText = new(0.74f, 0.72f, 0.66f, 1.0f);
    public static readonly Color GreenButton = new(0.20f, 0.38f, 0.25f, 0.96f);
    public static readonly Color GreenButtonHover = new(0.26f, 0.48f, 0.32f, 0.98f);
    public static readonly Color GoldButton = new(0.32f, 0.26f, 0.15f, 0.96f);
    public static readonly Color GoldButtonHover = new(0.44f, 0.35f, 0.20f, 0.98f);

    public static StyleBoxFlat MakePanelStyle(Color? border = null, int padH = 18, int padV = 12) => new()
    {
        BgColor = PanelBg,
        BorderColor = border ?? GoldBorder,
        BorderWidthLeft = 2,
        BorderWidthRight = 2,
        BorderWidthTop = 2,
        BorderWidthBottom = 2,
        CornerRadiusTopLeft = 6,
        CornerRadiusTopRight = 6,
        CornerRadiusBottomLeft = 6,
        CornerRadiusBottomRight = 6,
        ShadowColor = new Color(0f, 0f, 0f, 0.55f),
        ShadowSize = 8,
        ShadowOffset = new Vector2(0, 3),
        ContentMarginLeft = padH,
        ContentMarginRight = padH,
        ContentMarginTop = padV,
        ContentMarginBottom = padV,
    };

    public static void StyleLineEdit(LineEdit input, Font? font)
    {
        var normal = new StyleBoxFlat
        {
            BgColor = InputBg,
            BorderColor = new Color(0.50f, 0.43f, 0.28f, 0.85f),
            BorderWidthLeft = 2,
            BorderWidthRight = 2,
            BorderWidthTop = 2,
            BorderWidthBottom = 2,
            CornerRadiusTopLeft = 4,
            CornerRadiusTopRight = 4,
            CornerRadiusBottomLeft = 4,
            CornerRadiusBottomRight = 4,
            ContentMarginLeft = 12,
            ContentMarginRight = 12,
            ContentMarginTop = 6,
            ContentMarginBottom = 6,
        };
        var focus = (StyleBoxFlat)normal.Duplicate();
        focus.BorderColor = GoldBright;

        input.AddThemeStyleboxOverride("normal", normal);
        input.AddThemeStyleboxOverride("focus", focus);
        input.AddThemeColorOverride("font_color", CreamText);
        input.AddThemeColorOverride("font_placeholder_color", new Color(0.62f, 0.59f, 0.52f, 0.8f));
        input.AddThemeColorOverride("caret_color", GoldBright);
        input.AddThemeFontSizeOverride("font_size", 18);
        if (font is not null) input.AddThemeFontOverride("font", font);
    }

    public static void StyleButton(Button btn, Color bg, Color hover, Font? font, int fontSize = 18)
    {
        var normal = new StyleBoxFlat
        {
            BgColor = bg,
            BorderColor = GoldBorder,
            BorderWidthLeft = 2,
            BorderWidthRight = 2,
            BorderWidthTop = 2,
            BorderWidthBottom = 2,
            CornerRadiusTopLeft = 5,
            CornerRadiusTopRight = 5,
            CornerRadiusBottomLeft = 5,
            CornerRadiusBottomRight = 5,
            ContentMarginLeft = 14,
            ContentMarginRight = 14,
            ContentMarginTop = 6,
            ContentMarginBottom = 6,
        };
        var hoverBox = (StyleBoxFlat)normal.Duplicate();
        hoverBox.BgColor = hover;
        hoverBox.BorderColor = GoldBright;

        var pressed = (StyleBoxFlat)normal.Duplicate();
        pressed.BgColor = bg.Darkened(0.2f);
        pressed.BorderColor = GoldBright;

        btn.AddThemeStyleboxOverride("normal", normal);
        btn.AddThemeStyleboxOverride("hover", hoverBox);
        btn.AddThemeStyleboxOverride("pressed", pressed);
        btn.AddThemeStyleboxOverride("focus", hoverBox);
        btn.AddThemeColorOverride("font_color", CreamText);
        btn.AddThemeColorOverride("font_hover_color", GoldBright);
        btn.AddThemeColorOverride("font_pressed_color", GoldBright);
        btn.AddThemeFontSizeOverride("font_size", fontSize);
        if (font is not null) btn.AddThemeFontOverride("font", font);
    }

    public static Font? FindGameFont(Node root)
    {
        if (root is Label lbl)
        {
            var f = lbl.GetThemeFont("font");
            if (f is not null) return f;
        }
        foreach (var child in root.GetChildren())
        {
            var found = FindGameFont(child);
            if (found is not null) return found;
        }
        return null;
    }
}

/// <summary>
/// Replaces raw/placeholder names for non-Steam ENet peers (<see cref="PlatformType.None"/>)
/// with clean display names.
/// </summary>
[HarmonyPatch(typeof(PlatformUtil), nameof(PlatformUtil.GetPlayerName))]
public static class PlatformPlayerNamePatch
{
    public static bool Prefix(PlatformType platformType, ulong playerId, ref string __result)
    {
        if (platformType != PlatformType.None || !ModEntry.Config.UseRoomRelay) return true;
        __result = FormatNonSteamName(playerId);
        return false;
    }

    internal static string FormatNonSteamName(ulong playerId)
    {
        var configured = ModEntry.Config.PlayerName;
        if (playerId == 1UL)
        {
            return string.IsNullOrWhiteSpace(configured) ? "Host" : configured;
        }
        if (playerId == RoomRelayUiState.LocalNetId && !string.IsNullOrWhiteSpace(configured))
        {
            return configured;
        }
        if (RoomRelayUiState.LastJoinedPeerName is { Length: > 0 } peerName)
        {
            return peerName;
        }
        return $"Player {(playerId % 900) + 100}";
    }
}

[HarmonyPatch(typeof(PlatformUtil), nameof(PlatformUtil.GetPlayerNameRaw))]
public static class PlatformPlayerNameRawPatch
{
    public static bool Prefix(PlatformType platformType, ulong playerId, ref string __result)
    {
        if (platformType != PlatformType.None || !ModEntry.Config.UseRoomRelay) return true;
        __result = PlatformPlayerNamePatch.FormatNonSteamName(playerId);
        return false;
    }
}

internal static class RoomRelayUiState
{
    public static string? ActiveRoomCode { get; set; }
    public static string LastStatus { get; set; } = "";
    public static string? LastJoinedPeerName { get; set; }
    public static bool IsHostSession { get; set; }
    public static ulong LocalNetId { get; set; }
    public static event Action? Changed;

    public static void SetHostRoom(string code, string status)
    {
        ActiveRoomCode = code;
        LastStatus = status;
        IsHostSession = true;
        Changed?.Invoke();
    }

    public static void SetStatus(string status)
    {
        LastStatus = status;
        Changed?.Invoke();
    }

    public static void NotifyModeChanged() => Changed?.Invoke();

    public static void Clear()
    {
        ActiveRoomCode = null;
        LastStatus = "";
        LastJoinedPeerName = null;
        IsHostSession = false;
        Changed?.Invoke();
    }
}

/// <summary>
/// Adds a compact "Mode: Room Relay / Steam" toggle at the top of the Multiplayer page
/// so players can switch between Steam lobbies and Room Relay / Direct IP anytime.
/// </summary>
[HarmonyPatch(typeof(NMultiplayerSubmenu), nameof(NMultiplayerSubmenu._Ready))]
public static class MultiplayerModeTogglePatch
{
    private const string ToggleNodeName = "Sts2RoomRelayModeToggle";

    public static void Postfix(NMultiplayerSubmenu __instance)
    {
        if (__instance.GetNodeOrNull(ToggleNodeName) is not null) return;

        var gameFont = Sts2Theme.FindGameFont(__instance);

        var btn = new Button
        {
            Name = ToggleNodeName,
            AnchorLeft = 0.5f,
            AnchorRight = 0.5f,
            AnchorTop = 0f,
            AnchorBottom = 0f,
            OffsetLeft = -165f,
            OffsetRight = 165f,
            OffsetTop = 26f,
            OffsetBottom = 68f,
        };

        void RefreshStyle()
        {
            var enabled = ModEntry.Config.UseRoomRelay;
            btn.Text = enabled ? "Mode: Room Relay / Direct IP" : "Mode: Steam Lobbies";
            var bg = enabled ? Sts2Theme.GoldButton : new Color(0.12f, 0.14f, 0.18f, 0.90f);
            var hover = enabled ? Sts2Theme.GoldButtonHover : new Color(0.18f, 0.21f, 0.27f, 0.95f);
            Sts2Theme.StyleButton(btn, bg, hover, gameFont, 16);
        }

        btn.Pressed += () =>
        {
            ModEntry.Config.UseRoomRelay = !ModEntry.Config.UseRoomRelay;
            ModEntry.Config.Save();
            RefreshStyle();
            RoomRelayUiState.NotifyModeChanged();
            ModEntry.Log($"Switched mode to: {(ModEntry.Config.UseRoomRelay ? "Room Relay" : "Steam")}");
        };

        RefreshStyle();
        __instance.AddChild(btn);
    }
}

/// <summary>
/// Cleans up any active host tunnel when returning to the Multiplayer menu (e.g., backing out of a lobby),
/// without affecting transitions from character select into an active run.
/// </summary>
[HarmonyPatch(typeof(NMultiplayerSubmenu), "OnSubmenuShown")]
public static class CleanupHostTunnelOnMenuPatch
{
    public static void Postfix()
    {
        if (!RoomRelayUiState.IsHostSession) return;
        ModEntry.Log("Returned to Multiplayer menu — closing active host tunnel.");
        var old = ModEntry.Tunnel;
        if (old is not null)
        {
            _ = Task.Run(async () =>
            {
                try { await old.DisposeAsync(); } catch { }
            });
        }
        RoomRelayUiState.Clear();
    }
}

/// <summary>
/// Intercepts the existing Host flow (<see cref="NMultiplayerHostSubmenu.StartHostAsync"/>)
/// when Room Relay mode is enabled.
/// </summary>
[HarmonyPatch(typeof(NMultiplayerHostSubmenu), nameof(NMultiplayerHostSubmenu.StartHostAsync))]
public static class NativeHostPatch
{
    private const int DefaultMaxPlayers = 4;

    public static bool Prefix(
        GameMode gameMode,
        bool isCustom,
        Control loadingOverlay,
        NSubmenuStack stack,
        ref Task __result)
    {
        if (!ModEntry.Config.UseRoomRelay) return true; // Use vanilla Steam lobby.
        __result = HostViaRoomRelayAsync(loadingOverlay, stack);
        return false;
    }

    internal static string GetLocalGameVersion()
    {
        try
        {
            var asm = typeof(NMultiplayerSubmenu).Assembly;
            var ver = asm.GetName().Version;
            return ver is null ? "unknown" : $"{ver.Major}.{ver.Minor}.{ver.Build}";
        }
        catch
        {
            return "unknown";
        }
    }

    internal static async Task StartHostTunnelBackgroundAsync()
    {
        try
        {
            var tunnel = ModEntry.ResetTunnel();
            tunnel.StatusChanged += s =>
            {
                ModEntry.Log($"Tunnel status: {s}");
                RoomRelayUiState.SetStatus(s);
            };
            tunnel.PeerNameSynced += name =>
            {
                RoomRelayUiState.LastJoinedPeerName = name;
                ModEntry.Log($"Synced peer name: {name}");
            };

            var code = await tunnel.StartHostSessionAsync(
                maxPlayers: 4,
                meta: new Dictionary<string, object> { ["gameVersion"] = GetLocalGameVersion() }).ConfigureAwait(false);
            ModEntry.Log($"Room code ready: {code}");
            CallOnMainThread(() =>
            {
                DisplayServer.ClipboardSet(code);
                RoomRelayUiState.SetHostRoom(code, $"Copied {code} — waiting for players");
            });
        }
        catch (Exception ex)
        {
            ModEntry.Log($"Host tunnel error: {ex}");
            RoomRelayUiState.SetHostRoom("ERR", $"Relay error: {ex.Message} (Direct IP still active)");
        }
    }

    private static Task HostViaRoomRelayAsync(Control loadingOverlay, NSubmenuStack stack)
    {
        ModEntry.Log("Host button clicked — starting ENet host...");
        try
        {
            var port = (ushort)ModEntry.Config.LocalEnetPort;
            var hostService = new NetHostGameService(PeerVersionInfo.LocalDefault());
            var startErr = hostService.StartENetHost(port, DefaultMaxPlayers);
            if (startErr is not null)
            {
                ModEntry.Log($"ENet host failed: {startErr.Value}");
                RoomRelayUiState.SetStatus($"ENet host failed: {startErr.Value}");
                CallOnMainThread(() => loadingOverlay.Visible = false);
                return Task.CompletedTask;
            }

            ModEntry.Log($"ENet host started on UDP port {port}. Opening character select...");
            RoomRelayUiState.SetHostRoom("...", "Creating room code...");

            CallOnMainThread(() =>
            {
                loadingOverlay.Visible = false;
                try
                {
                    var screen = stack.GetSubmenuType<NCharacterSelectScreen>();
                    screen.InitializeMultiplayerAsHost(hostService, DefaultMaxPlayers);
                    stack.Push(screen);
                    ModEntry.Log("Character select initialized as ENet host.");
                }
                catch (Exception uiEx)
                {
                    ModEntry.Log($"Character select push error: {uiEx}");
                }
            });

            return StartHostTunnelBackgroundAsync();
        }
        catch (Exception ex)
        {
            ModEntry.Log($"Host error: {ex}");
            RoomRelayUiState.SetHostRoom("ERR", $"Relay error: {ex.Message}");
            CallOnMainThread(() => loadingOverlay.Visible = false);
            return Task.CompletedTask;
        }
    }

    internal static void CallOnMainThread(Action action) =>
        Callable.From(action).CallDeferred();
}

/// <summary>
/// Intercepts saved multiplayer run resume (<see cref="NMultiplayerSubmenu.StartHostAsync(SerializableRun)"/>)
/// when Room Relay mode is enabled.
/// </summary>
[HarmonyPatch(typeof(NMultiplayerSubmenu), "StartHostAsync", typeof(SerializableRun))]
public static class NativeLoadHostPatch
{
    private const int DefaultMaxPlayers = 4;
    private static readonly AccessTools.FieldRef<NSubmenu, NSubmenuStack> StackField =
        AccessTools.FieldRefAccess<NSubmenu, NSubmenuStack>("_stack");
    private static readonly AccessTools.FieldRef<NMultiplayerSubmenu, Control> LoadingOverlayField =
        AccessTools.FieldRefAccess<NMultiplayerSubmenu, Control>("_loadingOverlay");

    public static bool Prefix(NMultiplayerSubmenu __instance, SerializableRun run, ref Task __result)
    {
        if (!ModEntry.Config.UseRoomRelay) return true; // Use vanilla Steam lobby.
        __result = LoadHostViaRoomRelayAsync(__instance, run);
        return false;
    }

    private static Task LoadHostViaRoomRelayAsync(NMultiplayerSubmenu menu, SerializableRun run)
    {
        ModEntry.Log("Continue/Load run clicked — starting ENet host...");
        var loadingOverlay = LoadingOverlayField(menu);
        var stack = StackField(menu);

        try
        {
            var port = (ushort)ModEntry.Config.LocalEnetPort;
            var hostService = new NetHostGameService(PeerVersionInfo.LocalDefault());
            var startErr = hostService.StartENetHost(port, DefaultMaxPlayers);
            if (startErr is not null)
            {
                ModEntry.Log($"ENet load host failed: {startErr.Value}");
                RoomRelayUiState.SetStatus($"ENet host failed: {startErr.Value}");
                NativeHostPatch.CallOnMainThread(() => loadingOverlay.Visible = false);
                return Task.CompletedTask;
            }

            RoomRelayUiState.SetHostRoom("...", "Creating room code for saved run...");

            NativeHostPatch.CallOnMainThread(() =>
            {
                loadingOverlay.Visible = false;
                try
                {
                    var screen = stack.GetSubmenuType<NMultiplayerLoadGameScreen>();
                    screen.InitializeAsHost(hostService, run);
                    stack.Push(screen);
                    ModEntry.Log("Load game screen initialized as ENet host.");
                }
                catch (Exception uiEx)
                {
                    ModEntry.Log($"Load game push error: {uiEx}");
                }
            });

            return NativeHostPatch.StartHostTunnelBackgroundAsync();
        }
        catch (Exception ex)
        {
            ModEntry.Log($"Load host error: {ex}");
            RoomRelayUiState.SetHostRoom("ERR", $"Relay error: {ex.Message}");
            NativeHostPatch.CallOnMainThread(() => loadingOverlay.Visible = false);
            return Task.CompletedTask;
        }
    }
}

/// <summary>
/// Shows the Room Code badge on both New Run (<see cref="NCharacterSelectScreen"/>)
/// and Loaded Run (<see cref="NMultiplayerLoadGameScreen"/>) lobby screens.
/// </summary>
[HarmonyPatch(typeof(NMultiplayerLoadGameScreen), nameof(NMultiplayerLoadGameScreen._Ready))]
public static class LoadLobbyRoomCodeBadgePatch
{
    public static void Postfix(NMultiplayerLoadGameScreen __instance)
    {
        LobbyRoomCodeBadgePatch.AttachBadge(__instance);
    }
}

/// <summary>
/// Displays the active room code + Copy button + live P2P/relay status inside the
/// native character select lobby screen when hosting via Room Relay.
/// </summary>
[HarmonyPatch(typeof(NCharacterSelectScreen), nameof(NCharacterSelectScreen._Ready))]
public static class LobbyRoomCodeBadgePatch
{
    private const string BadgeNodeName = "Sts2RoomRelayBadge";

    public static void Postfix(NCharacterSelectScreen __instance) => AttachBadge(__instance);

    internal static void AttachBadge(Control parent)
    {
        if (parent.GetNodeOrNull(BadgeNodeName) is not null) return;

        var gameFont = Sts2Theme.FindGameFont(parent);

        var panel = new PanelContainer
        {
            Name = BadgeNodeName,
            AnchorLeft = 0.5f,
            AnchorRight = 0.5f,
            AnchorTop = 0f,
            AnchorBottom = 0f,
            OffsetLeft = -270f,
            OffsetRight = 270f,
            OffsetTop = 18f,
            OffsetBottom = 92f,
            Visible = false,
        };
        panel.AddThemeStyleboxOverride("panel", Sts2Theme.MakePanelStyle(Sts2Theme.GoldBorder, 16, 8));

        var vbox = new VBoxContainer();
        vbox.AddThemeConstantOverride("separation", 4);
        panel.AddChild(vbox);

        var topRow = new HBoxContainer();
        topRow.AddThemeConstantOverride("separation", 12);
        topRow.Alignment = BoxContainer.AlignmentMode.Center;
        vbox.AddChild(topRow);

        var codeLabel = new Label { Text = "" };
        codeLabel.AddThemeFontSizeOverride("font_size", 22);
        codeLabel.AddThemeColorOverride("font_color", Sts2Theme.GoldBright);
        if (gameFont is not null) codeLabel.AddThemeFontOverride("font", gameFont);
        topRow.AddChild(codeLabel);

        var copyBtn = new Button
        {
            Text = "Copy",
            CustomMinimumSize = new Vector2(76, 30),
        };
        Sts2Theme.StyleButton(copyBtn, Sts2Theme.GoldButton, Sts2Theme.GoldButtonHover, gameFont, 16);
        copyBtn.Pressed += () =>
        {
            var code = RoomRelayUiState.ActiveRoomCode;
            if (!string.IsNullOrEmpty(code))
            {
                DisplayServer.ClipboardSet(code);
                RoomRelayUiState.SetStatus($"Copied {code} to clipboard");
            }
        };
        topRow.AddChild(copyBtn);

        var publicBtn = new Button
        {
            Text = "Private",
            CustomMinimumSize = new Vector2(88, 30),
        };
        void RefreshPublicBtn()
        {
            var isOpen = ModEntry.Tunnel?.IsPublicLobby == true;
            publicBtn.Text = isOpen ? "Public" : "Private";
            var bg = isOpen ? Sts2Theme.GreenButton : new Color(0.14f, 0.16f, 0.21f, 0.94f);
            var hover = isOpen ? Sts2Theme.GreenButtonHover : new Color(0.20f, 0.24f, 0.30f, 0.98f);
            Sts2Theme.StyleButton(publicBtn, bg, hover, gameFont, 16);
        }
        RefreshPublicBtn();
        publicBtn.Pressed += () =>
        {
            var tunnel = ModEntry.Tunnel;
            if (tunnel is null) return;
            var next = !tunnel.IsPublicLobby;
            _ = Task.Run(async () =>
            {
                try
                {
                    await tunnel.SetLobbyOpenAsync(next);
                    NativeHostPatch.CallOnMainThread(() =>
                    {
                        if (GodotObject.IsInstanceValid(publicBtn)) RefreshPublicBtn();
                    });
                }
                catch (Exception ex)
                {
                    ModEntry.Log($"set_open failed: {ex.Message}");
                }
            });
        };
        topRow.AddChild(publicBtn);

        var statusLabel = new Label
        {
            Text = "",
            HorizontalAlignment = HorizontalAlignment.Center,
        };
        statusLabel.AddThemeFontSizeOverride("font_size", 14);
        statusLabel.AddThemeColorOverride("font_color", Sts2Theme.MutedText);
        if (gameFont is not null) statusLabel.AddThemeFontOverride("font", gameFont);
        vbox.AddChild(statusLabel);

        parent.AddChild(panel);

        void Refresh()
        {
            NativeHostPatch.CallOnMainThread(() =>
            {
                if (!GodotObject.IsInstanceValid(panel)) return;
                var show = ModEntry.Config.UseRoomRelay
                    && RoomRelayUiState.IsHostSession
                    && !string.IsNullOrEmpty(RoomRelayUiState.ActiveRoomCode);
                panel.Visible = show;
                if (!show) return;
                codeLabel.Text = $"Room Code: {RoomRelayUiState.ActiveRoomCode}";
                statusLabel.Text = RoomRelayUiState.LastStatus;
            });
        }

        RoomRelayUiState.Changed += Refresh;
        parent.TreeExiting += () => RoomRelayUiState.Changed -= Refresh;
        Refresh();
    }
}

/// <summary>
/// Minimal room-code / direct-IP bar in the bottom-right corner of <see cref="NJoinFriendScreen"/>
/// (clear of the title, teal lobby list, and Refresh button), with auto-submit on paste.
/// Also checks recent (past 7 days) rooms and displays active ones inside the lobby box.
/// </summary>
[HarmonyPatch(typeof(NJoinFriendScreen), nameof(NJoinFriendScreen._Ready))]
public static class NativeJoinScreenPatch
{
    private const string BarNodeName = "Sts2RoomRelayJoinBar";
    private const string RecentRowPrefix = "Sts2RecentRoom_";

    private static readonly AccessTools.FieldRef<NJoinFriendScreen, Control> ButtonContainerField =
        AccessTools.FieldRefAccess<NJoinFriendScreen, Control>("_buttonContainer");
    private static readonly AccessTools.FieldRef<NJoinFriendScreen, Label> NoFriendsLabelField =
        AccessTools.FieldRefAccess<NJoinFriendScreen, Label>("_noFriendsLabel");

    private static LineEdit? _inputBox;
    private static Button? _joinButton;
    private static Label? _statusLabel;
    private static bool _isJoining;
    private static string _lastText = "";

    public static void Postfix(NJoinFriendScreen __instance)
    {
        if (__instance.GetNodeOrNull(BarNodeName) is not null) return;

        var gameFont = Sts2Theme.FindGameFont(__instance);

        var wrapper = new PanelContainer
        {
            Name = BarNodeName,
            AnchorLeft = 1f,
            AnchorRight = 1f,
            AnchorTop = 1f,
            AnchorBottom = 1f,
            OffsetLeft = -346f,
            OffsetRight = -24f,
            OffsetTop = -84f,
            OffsetBottom = -22f,
        };
        wrapper.AddThemeStyleboxOverride("panel", Sts2Theme.MakePanelStyle(Sts2Theme.GoldBorder, 10, 8));

        var inner = new VBoxContainer();
        inner.AddThemeConstantOverride("separation", 6);
        wrapper.AddChild(inner);

        var row = new HBoxContainer();
        row.AddThemeConstantOverride("separation", 8);
        inner.AddChild(row);

        _inputBox = new LineEdit
        {
            PlaceholderText = "Room code",
            SizeFlagsHorizontal = Control.SizeFlags.ExpandFill,
            CustomMinimumSize = new Vector2(0, 38),
        };
        Sts2Theme.StyleLineEdit(_inputBox, gameFont);
        _inputBox.TextSubmitted += text => { _ = OnJoinPressedAsync(__instance, text); };
        _inputBox.TextChanged += newText =>
        {
            var delta = newText.Length - _lastText.Length;
            _lastText = newText;
            // Auto-submit when a valid code or IP:port is pasted into the box.
            if (!_isJoining && delta >= 4 && LooksLikeCompleteTarget(newText))
            {
                _ = OnJoinPressedAsync(__instance, newText);
            }
        };
        row.AddChild(_inputBox);

        _joinButton = new Button
        {
            Text = "Join",
            CustomMinimumSize = new Vector2(78, 38),
        };
        Sts2Theme.StyleButton(_joinButton, Sts2Theme.GreenButton, Sts2Theme.GreenButtonHover, gameFont, 17);
        _joinButton.Pressed += () => _ = OnJoinPressedAsync(__instance, _inputBox?.Text ?? "");
        row.AddChild(_joinButton);

        _statusLabel = new Label
        {
            Text = "",
            HorizontalAlignment = HorizontalAlignment.Right,
            Visible = false,
        };
        _statusLabel.AddThemeFontSizeOverride("font_size", 13);
        _statusLabel.AddThemeColorOverride("font_color", Sts2Theme.MutedText);
        if (gameFont is not null) _statusLabel.AddThemeFontOverride("font", gameFont);
        inner.AddChild(_statusLabel);

        __instance.AddChild(wrapper);

        void RefreshVisibility()
        {
            NativeHostPatch.CallOnMainThread(() =>
            {
                if (GodotObject.IsInstanceValid(wrapper))
                    wrapper.Visible = ModEntry.Config.UseRoomRelay;
            });
        }
        RoomRelayUiState.Changed += RefreshVisibility;
        __instance.TreeExiting += () => RoomRelayUiState.Changed -= RefreshVisibility;
        RefreshVisibility();
    }

    internal static async Task PopulateRecentRoomsAsync(NJoinFriendScreen screen)
    {
        if (!ModEntry.Config.UseRoomRelay) return;

        // 1. Check recent (past 7 days) rooms first so they are prioritized at the top.
        var recent = ModEntry.Config.GetRecentRoomsLastWeek();
        var recentTask = recent.Count > 0
            ? Task.WhenAll(recent.Select(r => SignalingClient.GetRoomStatusAsync(ModEntry.Config.RelayServerUrl, "sts2", r.Code)))
            : Task.FromResult(Array.Empty<RoomStatusResponse?>());

        // 2. Fetch open public lobbies in parallel.
        var openTask = SignalingClient.ListOpenLobbiesAsync(ModEntry.Config.RelayServerUrl, "sts2");

        await Task.WhenAll(recentTask, openTask).ConfigureAwait(false);

        var recentActive = recentTask.Result
            .Where(r => r is { Active: true })
            .Cast<RoomStatusResponse>()
            .ToList();
        var recentCodes = new HashSet<string>(recentActive.Select(r => r.Code), StringComparer.OrdinalIgnoreCase);

        var publicOnly = openTask.Result.Rows
            .Where(row => !recentCodes.Contains(row.Code))
            .ToList();

        NativeHostPatch.CallOnMainThread(() =>
        {
            if (!GodotObject.IsInstanceValid(screen)) return;
            var container = ButtonContainerField(screen);
            var noFriends = NoFriendsLabelField(screen);
            if (!GodotObject.IsInstanceValid(container)) return;

            foreach (var child in container.GetChildren())
            {
                if (child.Name.ToString().StartsWith(RecentRowPrefix, StringComparison.Ordinal))
                {
                    child.QueueFree();
                }
            }

            if (recentActive.Count == 0 && publicOnly.Count == 0) return;

            var gameFont = Sts2Theme.FindGameFont(screen);
            if (GodotObject.IsInstanceValid(noFriends)) noFriends.Visible = false;

            // Recent lobbies FIRST (highlighted in gold).
            foreach (var room in recentActive)
            {
                var host = string.IsNullOrWhiteSpace(room.HostName) ? "Host" : room.HostName;
                var btn = new Button
                {
                    Name = $"{RecentRowPrefix}R_{room.Code}",
                    Text = $"★ {host}  •  {room.Code}  ({room.Players}/{room.MaxPlayers})",
                    CustomMinimumSize = new Vector2(390, 48),
                };
                Sts2Theme.StyleButton(btn, Sts2Theme.GoldButton, Sts2Theme.GoldButtonHover, gameFont, 19);
                var code = room.Code;
                btn.Pressed += () => _ = OnJoinPressedAsync(screen, code);
                container.AddChild(btn);
            }

            // Open public lobbies BELOW recent rooms (subtle slate/teal style).
            var publicBg = new Color(0.11f, 0.22f, 0.25f, 0.94f);
            var publicHover = new Color(0.15f, 0.30f, 0.34f, 0.98f);
            foreach (var row in publicOnly)
            {
                var host = string.IsNullOrWhiteSpace(row.Name) ? "Host" : row.Name;
                var btn = new Button
                {
                    Name = $"{RecentRowPrefix}P_{row.Code}",
                    Text = $"{host}  •  {row.Code}  ({row.Members}/{row.Max})",
                    CustomMinimumSize = new Vector2(390, 44),
                };
                Sts2Theme.StyleButton(btn, publicBg, publicHover, gameFont, 17);
                var code = row.Code;
                btn.Pressed += () => _ = OnJoinPressedAsync(screen, code);
                container.AddChild(btn);
            }
        });
    }

    private static bool LooksLikeCompleteTarget(string raw)
    {
        var s = NormalizeInput(raw);
        if (s.Length == 5 && s.All(char.IsLetterOrDigit)) return true;
        return s.Contains(':') && s.Contains('.');
    }

    private static string NormalizeInput(string raw)
    {
        var trimmed = raw.Trim();
        if (trimmed.Contains('.') || trimmed.Contains(':')) return trimmed;
        // Strip spaces, dashes, and invisible characters from pasted room codes.
        return new string(trimmed.Where(char.IsLetterOrDigit).ToArray()).ToUpperInvariant();
    }

    private static async Task OnJoinPressedAsync(NJoinFriendScreen screen, string rawInput)
    {
        if (_isJoining) return;
        var raw = NormalizeInput(rawInput);
        if (string.IsNullOrEmpty(raw))
        {
            SetStatus("Enter a room code.");
            return;
        }

        SetBusy(true, "Connecting...");
        RoomRelayUiState.Clear();

        try
        {
            string targetIp;
            ushort targetPort;

            if (raw.Contains('.') || raw.Contains(':'))
            {
                ParseIpPort(raw, (ushort)ModEntry.Config.LocalEnetPort, out targetIp, out targetPort);
                SetStatus($"Connecting to {targetIp}:{targetPort}...");
            }
            else
            {
                var code = raw.ToUpperInvariant();
                var localVer = NativeHostPatch.GetLocalGameVersion();
                var status = await SignalingClient.GetRoomStatusAsync(ModEntry.Config.RelayServerUrl, "sts2", code);
                if (status is { Active: true } &&
                    status.Meta is not null &&
                    status.Meta.TryGetValue("gameVersion", out var hostVerEl) &&
                    hostVerEl.ValueKind == System.Text.Json.JsonValueKind.String)
                {
                    var hostVer = hostVerEl.GetString();
                    if (!string.IsNullOrWhiteSpace(hostVer) && !string.Equals(hostVer, localVer, StringComparison.OrdinalIgnoreCase))
                    {
                        SetBusy(false, $"Version mismatch: host is {hostVer}, you are {localVer}");
                        ModEntry.Log($"Blocked join to {code}: version mismatch (host={hostVer}, local={localVer})");
                        return;
                    }
                }

                SetStatus($"Joining {code}...");
                var tunnel = ModEntry.ResetTunnel();
                tunnel.StatusChanged += SetStatus;
                var localPort = await tunnel.StartClientSessionAsync(code);
                targetIp = "127.0.0.1";
                targetPort = (ushort)localPort;
                ModEntry.Config.RecordRecentRoom(code, status?.HostName ?? RoomRelayUiState.LastJoinedPeerName ?? "Recent Host");
            }

            var localNetId = GenerateLocalNetId();
            RoomRelayUiState.LocalNetId = localNetId;
            var initializer = new ENetClientConnectionInitializer(localNetId, targetIp, targetPort);
            await screen.JoinGameAsync(initializer);
            SetBusy(false, "");
        }
        catch (Exception ex)
        {
            ModEntry.Log($"Join error: {ex}");
            SetBusy(false, $"Failed: {ex.Message}");
        }
    }

    private static void ParseIpPort(string input, ushort defaultPort, out string ip, out ushort port)
    {
        var idx = input.LastIndexOf(':');
        if (idx > 0 && idx < input.Length - 1 && ushort.TryParse(input[(idx + 1)..], out var parsedPort))
        {
            ip = input[..idx].Trim('[', ']', ' ');
            port = parsedPort;
            return;
        }
        ip = input.Trim();
        port = defaultPort;
    }

    private static ulong GenerateLocalNetId()
    {
        var id = BitConverter.ToUInt64(Guid.NewGuid().ToByteArray(), 0);
        return id == 0 ? 1UL : id;
    }

    private static void SetBusy(bool busy, string status)
    {
        _isJoining = busy;
        NativeHostPatch.CallOnMainThread(() =>
        {
            if (_joinButton is not null && GodotObject.IsInstanceValid(_joinButton)) _joinButton.Disabled = busy;
            if (_statusLabel is not null && GodotObject.IsInstanceValid(_statusLabel))
            {
                _statusLabel.Text = status;
                _statusLabel.Visible = !string.IsNullOrEmpty(status);
            }
        });
    }

    private static void SetStatus(string status) =>
        NativeHostPatch.CallOnMainThread(() =>
        {
            if (_statusLabel is not null && GodotObject.IsInstanceValid(_statusLabel))
            {
                _statusLabel.Text = status;
                _statusLabel.Visible = !string.IsNullOrEmpty(status);
            }
        });
}

/// <summary>
/// Hooks the existing Refresh / ShowFriends flow on <see cref="NJoinFriendScreen"/>
/// to also show active rooms from players you played with in the past week.
/// </summary>
[HarmonyPatch(typeof(NJoinFriendScreen), "ShowFriends")]
public static class ShowRecentRoomsPatch
{
    public static void Postfix(NJoinFriendScreen __instance)
    {
        _ = NativeJoinScreenPatch.PopulateRecentRoomsAsync(__instance);
    }
}

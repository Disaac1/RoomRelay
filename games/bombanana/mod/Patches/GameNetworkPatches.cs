using HarmonyLib;

namespace BombananaRoomRelay.Patches;

[HarmonyPatch(typeof(GameNetworkManager))]
internal static class GameNetworkPatches
{
    /// <summary>
    /// Override local player display name in-game (replaces the default "Goldberg" name without editing ini files).
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.GetLocalSteamName))]
    [HarmonyPrefix]
    private static bool Prefix_GetLocalSteamName(ref string __result)
    {
        var custom = Plugin.GetEffectivePlayerName();
        if (!string.IsNullOrWhiteSpace(custom))
        {
            __result = custom;
            return false;
        }
        return true;
    }

    /// <summary>
    /// Return a unique per-instance pseudo-SteamId when Room Relay is enabled so peers
    /// sharing the default Goldberg account_steamid never hit JOIN_DUPLICATE_PLAYER.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.TryGetLocalSteamId))]
    [HarmonyPrefix]
    private static bool Prefix_TryGetLocalSteamId(out ulong steamId, ref bool __result)
    {
        if (!Plugin.UseRoomRelay.Value)
        {
            steamId = 0UL;
            return true;
        }
        steamId = Plugin.SessionPeerSteamId;
        __result = true;
        return false;
    }

    /// <summary>
    /// Redirect Host() through Room Relay + UnityTransport when UseRoomRelay is enabled.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.Host))]
    [HarmonyPrefix]
    private static bool Prefix_Host(bool isPrivate)
    {
        if (!Plugin.UseRoomRelay.Value) return true;
        Plugin.StartRelayHost(isPrivate);
        return false;
    }

    /// <summary>
    /// Redirect JoinLobbyByCode() through Room Relay + UnityTransport when UseRoomRelay is enabled.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.JoinLobbyByCode))]
    [HarmonyPrefix]
    private static bool Prefix_JoinLobbyByCode(string code)
    {
        if (!Plugin.UseRoomRelay.Value) return true;
        Plugin.StartRelayClient(code);
        return false;
    }

    /// <summary>
    /// Return active room-relay code to LobbyUI and other game UI callers.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.GetLobbyCode))]
    [HarmonyPrefix]
    private static bool Prefix_GetLobbyCode(ref string __result)
    {
        if (!Plugin.UseRoomRelay.Value || string.IsNullOrEmpty(Plugin.ActiveRoomCode))
            return true;
        __result = Plugin.ActiveRoomCode;
        return false;
    }

    /// <summary>
    /// Allow incoming connections when hosting via Room Relay (there is no Steam lobby ID to match).
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.IsConnectionFromCurrentLobby))]
    [HarmonyPrefix]
    private static bool Prefix_IsConnectionFromCurrentLobby(ref bool __result, ref string detail)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge is null)
            return true;
        detail = "room-relay";
        __result = true;
        return false;
    }

    /// <summary>
    /// Ensure client transitions to the Lobby UI when connected via Room Relay.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.Callback_ServerClientConnected))]
    [HarmonyPostfix]
    private static void Postfix_Callback_ServerClientConnected(ulong clientId)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge is null)
            return;
        var lh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
        Plugin.LogInfo($"Callback_ServerClientConnected clientId={clientId}, players={(lh?.Players != null ? lh.Players.Count : -1)}");
    }

    [HarmonyPatch(nameof(GameNetworkManager.Callback_ClientConnected))]
    [HarmonyPostfix]
    private static void Postfix_Callback_ClientConnected(GameNetworkManager __instance, ulong clientId)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge is null || Plugin.Bridge.IsHost)
            return;
        Plugin.LogInfo($"Relay Client connected (clientId={clientId}), invoking OnConnectedLobby");
        __instance.OnConnectedLobby?.Invoke();
    }

    [HarmonyPatch(nameof(GameNetworkManager.Callback_ClientDisconnected))]
    [HarmonyPostfix]
    private static void Postfix_Callback_ClientDisconnected(ulong clientId)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge is null)
            return;
        var reason = Unity.Netcode.NetworkManager.Singleton?.DisconnectReason ?? "";
        Plugin.LogWarn($"Callback_ClientDisconnected clientId={clientId} reason='{reason}'");
    }

    [HarmonyPatch(nameof(GameNetworkManager.Callback_ClientConnectionApproval))]
    [HarmonyPostfix]
    private static void Postfix_Callback_ClientConnectionApproval(
        Unity.Netcode.NetworkManager.ConnectionApprovalRequest request,
        Unity.Netcode.NetworkManager.ConnectionApprovalResponse response)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge is null)
            return;
        Plugin.LogInfo($"ConnectionApproval clientId={request.ClientNetworkId} approved={response.Approved} reason='{response.Reason}'");
    }

    /// <summary>
    /// Clean up the Room Relay tunnel when the game disconnects.
    /// </summary>
    [HarmonyPatch(nameof(GameNetworkManager.Disconnect))]
    [HarmonyPostfix]
    private static void Postfix_Disconnect()
    {
        if (Plugin.Bridge is not null)
        {
            _ = Plugin.ShutdownRelayAsync();
            Plugin.StatusText = "Disconnected";
        }
    }
}

[HarmonyPatch(typeof(Bombanana.UI.MenuUI))]
internal static class MenuUiPatches
{
    private const string NameRowElementName = "room-relay-name-row";

    /// <summary>
    /// Inject a native UI Toolkit NAME input row into the PLAY panel matching BOMBANANA's comic theme.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.MenuUI.Button_OpenPlayMenu))]
    [HarmonyPostfix]
    private static void Postfix_Button_OpenPlayMenu(Bombanana.UI.MenuUI __instance)
    {
        EnsureNameField(__instance);
    }

    private static UnityEngine.UIElements.VisualElement? FindByName(UnityEngine.UIElements.VisualElement root, string name)
    {
        if (root.name == name) return root;
        for (var i = 0; i < root.childCount; i++)
        {
            var found = FindByName(root[i], name);
            if (found != null) return found;
        }
        return null;
    }

    private static void EnsureNameField(Bombanana.UI.MenuUI menu)
    {
        try
        {
            var qpBtn = menu.quickPlayButton;
            var qpRow = qpBtn?.parent;
            // If quickPlayButton is inside a button stack, walk up to the row holding both Quick Play and EN dropdown.
            if (qpRow != null && menu.quickPlayLanguageButton != null && !qpRow.Contains(menu.quickPlayLanguageButton))
                qpRow = qpRow.parent;

            var hostContainer = qpRow ?? menu.playMenuPanel;
            if (hostContainer == null) return;

            var existing = FindByName(hostContainer, NameRowElementName);
            if (existing != null)
            {
                for (var i = 0; i < existing.childCount; i++)
                {
                    if (existing[i].TryCast<UnityEngine.UIElements.TextField>() is { } existingInput)
                    {
                        existingInput.SetValueWithoutNotify(Plugin.GetEffectivePlayerName());
                        break;
                    }
                }
                return;
            }

            // Build comic-styled row matching the PLAY menu (orange badge + cream input + navy outline).
            var navy = new UnityEngine.Color(0.07f, 0.10f, 0.24f, 1f);
            var orange = new UnityEngine.Color(0.96f, 0.45f, 0.08f, 1f);
            var cream = new UnityEngine.Color(1f, 0.97f, 0.91f, 1f);

            var row = new UnityEngine.UIElements.VisualElement
            {
                name = NameRowElementName,
            };
            row.style.flexDirection = UnityEngine.UIElements.FlexDirection.Row;
            row.style.alignItems = UnityEngine.UIElements.Align.Center;
            row.style.justifyContent = UnityEngine.UIElements.Justify.SpaceBetween;
            row.style.position = UnityEngine.UIElements.Position.Relative;
            row.style.marginTop = 0;
            row.style.marginBottom = 0;
            row.style.marginLeft = 0;
            row.style.marginRight = 0;
            row.style.width = new UnityEngine.UIElements.Length(100, UnityEngine.UIElements.LengthUnit.Percent);
            row.style.height = new UnityEngine.UIElements.Length(100, UnityEngine.UIElements.LengthUnit.Percent);
            row.style.flexGrow = 1;
            row.style.backgroundColor = UnityEngine.Color.clear;
            row.style.borderTopWidth = 0;
            row.style.borderBottomWidth = 0;
            row.style.borderLeftWidth = 0;
            row.style.borderRightWidth = 0;
            row.style.paddingLeft = 0;
            row.style.paddingRight = 0;

            var badge = new UnityEngine.UIElements.Label("NAME");
            badge.style.backgroundColor = orange;
            badge.style.color = cream;
            badge.style.fontSize = 32;
            badge.style.unityFontStyleAndWeight = UnityEngine.FontStyle.Bold;
            badge.style.unityTextAlign = UnityEngine.TextAnchor.MiddleCenter;
            badge.style.height = new UnityEngine.UIElements.Length(100, UnityEngine.UIElements.LengthUnit.Percent);
            badge.style.paddingLeft = 24;
            badge.style.paddingRight = 24;
            badge.style.marginRight = 5;
            badge.style.borderTopLeftRadius = 3;
            badge.style.borderBottomLeftRadius = 3;
            badge.style.unityTextOutlineWidth = 2f;
            badge.style.unityTextOutlineColor = navy;

            // Reuse the game's own hand-drawn comic button background & halftone art!
            if (qpBtn != null)
            {
                var bg = qpBtn.resolvedStyle.backgroundImage;
                if (bg.texture != null || bg.sprite != null || bg.vectorImage != null)
                {
                    badge.style.backgroundImage = bg;
                    badge.style.backgroundColor = UnityEngine.Color.clear;
                    badge.style.unityBackgroundScaleMode = UnityEngine.ScaleMode.StretchToFill;
                }
            }

            var nameInput = new UnityEngine.UIElements.TextField
            {
                maxLength = 24,
                value = Plugin.GetEffectivePlayerName(),
            };
            nameInput.style.flexGrow = 1;
            nameInput.style.height = new UnityEngine.UIElements.Length(100, UnityEngine.UIElements.LengthUnit.Percent);
            nameInput.style.marginLeft = 0;
            nameInput.style.marginRight = 0;
            nameInput.style.marginTop = 0;
            nameInput.style.marginBottom = 0;
            nameInput.style.backgroundColor = UnityEngine.Color.clear;
            nameInput.style.borderTopWidth = 0;
            nameInput.style.borderBottomWidth = 0;
            nameInput.style.borderLeftWidth = 0;
            nameInput.style.borderRightWidth = 0;

            // Match the game's comic font & subtle hand-drawn text style.
            var codeInput = menu.lobbyCodeInput;
            if (codeInput != null)
            {
                var fontDef = codeInput.resolvedStyle.unityFontDefinition;
                if (fontDef.font != null || fontDef.fontAsset != null)
                {
                    badge.style.unityFontDefinition = fontDef;
                    nameInput.style.unityFontDefinition = fontDef;
                }

                // Reuse the hand-drawn white paper texture from the ENTER CODE box if available.
                var inputBg = codeInput.resolvedStyle.backgroundImage;
                if (inputBg.texture == null && inputBg.sprite == null && codeInput.parent != null)
                    inputBg = codeInput.parent.resolvedStyle.backgroundImage;
                if (inputBg.texture != null || inputBg.sprite != null || inputBg.vectorImage != null)
                {
                    nameInput.style.backgroundImage = inputBg;
                    nameInput.style.unityBackgroundScaleMode = UnityEngine.ScaleMode.StretchToFill;
                }
            }

            // Copy chunky comic font outline/letter-spacing from the native LOBBY LIST button label.
            var listBtn = menu.listRoomsButton;
            if (listBtn != null)
            {
                var listFont = listBtn.resolvedStyle.unityFontDefinition;
                if (listFont.font != null || listFont.fontAsset != null)
                    badge.style.unityFontDefinition = listFont;
                badge.style.letterSpacing = listBtn.resolvedStyle.letterSpacing;
            }

            // Style inner text-input element of UI Toolkit TextField.
            var textEl = FindByName(nameInput, "unity-text-input");
            if (textEl != null)
            {
                textEl.style.backgroundColor = UnityEngine.Color.clear;
                textEl.style.color = navy;
                textEl.style.fontSize = 30;
                textEl.style.unityFontStyleAndWeight = UnityEngine.FontStyle.Bold;
                textEl.style.borderTopWidth = 0;
                textEl.style.borderBottomWidth = 0;
                textEl.style.borderLeftWidth = 0;
                textEl.style.borderRightWidth = 0;
                textEl.style.paddingLeft = 28;
                textEl.style.paddingRight = 56;
                textEl.style.unityTextAlign = UnityEngine.TextAnchor.MiddleLeft;
                textEl.style.borderTopRightRadius = 3;
                textEl.style.borderBottomRightRadius = 3;
            }

            // Slight hand-drawn comic tilt like the native rows.
            row.style.rotate = new UnityEngine.UIElements.Rotate(UnityEngine.UIElements.Angle.Degrees(-0.5f));

            // Save on focus out (and live) so friends never have to click a separate Save button.
            nameInput.RegisterCallback<UnityEngine.UIElements.FocusOutEvent>(
                (UnityEngine.UIElements.EventCallback<UnityEngine.UIElements.FocusOutEvent>)(_ =>
                {
                    var val = nameInput.value?.Trim() ?? "";
                    if (!string.IsNullOrEmpty(val) && Plugin.PlayerName.Value != val)
                    {
                        Plugin.PlayerName.Value = val;
                        Plugin.LogInfo($"PlayerName saved to '{val}'");
                    }
                }));

            nameInput.RegisterCallback<UnityEngine.UIElements.ChangeEvent<string>>(
                (UnityEngine.UIElements.EventCallback<UnityEngine.UIElements.ChangeEvent<string>>)(evt =>
                {
                    var val = evt.newValue?.Trim() ?? "";
                    if (!string.IsNullOrEmpty(val))
                        Plugin.PlayerName.Value = val;
                }));

            row.Add(badge);
            row.Add(nameInput);

            // Hide original QUICK PLAY | EN children and fill qpRow 100% with our NAME bar.
            if (qpRow != null)
            {
                for (var i = 0; i < qpRow.childCount; i++)
                    qpRow[i].style.display = UnityEngine.UIElements.DisplayStyle.None;
                qpRow.Add(row);
            }
            else
            {
                hostContainer.Add(row);
            }

            Plugin.LogInfo("Mounted themed NAME field directly inside QUICK PLAY row.");
        }
        catch (Exception ex)
        {
            Plugin.LogWarn($"EnsureNameField failed: {ex.Message}");
        }
    }

    /// <summary>
    /// Intercept the in-game "JOIN BY CODE" button directly so it skips Steam's lobby search.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.MenuUI.Button_JoinByCode))]
    [HarmonyPrefix]
    private static bool Prefix_Button_JoinByCode(Bombanana.UI.MenuUI __instance)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        var code = __instance.lobbyCodeInput?.value?.Trim().ToUpperInvariant() ?? "";
        Plugin.LogInfo($"MenuUI.Button_JoinByCode intercepted: code='{code}'");
        if (string.IsNullOrEmpty(code))
        {
            Plugin.StatusText = "Enter a room code first";
            return false;
        }

        Plugin.StartRelayClient(code);
        return false;
    }
}

[HarmonyPatch(typeof(Bombanana.UI.NewLobbyUI))]
internal static class NewLobbyUiPatches
{
    /// <summary>
    /// Ensure the active NewLobbyUI join code display shows our Room Relay code instead of staying hidden.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.NewLobbyUI.SetupLobbyCode))]
    [HarmonyPostfix]
    private static void Postfix_SetupLobbyCode(Bombanana.UI.NewLobbyUI __instance)
    {
        ApplyRoomCode(__instance);
    }

    [HarmonyPatch(nameof(Bombanana.UI.NewLobbyUI.ApplyLobbyCodeVisibility))]
    [HarmonyPostfix]
    private static void Postfix_ApplyLobbyCodeVisibility(Bombanana.UI.NewLobbyUI __instance)
    {
        ApplyRoomCode(__instance);
    }

    [HarmonyPatch(nameof(Bombanana.UI.NewLobbyUI.Refresh))]
    [HarmonyPostfix]
    private static void Postfix_Refresh(Bombanana.UI.NewLobbyUI __instance)
    {
        ApplyRoomCode(__instance);
    }

    private static void ApplyRoomCode(Bombanana.UI.NewLobbyUI ui)
    {
        if (!Plugin.UseRoomRelay.Value || string.IsNullOrEmpty(Plugin.ActiveRoomCode))
            return;

        if (ui.lobbyCodeContainer != null)
        {
            ui.lobbyCodeContainer.style.display = UnityEngine.UIElements.DisplayStyle.Flex;
            ui.lobbyCodeContainer.style.visibility = UnityEngine.UIElements.Visibility.Visible;
        }

        if (ui.lobbyCodeSizer != null)
            ui.lobbyCodeSizer.text = Plugin.ActiveRoomCode;

        if (ui.lobbyCodeLabel != null)
            ui.lobbyCodeLabel.text = ui.lobbyCodeHidden
                ? new string('•', Plugin.ActiveRoomCode.Length)
                : Plugin.ActiveRoomCode;

        // Hide Steam-only INVITE button inside the lobby.
        if (ui.inviteButton != null)
            ui.inviteButton.style.display = UnityEngine.UIElements.DisplayStyle.None;
    }
}

[HarmonyPatch(typeof(Bombanana.UI.LobbyBrowserUI))]
internal static class LobbyBrowserUiPatches
{
    private static readonly List<RoomRelay.Client.OpenLobbyRow> CachedLobbies = new();
    private static int SelectedLobbyIndex = 0;
    private static IntPtr _hookedJoinBtnPtr = IntPtr.Zero;

    /// <summary>
    /// Populate the native LOBBY LIST from room-relay's GET /api/v2/bombanana/lobbies endpoint.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.RefreshLobbies))]
    [HarmonyPrefix]
    private static bool Prefix_RefreshLobbies(Bombanana.UI.LobbyBrowserUI __instance)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        if (__instance.isRefreshing)
            return false;

        __instance.isRefreshing = true;
        var ui = __instance;

        _ = Task.Run(async () =>
        {
            try
            {
                var res = await RoomRelay.Client.SignalingClient.ListOpenLobbiesAsync(Plugin.RelayServerUrl.Value, "bombanana");
                Plugin.LogInfo($"Fetched {res.Rows.Count} open room-relay lobbies.");
                Plugin.RunOnMainThread(() =>
                {
                    try
                    {
                        if (ui == null) return;
                        CachedLobbies.Clear();
                        CachedLobbies.AddRange(res.Rows);

                        var list = ui.allEntries;
                        if (list == null)
                        {
                            ui.isRefreshing = false;
                            return;
                        }
                        list.Clear();
                        foreach (var row in res.Rows)
                        {
                            // Keep placeholder LobbyBrowserEntry aligned by index; BindRow renders real values cleanly.
                            var entry = new LobbyBrowserEntry();
                            entry.Name = string.IsNullOrWhiteSpace(row.Name) ? row.Code : $"{row.Name}'s Room";
                            entry.JoinCode = row.Code;
                            entry.Language = string.IsNullOrWhiteSpace(row.Lang) ? "en" : row.Lang;
                            entry.Country = "";
                            entry.MemberCount = Math.Max(1, row.Members);
                            entry.MaxMembers = row.Max > 0 ? row.Max : 3;
                            entry.PingMs = 0;
                            entry.InGame = false;
                            list.Add(entry);
                        }
                        ui.allEntries = list;
                        ui.isRefreshing = false;
                        ui.lastRefreshCompletedAt = UnityEngine.Time.unscaledTime;
                        ui.ApplyFilters();
                    }
                    catch (Exception ex)
                    {
                        Plugin.LogWarn($"Failed updating LobbyBrowserUI: {ex.Message}");
                        if (ui != null) ui.isRefreshing = false;
                    }
                });
            }
            catch (Exception ex)
            {
                Plugin.LogWarn($"ListOpenLobbiesAsync failed: {ex.Message}");
                Plugin.RunOnMainThread(() =>
                {
                    if (ui != null) ui.isRefreshing = false;
                });
            }
        });

        return false;
    }

    /// <summary>
    /// Override row labels cleanly from our managed CachedLobbies list to avoid IL2CPP struct-offset quirks.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.BindRow))]
    [HarmonyPostfix]
    private static void Postfix_BindRow(Bombanana.UI.LobbyBrowserUI __instance, UnityEngine.UIElements.VisualElement row, int index)
    {
        if (!Plugin.UseRoomRelay.Value || row == null || index < 0 || index >= CachedLobbies.Count)
            return;

        var data = CachedLobbies[index];
        var labels = new List<UnityEngine.UIElements.Label>();
        CollectLabels(row, labels);

        var displayName = string.IsNullOrWhiteSpace(data.Name) ? data.Code : $"{data.Name}'s Room";
        var playersText = $"{Math.Max(1, data.Members)}/{(data.Max > 0 ? data.Max : 3)}";
        var langText = string.IsNullOrWhiteSpace(data.Lang) ? "EN" : data.Lang.ToUpperInvariant();
        var codeText = data.Code;

        if (labels.Count >= 1) labels[0].text = displayName;
        if (labels.Count >= 2) labels[1].text = playersText;
        if (labels.Count >= 3) labels[2].text = langText;
        if (labels.Count >= 4) labels[3].text = codeText;
        for (var i = 0; i < labels.Count; i++)
            labels[i].style.opacity = 1f;
        row.style.opacity = 1f;

        RenamePingHeader(__instance);
        EnsureJoinButtonHook(__instance);

        // Highlight selected row and make single-click select reliably.
        if (index == SelectedLobbyIndex)
            row.style.backgroundColor = new UnityEngine.Color(0.96f, 0.78f, 0.25f, 0.45f);
        else
            row.style.backgroundColor = UnityEngine.Color.clear;

        var capturedUi = __instance;
        var capturedIndex = index;
        row.RegisterCallback<UnityEngine.UIElements.PointerDownEvent>(
            (UnityEngine.UIElements.EventCallback<UnityEngine.UIElements.PointerDownEvent>)(_ =>
            {
                SelectedLobbyIndex = capturedIndex;
                try
                {
                    capturedUi.lobbyList?.SetSelection(capturedIndex);
                    capturedUi.lobbyList?.RefreshItems();
                    if (capturedUi.joinButton != null)
                    {
                        capturedUi.joinButton.SetEnabled(true);
                        capturedUi.joinButton.style.opacity = 1f;
                    }
                }
                catch { }
            }));
    }

    private static void CollectLabels(UnityEngine.UIElements.VisualElement el, List<UnityEngine.UIElements.Label> outList)
    {
        if (el.TryCast<UnityEngine.UIElements.Label>() is { } lbl)
            outList.Add(lbl);
        for (var i = 0; i < el.childCount; i++)
            CollectLabels(el[i], outList);
    }

    private static void RenamePingHeader(Bombanana.UI.LobbyBrowserUI ui)
    {
        try
        {
            var root = ui.lobbyList?.parent;
            while (root?.parent != null) root = root.parent;
            if (root == null) return;
            RenamePingRecursive(root);
        }
        catch { }
    }

    private static void RenamePingRecursive(UnityEngine.UIElements.VisualElement el)
    {
        if (el.TryCast<UnityEngine.UIElements.TextElement>() is { } te &&
            !string.IsNullOrEmpty(te.text) &&
            te.text.TrimStart().StartsWith("PING", StringComparison.OrdinalIgnoreCase))
        {
            te.text = "CODE";
        }
        for (var i = 0; i < el.childCount; i++)
            RenamePingRecursive(el[i]);
    }

    private static void EnsureJoinButtonHook(Bombanana.UI.LobbyBrowserUI ui)
    {
        var btn = ui.joinButton;
        if (btn == null) return;
        btn.SetEnabled(true);
        btn.pickingMode = UnityEngine.UIElements.PickingMode.Position;
        btn.style.opacity = 1f;

        if (_hookedJoinBtnPtr == btn.Pointer) return;
        _hookedJoinBtnPtr = btn.Pointer;

        btn.RegisterCallback<UnityEngine.UIElements.ClickEvent>(
            (UnityEngine.UIElements.EventCallback<UnityEngine.UIElements.ClickEvent>)(evt =>
            {
                if (!Plugin.UseRoomRelay.Value || CachedLobbies.Count == 0) return;
                var idx = Math.Clamp(SelectedLobbyIndex, 0, CachedLobbies.Count - 1);
                var code = CachedLobbies[idx].Code;
                Plugin.LogInfo($"JOIN ClickEvent fired: idx={idx}, code='{code}'");
                evt.StopPropagation();
                Plugin.StartRelayClient(code);
            }));
    }

    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.RefreshStaticTexts))]
    [HarmonyPostfix]
    private static void Postfix_RefreshStaticTexts(Bombanana.UI.LobbyBrowserUI __instance)
    {
        if (!Plugin.UseRoomRelay.Value) return;
        RenamePingHeader(__instance);
        EnsureJoinButtonHook(__instance);
    }

    /// <summary>
    /// Enable the native JOIN button whenever room-relay lobbies are listed (bypasses broken IL2CPP IsJoinable check).
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.UpdateJoinButton))]
    [HarmonyPostfix]
    private static void Postfix_UpdateJoinButton(Bombanana.UI.LobbyBrowserUI __instance)
    {
        if (!Plugin.UseRoomRelay.Value || CachedLobbies.Count == 0)
            return;

        EnsureJoinButtonHook(__instance);
    }

    /// <summary>
    /// Join selected row from CachedLobbies directly via Room Relay code.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.Button_Join))]
    [HarmonyPrefix]
    private static bool Prefix_Button_Join(Bombanana.UI.LobbyBrowserUI __instance)
    {
        if (!Plugin.UseRoomRelay.Value || CachedLobbies.Count == 0)
            return true;

        var idx = SelectedLobbyIndex;
        if (idx < 0 || idx >= CachedLobbies.Count)
            idx = __instance.lobbyList?.selectedIndex ?? 0;
        if (idx < 0 || idx >= CachedLobbies.Count)
            idx = 0;

        var code = CachedLobbies[idx].Code;
        Plugin.LogInfo($"LobbyBrowserUI.Button_Join intercepted: idx={idx}, code='{code}'");
        Plugin.StartRelayClient(code);
        return false;
    }

    /// <summary>
    /// Join selected LobbyBrowserEntry via Room Relay code.
    /// </summary>
    [HarmonyPatch(nameof(Bombanana.UI.LobbyBrowserUI.JoinEntry))]
    [HarmonyPrefix]
    private static bool Prefix_JoinEntry(LobbyBrowserEntry entry)
    {
        if (!Plugin.UseRoomRelay.Value || CachedLobbies.Count == 0)
            return true;

        var code = entry?.JoinCode;
        if (string.IsNullOrWhiteSpace(code) || code.Length > 10)
            code = CachedLobbies[0].Code;

        Plugin.LogInfo($"LobbyBrowserUI.JoinEntry intercepted: code='{code}'");
        Plugin.StartRelayClient(code);
        return false;
    }
}

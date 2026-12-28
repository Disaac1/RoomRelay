using HarmonyLib;
using Mirror;
using UnityEngine;

namespace CrackRoomRelay.Patches;

[HarmonyPatch(typeof(SteamLobby), nameof(SteamLobby.HostLobby))]
internal static class Patch_SteamLobby_HostLobby
{
    private static bool Prefix(SteamLobby __instance, SteamLobby.LobbyVisibility visibility)
    {
        if (!Plugin.UseRoomRelay.Value || Plugin.SuppressMenuIntercept)
            return true;

        if (__instance.isConnecting)
            return false;

        var maxPlayers = NetworkManager.singleton != null ? NetworkManager.singleton.maxConnections : 4;
        var isPublic = visibility == SteamLobby.LobbyVisibility.Public;
        Plugin.LogInfo($"Intercepted SteamLobby.HostLobby -> starting Room Relay host (maxPlayers={maxPlayers}, public={isPublic})");
        Plugin.StartHostFromMenu(maxPlayers, isPublic);
        return false;
    }
}

[HarmonyPatch(typeof(SteamLobby), nameof(SteamLobby.LeaveCurrentLobby))]
internal static class Patch_SteamLobby_LeaveCurrentLobby
{
    private static void Postfix()
    {
        if (Plugin.Bridge != null)
        {
            Plugin.LogInfo("SteamLobby.LeaveCurrentLobby -> cleaning up Room Relay bridge");
            _ = Plugin.LeaveRoomAsync();
        }
    }
}

[HarmonyPatch(typeof(MyNetworkManager), nameof(MyNetworkManager.OnStopServer))]
internal static class Patch_MyNetworkManager_OnStopServer
{
    private static void Postfix()
    {
        if (Plugin.Bridge != null && Plugin.Bridge.IsHost)
        {
            Plugin.LogInfo("MyNetworkManager.OnStopServer -> closing Room Relay host session");
            _ = Plugin.LeaveRoomAsync();
        }
    }
}

[HarmonyPatch(typeof(MyNetworkManager), nameof(MyNetworkManager.OnStopClient))]
internal static class Patch_MyNetworkManager_OnStopClient
{
    private static void Postfix()
    {
        if (Plugin.Bridge != null && !Plugin.Bridge.IsHost && !NetworkServer.active)
        {
            Plugin.LogInfo("MyNetworkManager.OnStopClient -> closing Room Relay client session");
            _ = Plugin.LeaveRoomAsync();
        }
    }
}

[HarmonyPatch(typeof(LocalPlayerIdentity), nameof(LocalPlayerIdentity.GetName))]
internal static class Patch_LocalPlayerIdentity_GetName
{
    private static bool Prefix(ref string __result)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        var configured = Plugin.PlayerName?.Value?.Trim();
        if (!string.IsNullOrEmpty(configured))
        {
            __result = configured!;
            return false;
        }
        return true;
    }
}

[HarmonyPatch(typeof(LocalPlayerIdentity), nameof(LocalPlayerIdentity.GetId))]
internal static class Patch_LocalPlayerIdentity_GetId
{
    private static bool Prefix(ref ulong __result)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        __result = Plugin.SessionPeerId;
        return false;
    }
}

[HarmonyPatch(typeof(JoinPanelController), "OnEnable")]
internal static class Patch_JoinPanelController_OnEnable
{
    private static bool Prefix(JoinPanelController __instance, GameObject ____noFriendsText, Transform ____container)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        JoinPanelUI.Attach(__instance, ____noFriendsText, ____container);
        return false;
    }
}

[HarmonyPatch(typeof(HostPanelController), "OnEnable")]
internal static class Patch_HostPanelController_OnEnable
{
    private static void Postfix(HostPanelController __instance)
    {
        if (!Plugin.UseRoomRelay.Value)
            return;

        JoinPanelUI.AttachHostNameInput(__instance);
    }
}

[HarmonyPatch(typeof(PublicGamesList), "OnEnable")]
internal static class Patch_PublicGamesList_OnEnable
{
    private static bool Prefix(PublicGamesList __instance, Transform ____container, GameObject ____emptyText)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        PublicGamesUI.Attach(__instance, ____container, ____emptyText);
        return false;
    }
}

[HarmonyPatch(typeof(PublicGamesList), "OnDisable")]
internal static class Patch_PublicGamesList_OnDisable
{
    private static bool Prefix(PublicGamesList __instance, Transform ____container)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        PublicGamesUI.Detach(__instance, ____container);
        return false;
    }
}

[HarmonyPatch(typeof(PlayersPanel), "OnEnable")]
internal static class Patch_PlayersPanel_OnEnable
{
    private static void Postfix(PlayersPanel __instance)
    {
        if (!Plugin.UseRoomRelay.Value)
            return;

        JoinPanelUI.AttachConnectionBadge(__instance);
    }
}

[HarmonyPatch(typeof(GameMenu), nameof(GameMenu.Open))]
internal static class Patch_GameMenu_Open
{
    private static void Postfix(GameObject ____inviteFriendsButton)
    {
        if (!Plugin.UseRoomRelay.Value)
            return;

        JoinPanelUI.UpdateInviteFriendsButton(____inviteFriendsButton);
    }
}

[HarmonyPatch(typeof(GameMenu), nameof(GameMenu.InviteFriends))]
internal static class Patch_GameMenu_InviteFriends
{
    private static bool Prefix(GameObject ____inviteFriendsButton)
    {
        if (!Plugin.UseRoomRelay.Value)
            return true;

        var code = Plugin.ActiveRoomCode;
        if (!string.IsNullOrEmpty(code))
        {
            GUIUtility.systemCopyBuffer = code;
            Plugin.StatusText = $"Copied room code {code}";
            JoinPanelUI.UpdateInviteFriendsButton(____inviteFriendsButton, $"COPIED: {code}");
        }
        return false;
    }
}

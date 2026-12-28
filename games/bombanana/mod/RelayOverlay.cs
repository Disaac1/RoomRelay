using UnityEngine;

namespace BombananaRoomRelay;

/// <summary>
/// Headless MonoBehaviour that drives main-thread callbacks and keeps Host/Client
/// lobby state synced with NGO (no debug overlay UI).
/// </summary>
public sealed class RelayOverlay : MonoBehaviour
{
    public RelayOverlay(IntPtr ptr) : base(ptr) { }

    private bool _clientEnteredLobby;
    private readonly System.Collections.Generic.HashSet<ulong> _registeredHostClients = new();

    private void OnApplicationQuit()
    {
        // Fire-and-forget on a background thread (never .Wait() on Unity's main thread to avoid deadlocks).
        _ = Task.Run(() => Plugin.ShutdownRelayAsync());
    }

    private void Update()
    {
        Plugin.DrainMainThreadQueue();

        if (!Plugin.UseRoomRelay.Value || Plugin.Bridge == null)
        {
            _clientEnteredLobby = false;
            _registeredHostClients.Clear();
            return;
        }

        var nm = Unity.Netcode.NetworkManager.Singleton;
        if (nm == null) return;

        if (!Plugin.Bridge.IsHost)
        {
            if (nm.IsConnectedClient && !_clientEnteredLobby)
            {
                _clientEnteredLobby = true;
                var lh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
                Plugin.LogInfo($"Client IsConnectedClient=true! localClientId={nm.LocalClientId}, lobbyHandler={(lh != null ? lh.name : "NULL")}, players={(lh?.Players != null ? lh.Players.Count : -1)}");
                Plugin.StatusText = $"Connected to {Plugin.ActiveRoomCode}";
                try
                {
                    GameNetworkManager.Singleton?.OnConnectedLobby?.Invoke();
                }
                catch (Exception ex)
                {
                    Plugin.LogWarn($"Client OnConnectedLobby threw: {ex.Message}");
                }
            }
            else if (!nm.IsListening && _clientEnteredLobby)
            {
                _clientEnteredLobby = false;
            }
        }
        else if (nm.IsHost)
        {
            var clients = nm.ConnectedClients;
            if (clients == null) return;

            var gnm = GameNetworkManager.Singleton;
            for (var cid = 1UL; cid <= 16UL; cid++)
            {
                var connected = clients.ContainsKey(cid);
                if (!connected && _registeredHostClients.Remove(cid))
                {
                    try
                    {
                        gnm?.Callback_ServerClientDisconnected(cid);
                        var lh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
                        Plugin.LogInfo($"Host removed disconnected clientId={cid} (players={(lh?.Players != null ? lh.Players.Count : -1)})");
                    }
                    catch (Exception ex)
                    {
                        Plugin.LogWarn($"Callback_ServerClientDisconnected({cid}) threw: {ex.Message}");
                    }
                    continue;
                }
                if (!connected || _registeredHostClients.Contains(cid)) continue;
                _registeredHostClients.Add(cid);
                try
                {
                    gnm?.RegisterConnectedClientInLobby(cid);
                    var lh = UnityEngine.Object.FindObjectOfType<LobbyHandler>();
                    Plugin.LogInfo($"Host registered joined clientId={cid} in lobby (players={(lh?.Players != null ? lh.Players.Count : -1)})");
                }
                catch (Exception ex)
                {
                    Plugin.LogWarn($"RegisterConnectedClientInLobby({cid}) threw: {ex.Message}");
                }
            }
        }
    }
}

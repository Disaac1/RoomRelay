using RoomRelay.Client;
using TMPro;
using UnityEngine;
using UnityEngine.UI;

namespace CrackRoomRelay;

/// <summary>
/// Replaces PublicGamesList's Steam lobby query with Room Relay open-lobby discovery
/// (GET /api/v2/crack/lobbies), auto-refreshing every 5 seconds while visible.
/// </summary>
public static class PublicGamesUI
{
    private const string PanelObjectName = "CrackRoomRelay_PublicGames";

    public static void Attach(PublicGamesList controller, Transform? container, GameObject? emptyText)
    {
        if (controller == null) return;

        var parent = container != null ? container : controller.transform;
        var existing = parent.Find(PanelObjectName);
        if (existing != null)
        {
            existing.gameObject.SetActive(true);
            var existingComp = existing.GetComponent<PublicGamesPoller>();
            if (existingComp != null) existingComp.TriggerRefresh();
            return;
        }

        TMP_FontAsset? font = FindFont(emptyText, controller.transform);

        var rootGo = new GameObject(PanelObjectName, typeof(RectTransform), typeof(VerticalLayoutGroup));
        rootGo.transform.SetParent(parent, false);
        var rootRt = rootGo.GetComponent<RectTransform>();
        rootRt.anchorMin = Vector2.zero;
        rootRt.anchorMax = Vector2.one;
        rootRt.offsetMin = new Vector2(12, 12);
        rootRt.offsetMax = new Vector2(-12, -12);

        var vlg = rootGo.GetComponent<VerticalLayoutGroup>();
        vlg.spacing = 6;
        vlg.childAlignment = TextAnchor.UpperCenter;
        vlg.childControlWidth = true;
        vlg.childControlHeight = true;
        vlg.childForceExpandWidth = true;
        vlg.childForceExpandHeight = false;

        var poller = rootGo.AddComponent<PublicGamesPoller>();
        poller.Container = rootGo.transform;
        poller.EmptyText = emptyText;
        poller.Font = font;
        poller.TriggerRefresh();

        Plugin.LogInfo("PublicGamesUI attached inside PublicGamesList.");
    }

    public static void Detach(PublicGamesList controller, Transform? container)
    {
        if (controller == null) return;
        var parent = container != null ? container : controller.transform;
        var existing = parent.Find(PanelObjectName);
        if (existing != null)
            existing.gameObject.SetActive(false);
    }

    private static TMP_FontAsset? FindFont(GameObject? preferred, Transform fallbackRoot)
    {
        if (preferred != null)
        {
            var t = preferred.GetComponentInChildren<TMP_Text>(true);
            if (t != null && t.font != null) return t.font;
        }

        Transform? cur = fallbackRoot;
        for (var i = 0; i < 3 && cur != null; i++)
        {
            var t = cur.GetComponentInChildren<TMP_Text>(true);
            if (t != null && t.font != null) return t.font;
            cur = cur.parent;
        }
        return null;
    }

    private sealed class PublicGamesPoller : MonoBehaviour
    {
        public Transform? Container;
        public GameObject? EmptyText;
        public TMP_FontAsset? Font;

        private const float RefreshInterval = 5f;
        private float _nextRefreshAt;
        private bool _fetching;
        private readonly List<GameObject> _rows = new();

        public void TriggerRefresh()
        {
            _nextRefreshAt = Time.unscaledTime;
        }

        private void OnEnable()
        {
            _nextRefreshAt = Time.unscaledTime;
        }

        private void Update()
        {
            if (!_fetching && Time.unscaledTime >= _nextRefreshAt)
            {
                _nextRefreshAt = Time.unscaledTime + RefreshInterval;
                _ = FetchAsync();
            }
        }

        private async Task FetchAsync()
        {
            _fetching = true;
            try
            {
                var res = await SignalingClient.ListOpenLobbiesAsync(Plugin.RelayServerUrl.Value, "crack").ConfigureAwait(false);
                var rows = res.Rows ?? new List<OpenLobbyRow>();
                Plugin.RunOnMainThread(() =>
                {
                    if (this == null || !isActiveAndEnabled) return;
                    RenderRows(rows);
                });
            }
            catch (Exception ex)
            {
                Plugin.LogWarn($"PublicGamesUI fetch failed: {ex.Message}");
                Plugin.RunOnMainThread(() =>
                {
                    if (this == null || !isActiveAndEnabled) return;
                    RenderRows(new List<OpenLobbyRow>());
                });
            }
            finally
            {
                _fetching = false;
            }
        }

        private void RenderRows(List<OpenLobbyRow> rows)
        {
            foreach (var go in _rows)
            {
                if (go != null) Destroy(go);
            }
            _rows.Clear();

            if (EmptyText != null)
                EmptyText.SetActive(rows.Count == 0);

            if (Container == null) return;

            foreach (var row in rows)
            {
                if (string.IsNullOrWhiteSpace(row.Code)) continue;
                var rowGo = CreateLobbyRow(Container, row);
                _rows.Add(rowGo);
            }
        }

        private GameObject CreateLobbyRow(Transform parent, OpenLobbyRow row)
        {
            var go = new GameObject($"Lobby_{row.Code}", typeof(RectTransform), typeof(Image), typeof(HorizontalLayoutGroup), typeof(LayoutElement));
            go.transform.SetParent(parent, false);
            var le = go.GetComponent<LayoutElement>();
            le.minHeight = 46;
            le.preferredHeight = 46;

            var bg = go.GetComponent<Image>();
            bg.color = new Color(0f, 0f, 0f, 0.58f);

            var hlg = go.GetComponent<HorizontalLayoutGroup>();
            hlg.spacing = 10;
            hlg.padding = new RectOffset(14, 10, 6, 6);
            hlg.childAlignment = TextAnchor.MiddleLeft;
            hlg.childControlWidth = true;
            hlg.childControlHeight = true;
            hlg.childForceExpandWidth = false;
            hlg.childForceExpandHeight = true;

            var hostLabel = string.IsNullOrWhiteSpace(row.Name) ? "HOST" : row.Name.Trim();
            var infoGo = new GameObject("Info", typeof(RectTransform), typeof(TextMeshProUGUI), typeof(LayoutElement));
            infoGo.transform.SetParent(go.transform, false);
            var infoLe = infoGo.GetComponent<LayoutElement>();
            infoLe.flexibleWidth = 1;
            var infoTmp = infoGo.GetComponent<TextMeshProUGUI>();
            infoTmp.text = $"{hostLabel}  <color=#CCCCCC>({row.Members}/{row.Max})</color>  <color=#99DDFF>{row.Code}</color>";
            if (Font != null) infoTmp.font = Font;
            infoTmp.fontSize = 17;
            infoTmp.color = Color.white;
            infoTmp.alignment = TextAlignmentOptions.MidlineLeft;
            infoTmp.raycastTarget = false;

            var btnGo = new GameObject("JoinBtn", typeof(RectTransform), typeof(Image), typeof(Button), typeof(LayoutElement));
            btnGo.transform.SetParent(go.transform, false);
            var btnLe = btnGo.GetComponent<LayoutElement>();
            btnLe.minWidth = 84;
            btnLe.preferredWidth = 84;
            btnLe.flexibleWidth = 0;

            var btnImg = btnGo.GetComponent<Image>();
            btnImg.color = Color.white;
            var btn = btnGo.GetComponent<Button>();
            btn.targetGraphic = btnImg;
            var code = row.Code;
            btn.onClick.AddListener(() => Plugin.JoinRoomAsync(code));

            var txtGo = new GameObject("Text", typeof(RectTransform), typeof(TextMeshProUGUI));
            txtGo.transform.SetParent(btnGo.transform, false);
            var txtRt = txtGo.GetComponent<RectTransform>();
            txtRt.anchorMin = Vector2.zero;
            txtRt.anchorMax = Vector2.one;
            txtRt.offsetMin = Vector2.zero;
            txtRt.offsetMax = Vector2.zero;
            var txt = txtGo.GetComponent<TextMeshProUGUI>();
            txt.text = "JOIN";
            if (Font != null) txt.font = Font;
            txt.fontSize = 17;
            txt.fontStyle = FontStyles.Bold;
            txt.color = new Color(0.08f, 0.08f, 0.1f, 1f);
            txt.alignment = TextAlignmentOptions.Center;
            txt.raycastTarget = false;

            return go;
        }
    }
}

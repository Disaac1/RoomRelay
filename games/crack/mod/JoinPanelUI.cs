using TMPro;
using UnityEngine;
using UnityEngine.UI;

namespace CrackRoomRelay;

/// <summary>
/// Builds native uGUI + TextMeshPro Room Relay UI inside CRACK's existing menus:
/// - JoinPanelController: replaces the Steam Friends List with Room Code + Display Name + Join.
/// - HostPanelController: adds a compact Display Name input so the host can set their name before hosting.
/// - GameMenu: replaces the Invite Friends button label/action with Room Code display + click-to-copy.
/// </summary>
public static class JoinPanelUI
{
    private const string JoinPanelObjectName = "CrackRoomRelay_JoinPanel";
    private const string HostNameBarObjectName = "CrackRoomRelay_HostNameBar";
    private const string ConnBadgeObjectName = "CrackRoomRelay_ConnBadge";

    public static void Attach(JoinPanelController controller, GameObject? noFriendsText, Transform? container)
    {
        if (controller == null) return;

        if (noFriendsText != null)
            noFriendsText.SetActive(false);

        var parent = container != null ? container : controller.transform;
        var existing = parent.Find(JoinPanelObjectName);
        if (existing != null)
        {
            existing.gameObject.SetActive(true);
            var existingUpdater = existing.GetComponent<JoinPanelUpdater>();
            if (existingUpdater != null)
                existingUpdater.SyncNameFromConfig();
            return;
        }

        TMP_FontAsset? font = FindFont(noFriendsText, controller.transform);
        RenameHeaderIfFound(controller.transform, "FRIENDS LIST", "ROOM RELAY");

        // Root panel filling the container with compact padding so all rows fit cleanly.
        var rootGo = new GameObject(JoinPanelObjectName, typeof(RectTransform), typeof(VerticalLayoutGroup));
        rootGo.transform.SetParent(parent, false);
        var rootRt = rootGo.GetComponent<RectTransform>();
        rootRt.anchorMin = Vector2.zero;
        rootRt.anchorMax = Vector2.one;
        rootRt.offsetMin = new Vector2(14, 10);
        rootRt.offsetMax = new Vector2(-14, -10);

        var vlg = rootGo.GetComponent<VerticalLayoutGroup>();
        vlg.spacing = 6;
        vlg.padding = new RectOffset(4, 4, 4, 4);
        vlg.childAlignment = TextAnchor.MiddleCenter;
        vlg.childControlWidth = true;
        vlg.childControlHeight = true;
        vlg.childForceExpandWidth = true;
        vlg.childForceExpandHeight = false;

        // Room Code label + input + button
        CreateLabel(rootGo.transform, "ROOM CODE", font, 16, new Color(1f, 1f, 1f, 0.9f), 20);
        var codeInput = CreateInputField(rootGo.transform, "ENTER CODE", "", font, 22, 10, 42);
        codeInput.onValueChanged.AddListener(val =>
        {
            var upper = (val ?? "").ToUpperInvariant();
            if (upper != val)
                codeInput.SetTextWithoutNotify(upper);
        });
        codeInput.onSubmit.AddListener(val =>
        {
            if (!string.IsNullOrWhiteSpace(val))
                Plugin.JoinRoomAsync(val);
        });

        var joinBtn = CreateButton(rootGo.transform, "JOIN GAME", font, 19, 38);
        joinBtn.onClick.AddListener(() => Plugin.JoinRoomAsync(codeInput.text));

        // Small spacer
        CreateSpacer(rootGo.transform, 4);

        // Display name label + input
        CreateLabel(rootGo.transform, "DISPLAY NAME", font, 14, new Color(1f, 1f, 1f, 0.78f), 18);
        var nameInput = CreateInputField(rootGo.transform, "YOUR NAME", Plugin.GetEffectivePlayerName(), font, 16, 32, 34);
        nameInput.onValueChanged.AddListener(val =>
        {
            var trimmed = (val ?? "").Trim();
            if (!string.IsNullOrEmpty(trimmed))
                Plugin.PlayerName.Value = trimmed;
        });

        // Status label
        var statusText = CreateLabel(rootGo.transform, Plugin.StatusText, font, 13, new Color(0.85f, 0.92f, 1f, 0.85f), 28);
        statusText.textWrappingMode = TextWrappingModes.Normal;

        var updater = rootGo.AddComponent<JoinPanelUpdater>();
        updater.StatusText = statusText;
        updater.JoinButton = joinBtn;
        updater.NoFriendsText = noFriendsText;
        updater.NameInput = nameInput;

        Plugin.LogInfo("JoinPanelUI attached inside JoinPanelController (replaced Friends List).");
    }

    public static void AttachHostNameInput(HostPanelController controller)
    {
        if (controller == null) return;

        var existing = controller.transform.Find(HostNameBarObjectName);
        if (existing != null)
        {
            existing.gameObject.SetActive(true);
            var existingInput = existing.GetComponentInChildren<TMP_InputField>(true);
            if (existingInput != null)
                existingInput.SetTextWithoutNotify(Plugin.GetEffectivePlayerName());
            return;
        }

        TMP_FontAsset? font = FindFont(null, controller.transform);

        var barGo = new GameObject(HostNameBarObjectName, typeof(RectTransform), typeof(Image), typeof(HorizontalLayoutGroup));
        barGo.transform.SetParent(controller.transform, false);
        var barRt = barGo.GetComponent<RectTransform>();
        barRt.anchorMin = new Vector2(1f, 1f);
        barRt.anchorMax = new Vector2(1f, 1f);
        barRt.pivot = new Vector2(1f, 1f);
        barRt.anchoredPosition = new Vector2(-28f, -22f);
        barRt.sizeDelta = new Vector2(340f, 44f);

        var bg = barGo.GetComponent<Image>();
        bg.color = new Color(0f, 0f, 0f, 0.65f);

        var hlg = barGo.GetComponent<HorizontalLayoutGroup>();
        hlg.spacing = 10;
        hlg.padding = new RectOffset(14, 14, 6, 6);
        hlg.childAlignment = TextAnchor.MiddleCenter;
        hlg.childControlWidth = true;
        hlg.childControlHeight = true;
        hlg.childForceExpandWidth = false;
        hlg.childForceExpandHeight = true;

        var label = CreateLabel(barGo.transform, "NAME:", font, 16, new Color(1f, 1f, 1f, 0.9f), 30);
        label.alignment = TextAlignmentOptions.MidlineLeft;
        var labelLe = label.GetComponent<LayoutElement>();
        labelLe.preferredWidth = 64;
        labelLe.flexibleWidth = 0;

        var input = CreateInputField(barGo.transform, "YOUR NAME", Plugin.GetEffectivePlayerName(), font, 17, 32, 32);
        var inputLe = input.GetComponent<LayoutElement>();
        inputLe.flexibleWidth = 1;
        inputLe.preferredWidth = 240;
        input.onValueChanged.AddListener(val =>
        {
            var trimmed = (val ?? "").Trim();
            if (!string.IsNullOrEmpty(trimmed))
                Plugin.PlayerName.Value = trimmed;
        });

        Plugin.LogInfo("Host Display Name input attached to HostPanelController.");
    }

    public static void AttachConnectionBadge(PlayersPanel panel)
    {
        if (panel == null) return;

        var existing = panel.transform.Find(ConnBadgeObjectName);
        if (existing != null)
        {
            existing.gameObject.SetActive(true);
            return;
        }

        var font = FindFont(null, panel.transform);

        var badgeGo = new GameObject(ConnBadgeObjectName, typeof(RectTransform), typeof(Image));
        badgeGo.transform.SetParent(panel.transform, false);
        var rt = badgeGo.GetComponent<RectTransform>();
        rt.anchorMin = new Vector2(1f, 0f);
        rt.anchorMax = new Vector2(1f, 0f);
        rt.pivot = new Vector2(1f, 0f);
        rt.anchoredPosition = new Vector2(-18f, 14f);
        rt.sizeDelta = new Vector2(96f, 28f);

        var bg = badgeGo.GetComponent<Image>();
        bg.color = new Color(0f, 0f, 0f, 0.7f);
        bg.raycastTarget = false;

        var txtGo = new GameObject("Text", typeof(RectTransform), typeof(TextMeshProUGUI));
        txtGo.transform.SetParent(badgeGo.transform, false);
        var txtRt = txtGo.GetComponent<RectTransform>();
        txtRt.anchorMin = Vector2.zero;
        txtRt.anchorMax = Vector2.one;
        txtRt.offsetMin = Vector2.zero;
        txtRt.offsetMax = Vector2.zero;
        var tmp = txtGo.GetComponent<TextMeshProUGUI>();
        if (font != null) tmp.font = font;
        tmp.fontSize = 15;
        tmp.fontStyle = FontStyles.Bold;
        tmp.alignment = TextAlignmentOptions.Center;
        tmp.raycastTarget = false;

        var updater = badgeGo.AddComponent<ConnectionBadgeUpdater>();
        updater.Bg = bg;
        updater.Label = tmp;
        updater.Refresh();
    }

    public static void UpdateInviteFriendsButton(GameObject? inviteButton, string? textOverride = null)
    {
        if (inviteButton == null) return;
        var code = Plugin.ActiveRoomCode;
        var label = textOverride ?? (!string.IsNullOrEmpty(code) ? $"ROOM: {code}" : "NO ROOM");

        foreach (var loc in inviteButton.GetComponentsInChildren<LocalizedText>(true))
        {
            if (loc != null) loc.enabled = false;
        }

        var tmp = inviteButton.GetComponentInChildren<TMP_Text>(true);
        if (tmp != null)
            tmp.text = label;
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

    private static void RenameHeaderIfFound(Transform start, string fromText, string toText)
    {
        Transform? cur = start;
        for (var depth = 0; depth < 3 && cur != null; depth++)
        {
            foreach (var tmp in cur.GetComponentsInChildren<TMP_Text>(true))
            {
                if (tmp != null && tmp.text != null && tmp.text.Trim().Equals(fromText, StringComparison.OrdinalIgnoreCase))
                {
                    var loc = tmp.GetComponent<LocalizedText>();
                    if (loc != null) loc.enabled = false;
                    tmp.text = toText;
                    return;
                }
            }
            cur = cur.parent;
        }
    }

    private static void CreateSpacer(Transform parent, float height)
    {
        var spacer = new GameObject("Spacer", typeof(RectTransform), typeof(LayoutElement));
        spacer.transform.SetParent(parent, false);
        var le = spacer.GetComponent<LayoutElement>();
        le.minHeight = height;
        le.preferredHeight = height;
    }

    private static TMP_Text CreateLabel(Transform parent, string text, TMP_FontAsset? font, float fontSize, Color color, float height)
    {
        var go = new GameObject("Label_" + text, typeof(RectTransform), typeof(TextMeshProUGUI), typeof(LayoutElement));
        go.transform.SetParent(parent, false);
        var le = go.GetComponent<LayoutElement>();
        le.minHeight = height;
        le.preferredHeight = height;

        var tmp = go.GetComponent<TextMeshProUGUI>();
        tmp.text = text;
        if (font != null) tmp.font = font;
        tmp.fontSize = fontSize;
        tmp.color = color;
        tmp.alignment = TextAlignmentOptions.Center;
        tmp.raycastTarget = false;
        return tmp;
    }

    private static TMP_InputField CreateInputField(
        Transform parent,
        string placeholderText,
        string initialValue,
        TMP_FontAsset? font,
        float fontSize,
        int charLimit,
        float height)
    {
        var go = new GameObject("Input_" + placeholderText, typeof(RectTransform), typeof(Image), typeof(TMP_InputField), typeof(LayoutElement));
        go.transform.SetParent(parent, false);
        var le = go.GetComponent<LayoutElement>();
        le.minHeight = height;
        le.preferredHeight = height;

        var bg = go.GetComponent<Image>();
        bg.color = new Color(0f, 0f, 0f, 0.65f);

        var outline = go.AddComponent<Outline>();
        outline.effectColor = new Color(1f, 1f, 1f, 0.25f);
        outline.effectDistance = new Vector2(2f, 2f);

        var textArea = new GameObject("TextArea", typeof(RectTransform), typeof(RectMask2D));
        textArea.transform.SetParent(go.transform, false);
        var taRt = textArea.GetComponent<RectTransform>();
        taRt.anchorMin = Vector2.zero;
        taRt.anchorMax = Vector2.one;
        taRt.offsetMin = new Vector2(10, 2);
        taRt.offsetMax = new Vector2(-10, -2);

        var phGo = new GameObject("Placeholder", typeof(RectTransform), typeof(TextMeshProUGUI));
        phGo.transform.SetParent(textArea.transform, false);
        var phRt = phGo.GetComponent<RectTransform>();
        phRt.anchorMin = Vector2.zero;
        phRt.anchorMax = Vector2.one;
        phRt.offsetMin = Vector2.zero;
        phRt.offsetMax = Vector2.zero;
        var ph = phGo.GetComponent<TextMeshProUGUI>();
        ph.text = placeholderText;
        if (font != null) ph.font = font;
        ph.fontSize = fontSize;
        ph.color = new Color(1f, 1f, 1f, 0.35f);
        ph.alignment = TextAlignmentOptions.Center;

        var txtGo = new GameObject("Text", typeof(RectTransform), typeof(TextMeshProUGUI));
        txtGo.transform.SetParent(textArea.transform, false);
        var txtRt = txtGo.GetComponent<RectTransform>();
        txtRt.anchorMin = Vector2.zero;
        txtRt.anchorMax = Vector2.one;
        txtRt.offsetMin = Vector2.zero;
        txtRt.offsetMax = Vector2.zero;
        var txt = txtGo.GetComponent<TextMeshProUGUI>();
        if (font != null) txt.font = font;
        txt.fontSize = fontSize;
        txt.color = Color.white;
        txt.alignment = TextAlignmentOptions.Center;

        var input = go.GetComponent<TMP_InputField>();
        input.targetGraphic = bg;
        input.textViewport = taRt;
        input.textComponent = txt;
        input.placeholder = ph;
        input.characterLimit = charLimit;
        input.text = initialValue;
        input.caretColor = Color.white;
        input.customCaretColor = true;
        input.caretWidth = 3;
        input.caretBlinkRate = 0.85f;
        input.selectionColor = new Color(0.35f, 0.7f, 1f, 0.45f);

        input.onSelect.AddListener(_ =>
        {
            bg.color = new Color(0.12f, 0.18f, 0.28f, 0.92f);
            outline.effectColor = new Color(0.45f, 0.82f, 1f, 1f);
            outline.effectDistance = new Vector2(3f, 3f);
        });
        input.onDeselect.AddListener(_ =>
        {
            bg.color = new Color(0f, 0f, 0f, 0.65f);
            outline.effectColor = new Color(1f, 1f, 1f, 0.25f);
            outline.effectDistance = new Vector2(2f, 2f);
        });
        return input;
    }

    private static Button CreateButton(Transform parent, string label, TMP_FontAsset? font, float fontSize, float height)
    {
        var go = new GameObject("Button_" + label, typeof(RectTransform), typeof(Image), typeof(Button), typeof(LayoutElement));
        go.transform.SetParent(parent, false);
        var le = go.GetComponent<LayoutElement>();
        le.minHeight = height;
        le.preferredHeight = height;

        var img = go.GetComponent<Image>();
        img.color = Color.white;

        var btn = go.GetComponent<Button>();
        btn.targetGraphic = img;
        var colors = btn.colors;
        colors.normalColor = Color.white;
        colors.highlightedColor = new Color(0.88f, 0.92f, 1f, 1f);
        colors.pressedColor = new Color(0.72f, 0.78f, 0.9f, 1f);
        colors.disabledColor = new Color(0.5f, 0.5f, 0.5f, 0.6f);
        btn.colors = colors;

        var txtGo = new GameObject("Text", typeof(RectTransform), typeof(TextMeshProUGUI));
        txtGo.transform.SetParent(go.transform, false);
        var txtRt = txtGo.GetComponent<RectTransform>();
        txtRt.anchorMin = Vector2.zero;
        txtRt.anchorMax = Vector2.one;
        txtRt.offsetMin = Vector2.zero;
        txtRt.offsetMax = Vector2.zero;
        var txt = txtGo.GetComponent<TextMeshProUGUI>();
        txt.text = label;
        if (font != null) txt.font = font;
        txt.fontSize = fontSize;
        txt.color = new Color(0.08f, 0.08f, 0.1f, 1f);
        txt.alignment = TextAlignmentOptions.Center;
        txt.fontStyle = FontStyles.Bold;
        txt.raycastTarget = false;

        return btn;
    }

    private sealed class ConnectionBadgeUpdater : MonoBehaviour
    {
        public Image? Bg;
        public TMP_Text? Label;
        private RoomRelay.Client.TunnelMode _lastMode = (RoomRelay.Client.TunnelMode)(-1);

        private void Update()
        {
            Refresh();
        }

        public void Refresh()
        {
            var mode = Plugin.Bridge?.Mode ?? RoomRelay.Client.TunnelMode.Disconnected;
            if (mode == _lastMode) return;
            _lastMode = mode;

            if (Label == null || Bg == null) return;
            switch (mode)
            {
                case RoomRelay.Client.TunnelMode.DirectP2P:
                    Label.text = "● P2P";
                    Label.color = new Color(0.45f, 1f, 0.55f, 1f);
                    Bg.color = new Color(0.06f, 0.2f, 0.08f, 0.85f);
                    break;
                case RoomRelay.Client.TunnelMode.WebSocketRelay:
                    Label.text = "● RELAY";
                    Label.color = new Color(1f, 0.8f, 0.35f, 1f);
                    Bg.color = new Color(0.24f, 0.16f, 0.04f, 0.85f);
                    break;
                default:
                    Label.text = "OFFLINE";
                    Label.color = new Color(0.75f, 0.75f, 0.75f, 0.9f);
                    Bg.color = new Color(0f, 0f, 0f, 0.65f);
                    break;
            }
        }
    }

    private sealed class JoinPanelUpdater : MonoBehaviour
    {
        public TMP_Text? StatusText;
        public Button? JoinButton;
        public GameObject? NoFriendsText;
        public TMP_InputField? NameInput;

        public void SyncNameFromConfig()
        {
            if (NameInput != null && !NameInput.isFocused)
                NameInput.SetTextWithoutNotify(Plugin.GetEffectivePlayerName());
        }

        private void Update()
        {
            if (NoFriendsText != null && NoFriendsText.activeSelf)
                NoFriendsText.SetActive(false);

            if (StatusText != null && StatusText.text != Plugin.StatusText)
                StatusText.text = Plugin.StatusText;

            if (JoinButton != null)
                JoinButton.interactable = !Plugin.IsBusy && !Mirror.NetworkClient.active && !Mirror.NetworkServer.active;
        }
    }
}

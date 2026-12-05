# Desktop Awareness

Desktop Awareness is an opt-in feature of the Windows Electron app. It can answer explicit questions about a window, webpage or current playback. It can also use a selected desktop event to decide whether to speak up.

## Enable and disable

In **Settings → Desktop Awareness**, turn on **Enable desktop awareness**. Read the first-use agreement, check the confirmation box and select **Agree and enable**. Selecting **Not now** leaves the feature off. The app records consent and the chat route. Electron’s main process checks the agreement version, acceptance time and route before allowing collection. Changing the provider, endpoint or model can invalidate that consent. Old settings without current consent load with awareness off.

The page also contains **TypeSafe / Jev API Key** and, under **Advanced settings**, **Autonomous delivery cooldown**. The cooldown defaults to 30 seconds and accepts values from 10 to 300 seconds. Disable the same switch to stop new collection and sharing from Desktop Awareness. This does not retract information already sent to a service.

## What it can observe

| Request | Evidence and limits |
| --- | --- |
| App window | Windows UI Automation text and, when available to an image-capable chat route, a JPEG of the verified target window. The app can use the last verified external window when focus moves to Aisling. It excludes its own windows and shell surfaces such as the taskbar. |
| Webpage | Visible page content exposed through Windows UI Automation. If accessible page text is unavailable, the app can use a verified window image. |
| Current music | Windows' current playing-session metadata. An absent, ambiguous or incomplete session can prevent identification. Contextual follow-ups can request a fresh reading. |

A window must still satisfy the identity and freshness checks for the request. A closed or minimized window may be unavailable. Some apps do not expose readable content or produce usable window images. Observation is limited to the selected window and does not provide full-monitor capture or app control.

If fresh evidence cannot be verified, the Chat Provider can generate a brief reply explaining the limitation. When a provider call fails or times out, the request shows a temporary status. It does not turn earlier window or playback evidence into a current observation.

## Local collection and model services

Windows observations are collected and selected locally. Explicit observation uses the configured Chat Provider, bypassing the autonomous attention decision. Selected text, window images, playback information or short context can be sent when needed. Autonomous attention can send selected observations, including eligible visual evidence, to TypeSafe / Jev. An accepted opportunity can use the Chat Provider to generate a reply. Background window reading is disabled by the current defaults.

For host setup and isolated testing, see the [Desktop host guide](desktop-host.md). The [earlier autonomous design](desktop-situation.md) and [diagnostics notes](desktop-diagnostics.md) describe historical implementation and checks.

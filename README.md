# WhatsApp Voice Backend

Dedicated NestJS microservice for WhatsApp VoIP calling (`WasmEngine` + `@roamhq/wrtc` + `PushAudioFeeder`) and browser `/calling` Socket.IO audio streaming.

## Architecture

- **No Baileys connection / no `auth_state/`**: Never connects a second WhatsApp Web socket. All WhatsApp XMPP/Signal signaling (`CB:call`, `CB:receipt`, `<enc>` call-key crypto, TC tokens, LID/device resolution) stays on `whatsapp-chat-backend`.
- **Internal WebSocket Bridge (`ws`)**: Connects to `CHAT_BRIDGE_URL` (e.g. `ws://<chat-private-ip>:3003`) using HMAC-SHA256 timestamped authentication (`VOICE_BRIDGE_SECRET`).
- **Direct Media Path**: `@roamhq/wrtc` tunnels UDP/SRTP directly between this service and WhatsApp edge relays.
- **RAM Controls**:
  - `CALL_WASM_LAZY_INIT=true` defers initializing `whatsapp.wasm` and its `worker_threads` pool until `call:start` and tears it down after `CALL_WASM_IDLE_DESTROY_MS` of idle time.
  - `CALL_WASM_PTHREAD_POOL_SIZE` (default `20`, range `4..32`) allows tuning worker thread count.

## Commands

```bash
npm install
npm run build
npm test
npm run start:dev
```

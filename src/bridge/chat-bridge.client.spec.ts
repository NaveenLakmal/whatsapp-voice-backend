import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { WebSocketServer } from 'ws';
import { buildBridgeAuthHeaders, ChatBridgeClient } from './chat-bridge.client';

describe('ChatBridgeClient', () => {
  let wss: WebSocketServer | null = null;
  let client: ChatBridgeClient | null = null;

  afterEach(async () => {
    client?.onModuleDestroy();
    client = null;
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it('builds verifiable HMAC bridge authentication headers', () => {
    const headers = buildBridgeAuthHeaders(
      'super-secret',
      1700000000000,
      'abc123',
    );
    expect(headers['x-bridge-ts']).toBe('1700000000000');
    expect(headers['x-bridge-nonce']).toBe('abc123');
    expect(headers['x-bridge-sig']).toMatch(/^[a-f0-9]{64}$/);
  });

  it('connects to Chat bridge ws server, receives wa.state, and executes RPCs', async () => {
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss!.once('listening', resolve));
    const addr = wss.address() as { port: number };

    const receivedHeaders: Record<string, string | string[] | undefined>[] = [];
    wss.on('connection', (ws, req) => {
      receivedHeaders.push(req.headers);
      ws.send(
        JSON.stringify({
          type: 'event',
          event: 'wa.state',
          payload: {
            connected: true,
            selfPnJid: '94757573760@s.whatsapp.net',
            selfLidJid: '222922576769110@lid',
          },
        }),
      );

      ws.on('message', (raw) => {
        const text = Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.from(raw).toString('utf8');
        const msg = JSON.parse(text);
        if (
          msg.type === 'rpc_req' &&
          msg.method === 'auth.validateVisitorSession'
        ) {
          ws.send(
            JSON.stringify({
              type: 'rpc_res',
              id: msg.id,
              ok: true,
              result: {
                valid: true,
                sessionId: 'sess-1',
                visitorId: 'visitor-1',
              },
            }),
          );
        }
      });
    });

    const config = {
      get: (key: string) => {
        if (key === 'nodeEnv') return 'test';
        if (key === 'bridge.chatBridgeUrl')
          return `ws://127.0.0.1:${addr.port}`;
        if (key === 'bridge.secret') return 'test-secret';
        if (key === 'bridge.requestTimeoutMs') return 2_000;
        if (key === 'bridge.disconnectGraceMs') return 200;
        if (key === 'bridge.reconnectInitialMs') return 100;
        if (key === 'bridge.reconnectMaxMs') return 500;
        return undefined;
      },
    } as unknown as ConfigService;

    const events = new EventEmitter2();
    const statePromise = new Promise<any>((resolve) =>
      events.once('bridge.wa.state', resolve),
    );

    client = new ChatBridgeClient(config, events);
    client.onModuleInit();

    const state = await statePromise;
    expect(state.connected).toBe(true);
    expect(client.isWhatsAppReady()).toBe(true);
    expect(receivedHeaders[0]['x-bridge-sig']).toBeTruthy();

    const authRes = await client.validateVisitorSession('cookie-123');
    expect(authRes).toEqual({
      valid: true,
      sessionId: 'sess-1',
      visitorId: 'visitor-1',
    });
  });
});

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as crypto from 'node:crypto';
import WebSocket from 'ws';
import type {
  PreparedOutgoingCall,
  RemoteSignalingTransport,
} from 'voip-engine';
import type {
  BridgeEventMessage,
  BridgeRpcRequest,
  BridgeRpcResponse,
  VisitorSessionValidationResult,
  WhatsAppBridgeState,
} from './bridge.types';

interface PendingRpc {
  method: string;
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function buildBridgeAuthHeaders(
  secret: string,
  nowMs = Date.now(),
  nonce = crypto.randomBytes(16).toString('hex'),
): Record<string, string> {
  if (!secret) {
    return {};
  }
  const ts = String(nowMs);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${ts}:${nonce}`)
    .digest('hex');

  return {
    'x-bridge-ts': ts,
    'x-bridge-nonce': nonce,
    'x-bridge-sig': sig,
  };
}

@Injectable()
export class ChatBridgeClient
  implements OnModuleInit, OnModuleDestroy, RemoteSignalingTransport
{
  private readonly logger = new Logger(ChatBridgeClient.name);

  private ws: WebSocket | null = null;
  private isShuttingDown = false;
  private isConnected = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly pendingRpcs = new Map<string, PendingRpc>();

  private waState: WhatsAppBridgeState = {
    connected: false,
    selfPnJid: null,
    selfLidJid: null,
  };

  constructor(
    private readonly config: ConfigService,
    private readonly events: EventEmitter2,
  ) {}

  onModuleInit(): void {
    const nodeEnv = this.config.get<string>('nodeEnv') ?? 'development';
    const secret = this.config.get<string>('bridge.secret') ?? '';
    if (nodeEnv === 'production' && !secret) {
      throw new Error(
        'VOICE_BRIDGE_SECRET must be set in production to authenticate Chat <-> Voice bridge traffic.',
      );
    }
    if (!secret) {
      this.logger.warn(
        'VOICE_BRIDGE_SECRET is empty — bridge authentication is disabled (development only).',
      );
    }

    this.connect();
  }

  onModuleDestroy(): void {
    this.isShuttingDown = true;
    this.clearTimers();
    this.rejectAllPendingRpcs(new Error('Voice Backend is shutting down.'));
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.removeAllListeners();
        socket.on('error', () => {
          // Ignore async close errors while shutting down.
        });
        if (socket.readyState === WebSocket.CONNECTING) {
          socket.terminate();
        } else if (socket.readyState === WebSocket.OPEN) {
          socket.close(1000, 'shutdown');
        }
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    this.isConnected = false;
  }

  isBridgeConnected(): boolean {
    return Boolean(
      this.isConnected && this.ws && this.ws.readyState === WebSocket.OPEN,
    );
  }

  isWhatsAppReady(): boolean {
    return this.isBridgeConnected() && this.waState.connected;
  }

  getWhatsAppState(): WhatsAppBridgeState {
    return { ...this.waState };
  }

  async validateVisitorSession(
    token: string,
  ): Promise<VisitorSessionValidationResult> {
    return this.callRpc<VisitorSessionValidationResult>(
      'auth.validateVisitorSession',
      { token },
      5_000,
    );
  }

  async prepareOutgoingCall(
    targetNumber: string,
  ): Promise<PreparedOutgoingCall> {
    return this.callRpc<PreparedOutgoingCall>('call.prepare', {
      targetNumber,
    });
  }

  async sendSignaling(
    peerJid: string,
    callId: string,
    xmlPayloadB64: string,
  ): Promise<void> {
    await this.callRpc<{ stanzaId?: string }>(
      'signaling.send',
      {
        peerJid,
        callId,
        xmlPayloadB64,
      },
      10_000,
    );
  }

  async clearCallState(callId: string): Promise<void> {
    if (!this.isBridgeConnected()) return;
    await this.callRpc('call.clearState', { callId }, 5_000);
  }

  async sendTerminateFallback(callId: string, reason?: string): Promise<void> {
    if (!this.isBridgeConnected()) return;
    await this.callRpc('call.terminate', { callId, reason }, 5_000);
  }

  private connect(): void {
    if (this.isShuttingDown) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const url =
      this.config.get<string>('bridge.chatBridgeUrl') ?? 'ws://127.0.0.1:3003';
    const secret = this.config.get<string>('bridge.secret') ?? '';
    const headers = buildBridgeAuthHeaders(secret);

    this.logger.log(`Connecting to Chat Backend signaling bridge: ${url}`);
    const socket = new WebSocket(url, {
      headers,
      handshakeTimeout: 10_000,
    });
    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket) return;
      this.isConnected = true;
      this.reconnectAttempts = 0;
      if (this.disconnectGraceTimer) {
        clearTimeout(this.disconnectGraceTimer);
        this.disconnectGraceTimer = null;
      }
      this.logger.log('Connected to Chat Backend signaling bridge.');
      this.startHeartbeat(socket);
    });

    socket.on('pong', () => {
      if (this.pongTimeoutTimer) {
        clearTimeout(this.pongTimeoutTimer);
        this.pongTimeoutTimer = null;
      }
    });

    socket.on('message', (raw) => {
      if (this.ws !== socket) return;
      this.handleRawMessage(raw);
    });

    socket.on('error', (err) => {
      if (this.ws !== socket) return;
      this.logger.warn(`Chat bridge socket error: ${err.message}`);
    });

    socket.on('close', (code, reasonBuf) => {
      if (this.ws !== socket) return;
      const reason = reasonBuf?.toString() || 'unknown';
      this.handleSocketClose(code, reason);
    });
  }

  private handleSocketClose(code: number, reason: string): void {
    this.stopHeartbeat();
    this.isConnected = false;
    this.ws = null;
    this.rejectAllPendingRpcs(
      new Error(`Chat bridge disconnected (code=${code}, reason=${reason}).`),
    );

    if (!this.isShuttingDown) {
      this.logger.warn(
        `Chat bridge closed (code=${code}, reason=${reason}). Scheduling reconnect...`,
      );
      this.scheduleDisconnectGrace();
      this.scheduleReconnect();
    }
  }

  private scheduleDisconnectGrace(): void {
    if (this.disconnectGraceTimer) return;
    const graceMs = this.config.get<number>('bridge.disconnectGraceMs') ?? 5000;
    this.disconnectGraceTimer = setTimeout(() => {
      this.disconnectGraceTimer = null;
      if (!this.isBridgeConnected()) {
        this.waState = {
          connected: false,
          selfPnJid: this.waState.selfPnJid,
          selfLidJid: this.waState.selfLidJid,
          reason: 'bridge_disconnected',
        };
        this.events.emit('bridge.lost');
      }
    }, graceMs);
    this.disconnectGraceTimer.unref?.();
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectTimer) return;
    const initialMs =
      this.config.get<number>('bridge.reconnectInitialMs') ?? 500;
    const maxMs = this.config.get<number>('bridge.reconnectMaxMs') ?? 15_000;
    const delay = Math.min(initialMs * 2 ** this.reconnectAttempts, maxMs);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    this.heartbeatInterval = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.ping();
      } catch {
        return;
      }
      if (this.pongTimeoutTimer) clearTimeout(this.pongTimeoutTimer);
      this.pongTimeoutTimer = setTimeout(() => {
        this.logger.warn('Chat bridge heartbeat timeout — terminating socket.');
        socket.terminate();
      }, 10_000);
      this.pongTimeoutTimer.unref?.();
    }, 15_000);
    this.heartbeatInterval.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this.pongTimeoutTimer) {
      clearTimeout(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  private handleRawMessage(raw: WebSocket.RawData): void {
    let msg: BridgeRpcResponse | BridgeEventMessage;
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : Buffer.concat(
                Array.isArray(raw) ? raw : [Buffer.from(raw)],
              ).toString('utf8');
      msg = JSON.parse(text);
    } catch {
      this.logger.warn('Ignoring malformed JSON message from Chat bridge.');
      return;
    }

    if (msg?.type === 'rpc_res') {
      this.handleRpcResponse(msg);
      return;
    }

    if (msg?.type === 'event') {
      this.handleBridgeEvent(msg);
    }
  }

  private handleRpcResponse(msg: BridgeRpcResponse): void {
    const pending = this.pendingRpcs.get(msg.id);
    if (!pending) return;
    this.pendingRpcs.delete(msg.id);
    clearTimeout(pending.timer);

    if (msg.ok) {
      pending.resolve(msg.result);
    } else {
      const code = msg.error?.code ? `[${msg.error.code}] ` : '';
      pending.reject(
        new Error(`${code}${msg.error?.message ?? 'Bridge RPC failed.'}`),
      );
    }
  }

  private handleBridgeEvent(msg: BridgeEventMessage): void {
    switch (msg.event) {
      case 'wa.state': {
        const prevConnected = this.waState.connected;
        this.waState = {
          connected: Boolean(msg.payload.connected),
          selfPnJid: msg.payload.selfPnJid ?? null,
          selfLidJid: msg.payload.selfLidJid ?? null,
          reason: msg.payload.reason,
        };
        this.events.emit('bridge.wa.state', this.waState);
        if (prevConnected && !this.waState.connected) {
          this.events.emit('bridge.wa.disconnected', this.waState);
        }
        break;
      }
      case 'wa.call.node':
        this.events.emit('bridge.call.node', msg.payload);
        break;
      case 'wa.call.receipt':
        this.events.emit('bridge.call.receipt', msg.payload);
        break;
      case 'wa.call.ack':
        this.events.emit('bridge.call.ack', msg.payload);
        break;
    }
  }

  private callRpc<T>(
    method: BridgeRpcRequest['method'],
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    if (!this.isBridgeConnected() || !this.ws) {
      return Promise.reject(
        new Error('WhatsApp Chat signaling bridge is disconnected.'),
      );
    }

    const id = crypto.randomUUID();
    const effectiveTimeout =
      timeoutMs ?? this.config.get<number>('bridge.requestTimeoutMs') ?? 20_000;

    const req: BridgeRpcRequest = {
      type: 'rpc_req',
      id,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(
          new Error(
            `Bridge RPC timeout (${method} after ${effectiveTimeout}ms).`,
          ),
        );
      }, effectiveTimeout);
      timer.unref?.();

      this.pendingRpcs.set(id, {
        method,
        resolve,
        reject,
        timer,
      });

      try {
        this.ws!.send(JSON.stringify(req), (err) => {
          if (err) {
            const entry = this.pendingRpcs.get(id);
            if (entry) {
              this.pendingRpcs.delete(id);
              clearTimeout(entry.timer);
              reject(err);
            }
          }
        });
      } catch (err) {
        const entry = this.pendingRpcs.get(id);
        if (entry) {
          this.pendingRpcs.delete(id);
          clearTimeout(entry.timer);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private rejectAllPendingRpcs(err: Error): void {
    for (const [id, entry] of this.pendingRpcs.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pendingRpcs.delete(id);
    }
  }
}

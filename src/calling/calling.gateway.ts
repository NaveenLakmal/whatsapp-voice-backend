import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { VisitorAuthService } from '../bridge/visitor-auth.service';
import { parseCookies } from '../common/cookie.util';
import { CallingService } from './calling.service';
import type {
  CallActionResult,
  CallingAudioInEvent,
  CallingStatusEvent,
} from './calling.types';

@WebSocketGateway({
  namespace: '/calling',
  transports: ['polling', 'websocket'],
})
export class CallingGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(CallingGateway.name);

  constructor(
    private readonly config: ConfigService,
    private readonly visitorAuth: VisitorAuthService,
    private readonly callingService: CallingService,
  ) {}

  afterInit(namespace: Namespace): void {
    if (typeof namespace?.use === 'function') {
      namespace.use((socket, next) => {
        void this.authenticateSocket(socket)
          .then((ok) => {
            if (ok) {
              next();
            } else {
              next(
                new Error('Unauthorized: invalid or expired visitor session.'),
              );
            }
          })
          .catch(() => {
            next(new Error('Unauthorized: session verification failed.'));
          });
      });
    }
    this.logger.log('Calling Socket.IO gateway initialized.');
  }

  private async authenticateSocket(client: Socket): Promise<boolean> {
    if (client.data?.visitorId) {
      return true;
    }

    // 1. Optional stateless HMAC-signed call token (for cross-origin direct connections)
    const callToken =
      (client.handshake.auth as Record<string, string> | undefined)
        ?.callToken ??
      (client.handshake.query?.callToken as string | undefined);
    if (typeof callToken === 'string' && callToken.trim()) {
      const verified = this.visitorAuth.verifySignedCallToken(callToken);
      if (verified) {
        client.data.visitorId = verified.visitorId;
        client.data.sessionId = verified.sessionId;
        return true;
      }
      this.logger.warn(
        `Calling WS rejected: invalid or expired callToken [socket=${client.id}]`,
      );
      return false;
    }

    // 2. Standard HTTP-only portfolio_chat_session cookie validated via Chat bridge RPC
    const cookieName =
      this.config.get<string>('portfolioChat.sessionCookieName') ??
      'portfolio_chat_session';

    const cookies = parseCookies(client.handshake.headers?.cookie);
    const rawToken = cookies[cookieName];

    if (!rawToken) {
      this.logger.warn(
        `Calling WS rejected: missing session cookie [socket=${client.id}]`,
      );
      return false;
    }

    const session = await this.visitorAuth.validateCookieSession(rawToken);
    if (!session) {
      this.logger.warn(
        `Calling WS rejected: invalid or expired session [socket=${client.id}]`,
      );
      return false;
    }

    client.data.visitorId = session.visitorId;
    client.data.sessionId = session.sessionId;
    return true;
  }

  async handleConnection(client: Socket): Promise<void> {
    const authenticated = await this.authenticateSocket(client);
    if (!authenticated) {
      client.emit('auth-error', {
        message: 'Unauthorized: visitor session is invalid or expired.',
      });
      client.disconnect(true);
      return;
    }

    this.logger.log(
      `Calling WS connected [socket=${client.id} visitorId=${client.data.visitorId}]`,
    );
  }

  handleDisconnect(client: Socket): void {
    this.callingService.handleSocketDisconnect(client.id);
    this.logger.log(`Calling WS disconnected [socket=${client.id}]`);
  }

  @SubscribeMessage('call:start')
  async handleCallStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload?: { to?: string; phoneNumber?: string },
  ): Promise<CallActionResult> {
    const visitorId = client.data?.visitorId as string | undefined;
    if (!visitorId) {
      client.disconnect(true);
      return { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' };
    }

    const requestedRecipient = payload?.to ?? payload?.phoneNumber;
    return this.callingService.startCall(
      client.id,
      visitorId,
      requestedRecipient,
    );
  }

  @SubscribeMessage('call:audio-out')
  handleAudioOut(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): CallActionResult {
    const visitorId = client.data?.visitorId as string | undefined;
    if (!visitorId) {
      client.disconnect(true);
      return { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' };
    }

    const res = this.callingService.pushOutgoingAudio(
      client.id,
      visitorId,
      payload,
    );
    if (!res.ok && res.code === 'INVALID_AUDIO_PACKET') {
      client.emit('call:status', {
        state: 'failed',
        reason: 'invalid_audio',
        error: res.error,
        timestamp: new Date().toISOString(),
      });
    }
    return res;
  }

  @SubscribeMessage('call:mute')
  handleMute(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload?: { muted?: boolean },
  ): CallActionResult {
    const visitorId = client.data?.visitorId as string | undefined;
    if (!visitorId) {
      client.disconnect(true);
      return { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' };
    }

    return this.callingService.setMuted(
      client.id,
      visitorId,
      Boolean(payload?.muted),
    );
  }

  @SubscribeMessage('call:hangup')
  handleHangup(@ConnectedSocket() client: Socket): CallActionResult {
    const visitorId = client.data?.visitorId as string | undefined;
    if (!visitorId) {
      client.disconnect(true);
      return { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' };
    }

    return this.callingService.hangup(client.id, visitorId, 'hangup');
  }

  @OnEvent('calling.status')
  handleCallingStatus(event: CallingStatusEvent): void {
    this.server?.to(event.ownerSocketId).emit('call:status', event.status);
  }

  @OnEvent('calling.audio.in')
  handleCallingAudioIn(event: CallingAudioInEvent): void {
    this.server?.to(event.ownerSocketId).emit('call:audio-in', event.audio);
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';
import { ChatBridgeClient } from './chat-bridge.client';

export interface AuthenticatedVisitor {
  sessionId: string;
  visitorId: string;
  expiresAt?: string;
}

export interface SignedCallTokenPayload {
  sid: string;
  vid: string;
  exp: number;
}

@Injectable()
export class VisitorAuthService {
  private readonly logger = new Logger(VisitorAuthService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly chatBridge: ChatBridgeClient,
  ) {}

  verifySignedCallToken(token: string): AuthenticatedVisitor | null {
    const secret = this.config.get<string>('bridge.callAuthSecret') ?? '';
    if (!secret) return null;

    const parts = token.trim().split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(payloadB64)
      .digest('base64url');

    const a = Buffer.from(sigB64);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      ) as SignedCallTokenPayload;
      if (
        !parsed ||
        typeof parsed.vid !== 'string' ||
        typeof parsed.sid !== 'string' ||
        typeof parsed.exp !== 'number'
      ) {
        return null;
      }
      if (Date.now() >= parsed.exp) {
        return null;
      }
      return {
        sessionId: parsed.sid,
        visitorId: parsed.vid,
        expiresAt: new Date(parsed.exp).toISOString(),
      };
    } catch {
      return null;
    }
  }

  async validateCookieSession(
    rawCookieToken: string,
  ): Promise<AuthenticatedVisitor | null> {
    const trimmed = rawCookieToken.trim();
    if (!trimmed) return null;

    try {
      const res = await this.chatBridge.validateVisitorSession(trimmed);
      if (!res?.valid || !res.visitorId || !res.sessionId) {
        return null;
      }
      return {
        sessionId: res.sessionId,
        visitorId: res.visitorId,
        expiresAt: res.expiresAt,
      };
    } catch (err) {
      this.logger.warn(
        `Session cookie validation over Chat bridge failed: ${(err as Error).message}`,
      );
      return null;
    }
  }
}

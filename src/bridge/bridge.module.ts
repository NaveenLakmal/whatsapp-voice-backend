import { Global, Module } from '@nestjs/common';
import { ChatBridgeClient } from './chat-bridge.client';
import { VisitorAuthService } from './visitor-auth.service';

@Global()
@Module({
  providers: [ChatBridgeClient, VisitorAuthService],
  exports: [ChatBridgeClient, VisitorAuthService],
})
export class BridgeModule {}

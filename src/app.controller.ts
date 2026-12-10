import { Controller, Get } from '@nestjs/common';
import { ChatBridgeClient } from './bridge/chat-bridge.client';
import { CallingService } from './calling/calling.service';

@Controller()
export class AppController {
  constructor(
    private readonly chatBridge: ChatBridgeClient,
    private readonly callingService: CallingService,
  ) {}

  @Get()
  getRoot() {
    return {
      status: 'ok',
      service: 'whatsapp-voice-backend',
    };
  }

  @Get('health')
  getHealth() {
    return {
      status: 'ok',
      service: 'whatsapp-voice-backend',
      bridgeConnected: this.chatBridge.isBridgeConnected(),
      whatsappConnected: this.chatBridge.isWhatsAppReady(),
      voipEngineReady: this.callingService.isEngineReady(),
      activeCall: this.callingService.getActiveCallSummary(),
    };
  }
}

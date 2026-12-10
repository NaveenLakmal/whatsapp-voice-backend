import { Test } from '@nestjs/testing';
import { AppController } from './app.controller';
import { ChatBridgeClient } from './bridge/chat-bridge.client';
import { CallingService } from './calling/calling.service';

describe('AppController (Voice Backend)', () => {
  it('returns service health summary', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: ChatBridgeClient,
          useValue: {
            isBridgeConnected: () => true,
            isWhatsAppReady: () => true,
          },
        },
        {
          provide: CallingService,
          useValue: {
            isEngineReady: () => false,
            getActiveCallSummary: () => ({ active: false }),
          },
        },
      ],
    }).compile();

    const controller = moduleRef.get(AppController);
    expect(controller.getRoot()).toEqual({
      status: 'ok',
      service: 'whatsapp-voice-backend',
    });
    expect(controller.getHealth()).toEqual({
      status: 'ok',
      service: 'whatsapp-voice-backend',
      bridgeConnected: true,
      whatsappConnected: true,
      voipEngineReady: false,
      activeCall: { active: false },
    });
  });
});

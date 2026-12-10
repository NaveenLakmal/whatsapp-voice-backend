import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ChatBridgeClient } from '../src/bridge/chat-bridge.client';

describe('Voice Backend (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ChatBridgeClient)
      .useValue({
        onModuleInit: jest.fn(),
        onModuleDestroy: jest.fn(),
        isBridgeConnected: () => false,
        isWhatsAppReady: () => false,
        getWhatsAppState: () => ({
          connected: false,
          selfPnJid: null,
          selfLidJid: null,
        }),
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('/api/v1/health (GET)', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);
    expect(res.body).toEqual({
      status: 'ok',
      service: 'whatsapp-voice-backend',
      bridgeConnected: false,
      whatsappConnected: false,
      voipEngineReady: false,
      activeCall: { active: false },
    });
  });
});

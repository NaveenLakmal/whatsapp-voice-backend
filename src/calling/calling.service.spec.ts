import { EventEmitter } from 'node:events';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { RemoteVoipClient } from 'voip-engine';
import { ChatBridgeClient } from '../bridge/chat-bridge.client';
import { CallingService } from './calling.service';
import { FIXED_CALL_RECIPIENT_NUMBER } from './calling.types';

class MockActiveCall extends EventEmitter {
  callId = 'CALL-123';
  state = 1;
  pushAudio = jest.fn();
  flushAudio = jest.fn();
  mute = jest.fn();
  end = jest.fn(() => {
    this.emit('ended', 'hangup');
  });
}

describe('CallingService (Voice Backend)', () => {
  const createDeps = (
    opts: {
      waReady?: boolean;
      bridgeConnected?: boolean;
      selfPnJid?: string;
      activeCall?: MockActiveCall;
      lazyInit?: boolean;
      idleDestroyMs?: number;
    } = {},
  ) => {
    const activeCall = opts.activeCall ?? new MockActiveCall();

    const mockVoipClient = {
      isTransportAttached: jest.fn().mockReturnValue(true),
      isEngineReady: jest.fn().mockReturnValue(true),
      attachSignaling: jest.fn().mockResolvedValue(undefined),
      detachSignaling: jest.fn(),
      ensureEngineReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn().mockResolvedValue(activeCall),
      handleRemoteCallNode: jest.fn(),
      handleRemoteCallReceipt: jest.fn(),
      handleRemoteCallAck: jest.fn(),
      destroyEngine: jest.fn(),
      disconnect: jest.fn(),
    };

    const chatBridge = {
      isBridgeConnected: jest
        .fn()
        .mockReturnValue(opts.bridgeConnected ?? true),
      isWhatsAppReady: jest.fn().mockReturnValue(opts.waReady ?? true),
      getWhatsAppState: jest.fn().mockReturnValue({
        connected: opts.waReady ?? true,
        selfPnJid: opts.selfPnJid ?? '94757573760@s.whatsapp.net',
        selfLidJid: '222922576769110@lid',
      }),
      sendTerminateFallback: jest.fn().mockResolvedValue(undefined),
    } as unknown as ChatBridgeClient;

    const config = {
      get: (key: string) => {
        if (key === 'calling.enabled') return true;
        if (key === 'calling.maxDurationMs') return 60_000;
        if (key === 'calling.ringTimeoutMs') return 30_000;
        if (key === 'calling.feederBufferSeconds') return 0.6;
        if (key === 'calling.pthreadPoolSize') return 6;
        if (key === 'calling.lazyInit') return opts.lazyInit ?? false;
        if (key === 'calling.idleDestroyMs')
          return opts.idleDestroyMs ?? 10_000;
        return undefined;
      },
    } as unknown as ConfigService;

    const emitSpy = jest.fn();
    const events = { emit: emitSpy } as unknown as EventEmitter2;

    const service = new CallingService(chatBridge, config, events);
    service.setVoipClientForTesting(
      mockVoipClient as unknown as RemoteVoipClient,
    );
    activeService = service;

    return {
      service,
      chatBridge,
      activeCall,
      events,
      emitSpy,
      mockVoipClient,
    };
  };

  let activeService: CallingService | null = null;

  afterEach(() => {
    activeService?.onModuleDestroy();
    activeService = null;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('rejects attempts to override the fixed recipient number', async () => {
    const { service, mockVoipClient } = createDeps();
    const res = await service.startCall('sock-1', 'visitor-1', '94771234567');
    expect(res.ok).toBe(false);
    expect(res.code).toBe('FORBIDDEN_RECIPIENT');
    expect(mockVoipClient.call).not.toHaveBeenCalled();
  });

  it('attaches VoIP engine on wa.state event and places outbound calls', async () => {
    const { service, mockVoipClient } = createDeps();

    await service.handleWhatsAppBridgeState({
      connected: true,
      selfPnJid: '94757573760@s.whatsapp.net',
      selfLidJid: '222922576769110@lid',
    });

    expect(mockVoipClient.attachSignaling).toHaveBeenCalledTimes(1);

    const res = await service.startCall('sock-1', 'visitor-1');
    expect(res.ok).toBe(true);
    expect(res.callId).toBe('CALL-123');
    expect(mockVoipClient.call).toHaveBeenCalledWith(
      FIXED_CALL_RECIPIENT_NUMBER,
      expect.objectContaining({ audioSource: 'silence' }),
    );
  });

  it('routes binary PCM audio and enforces single-call ownership', async () => {
    const { service, activeCall, emitSpy } = createDeps();
    await service.handleWhatsAppBridgeState({
      connected: true,
      selfPnJid: '94757573760@s.whatsapp.net',
      selfLidJid: '222922576769110@lid',
    });

    await service.startCall('sock-1', 'visitor-1');
    activeCall.emit('connected');

    const busy = await service.startCall('sock-2', 'visitor-2');
    expect(busy.ok).toBe(false);
    expect(busy.code).toBe('CALL_BUSY');

    const floatChunk = new Float32Array([0.5, -0.25, 2.0]);
    const buf = Buffer.from(floatChunk.buffer);
    const audioRes = service.pushOutgoingAudio('sock-1', 'visitor-1', buf);
    expect(audioRes.ok).toBe(true);
    const pushed = activeCall.pushAudio.mock.calls[0][0] as Float32Array;
    expect(pushed[0]).toBeCloseTo(0.5, 5);
    expect(pushed[1]).toBeCloseTo(-0.25, 5);
    expect(pushed[2]).toBe(1);

    activeCall.emit('audio', new Float32Array([0.1, -0.2]));
    expect(emitSpy).toHaveBeenCalledWith(
      'calling.audio.in',
      expect.objectContaining({
        ownerSocketId: 'sock-1',
        callId: 'CALL-123',
      }),
    );
  });

  it('terminates active call when bridge is lost mid-call', async () => {
    const { service, activeCall, emitSpy, mockVoipClient } = createDeps();
    await service.handleWhatsAppBridgeState({
      connected: true,
      selfPnJid: '94757573760@s.whatsapp.net',
      selfLidJid: '222922576769110@lid',
    });

    await service.startCall('sock-1', 'visitor-1');
    activeCall.emit('connected');

    service.handleBridgeLost();

    expect(mockVoipClient.detachSignaling).toHaveBeenCalledWith(
      'bridge_disconnected',
    );
    expect(service.getActiveCallSummary()).toEqual({ active: false });
    expect(emitSpy).toHaveBeenCalledWith(
      'calling.status',
      expect.objectContaining({
        ownerSocketId: 'sock-1',
        status: expect.objectContaining({
          state: 'failed',
          reason: 'bridge_disconnected',
        }),
      }),
    );
  });

  it('destroys WASM engine after idle timeout when lazyInit is enabled', async () => {
    jest.useFakeTimers();
    const { service, activeCall, mockVoipClient } = createDeps({
      lazyInit: true,
      idleDestroyMs: 5_000,
    });

    await service.handleWhatsAppBridgeState({
      connected: true,
      selfPnJid: '94757573760@s.whatsapp.net',
      selfLidJid: '222922576769110@lid',
    });
    expect(mockVoipClient.attachSignaling).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { eagerInit: false },
    );

    await service.startCall('sock-1', 'visitor-1');
    activeCall.emit('connected');
    activeCall.emit('ended', 'ended');

    jest.advanceTimersByTime(5_000);
    expect(mockVoipClient.destroyEngine).toHaveBeenCalledTimes(1);
  });

  it('extracts phone digits cleanly from device-qualified selfPnJid and handles ringing -> connecting -> connected without duplicate connected status', async () => {
    const blocked = createDeps({ selfPnJid: '94789418306:2@s.whatsapp.net' });
    activeService = blocked.service;
    const selfRes = await blocked.service.startCall(
      'sock-self',
      'visitor-self',
    );
    expect(selfRes.ok).toBe(false);
    expect(selfRes.code).toBe('SELF_CALL_UNSUPPORTED');

    const { service, activeCall, emitSpy } = createDeps({
      selfPnJid: '94757573760:2@s.whatsapp.net',
    });

    const startRes = await service.startCall('sock-1', 'visitor-1');
    expect(startRes.ok).toBe(true);

    activeCall.emit('state', 2); // PreacceptReceived -> ringing
    activeCall.emit('state', 5); // AcceptReceived -> connecting
    activeCall.emit('state', 6); // Active -> connected
    activeCall.emit('connected'); // Should be deduplicated

    const statuses = emitSpy.mock.calls
      .filter(([ev]) => ev === 'calling.status')
      .map(([, p]) => p.status.state);

    expect(statuses).toEqual([
      'initializing',
      'calling',
      'calling',
      'ringing',
      'connecting',
      'connected',
    ]);
  });

  it('rejects simultaneous startCall() races while first call is still initializing and allows sequential calls after end', async () => {
    let resolveCall!: (call: MockActiveCall) => void;
    const call1 = new MockActiveCall();
    call1.callId = 'CALL-FIRST';
    const call2 = new MockActiveCall();
    call2.callId = 'CALL-SECOND';

    const { service, mockVoipClient } = createDeps();
    mockVoipClient.call
      .mockImplementationOnce(
        () =>
          new Promise<MockActiveCall>((res) => {
            resolveCall = res;
          }),
      )
      .mockResolvedValueOnce(call2);

    const firstPromise = service.startCall('sock-1', 'visitor-1');
    const secondPromise = service.startCall('sock-2', 'visitor-2');

    const secondRes = await secondPromise;
    expect(secondRes.ok).toBe(false);
    expect(secondRes.code).toBe('CALL_BUSY');

    await Promise.resolve();
    await Promise.resolve();
    expect(mockVoipClient.call).toHaveBeenCalledTimes(1);

    resolveCall(call1);
    const firstRes = await firstPromise;
    expect(firstRes.ok).toBe(true);
    expect(firstRes.callId).toBe('CALL-FIRST');

    call1.emit('ended', 'hangup');
    const thirdRes = await service.startCall('sock-3', 'visitor-3');
    expect(thirdRes.ok).toBe(true);
    expect(thirdRes.callId).toBe('CALL-SECOND');
  });
});

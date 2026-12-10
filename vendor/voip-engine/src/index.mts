import { EventEmitter } from 'node:events';
import { randomBytes, createHmac } from 'node:crypto';
import { WasmEngine, type WasmEngineCallbacks, type WasmEngineConfig } from './wasm-engine.mjs';
import { RelayRtcTransport, type RelayListUpdatePayload } from './relay-transport.mjs';
import { PushAudioFeeder } from './push-audio-feeder.mjs';
import {
  CallState,
  type AudioFeederLike,
  type AudioFeederFactory,
  type PushAudioFeederOptions,
  type RemoteCallAckEvent,
  type RemoteCallNodeEvent,
  type RemoteCallReceiptEvent,
  type RemoteSignalingTransport,
  type VoipIdentity,
} from './types.mjs';

export {
  CallState,
  type AudioConfig,
  type AudioFeederLike,
  type AudioFeederFactory,
  type CallOptions,
  type PreparedOutgoingCall,
  type PushAudioFeederOptions,
  type RemoteCallAckEvent,
  type RemoteCallNodeEvent,
  type RemoteCallReceiptEvent,
  type RemoteSignalingTransport,
  type VoipIdentity,
} from './types.mjs';
export { PushAudioFeeder } from './push-audio-feeder.mjs';
export { RingBuffer } from './ring-buffer.mjs';
export { WasmEngine, type WasmEngineConfig } from './wasm-engine.mjs';

const SHA256_LEN = 32;

const toBareJid = (jid: string): string => {
  if (!jid) return jid;
  const at = jid.indexOf('@');
  if (at < 0) return jid;
  const user = jid.slice(0, at).split(':')[0];
  return `${user}@${jid.slice(at + 1)}`;
};

const computeHkdf = (
  key: Uint8Array,
  salt: Uint8Array | null,
  info: Uint8Array,
  length: number,
): Uint8Array => {
  const effectiveSalt =
    salt && salt.length > 0 ? Buffer.from(salt) : Buffer.alloc(SHA256_LEN, 0);
  const prk = createHmac('sha256', effectiveSalt).update(key).digest();
  const blocks = Math.ceil(length / SHA256_LEN);
  const okm = Buffer.alloc(blocks * SHA256_LEN);
  let prev = Buffer.alloc(0);
  for (let i = 1; i <= blocks; i += 1) {
    prev = createHmac('sha256', prk)
      .update(prev)
      .update(info)
      .update(Buffer.from([i]))
      .digest();
    prev.copy(okm, (i - 1) * SHA256_LEN);
  }
  return new Uint8Array(okm.buffer, okm.byteOffset, length);
};

const computeHmacSha256 = (data: Uint8Array, key: Uint8Array): Uint8Array => {
  const result = createHmac('sha256', Buffer.from(key)).update(data).digest();
  return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
};

export class ActiveCall extends EventEmitter {
  #state: CallState = CallState.Idle;
  #endResolver!: (reason: string) => void;
  readonly #endPromise: Promise<string>;
  #endTimer: NodeJS.Timeout | null = null;
  #forceEndFallbackTimer: NodeJS.Timeout | null = null;
  #ended = false;
  #endingRequested = false;
  #timeoutRequested = false;
  #endReason: string | null = null;

  _audioSource = 'silence';
  _feeder: AudioFeederLike | null = null;
  _wasActive = false;

  constructor(
    public readonly callId: string,
    private readonly engine: WasmEngine,
    durationMs: number,
  ) {
    super();
    this.#endPromise = new Promise((res) => {
      this.#endResolver = res;
    });
    if (durationMs > 0) {
      this.#endTimer = setTimeout(() => {
        if (!this.#ended) {
          this.#timeoutRequested = true;
          this.#endingRequested = true;
          try {
            this.engine.endCall(0, true);
          } catch {}
          this.#forceEndFallbackTimer = setTimeout(
            () => this._forceEnd('timeout'),
            1500,
          );
          this.#forceEndFallbackTimer.unref?.();
        }
      }, durationMs);
      this.#endTimer.unref?.();
    }
  }

  get state(): CallState {
    return this.#state;
  }
  get ended(): boolean {
    return this.#ended;
  }
  get endReason(): string | null {
    return this.#endReason;
  }
  get endingRequested(): boolean {
    return this.#endingRequested;
  }

  end = (): void => {
    if (this.#ended || this.#endingRequested) return;
    this.#endingRequested = true;
    if (this.#endTimer) {
      clearTimeout(this.#endTimer);
      this.#endTimer = null;
    }
    try {
      this.engine.endCall(0, true);
    } catch {}
    this.#forceEndFallbackTimer = setTimeout(
      () => this._forceEnd('hangup'),
      1500,
    );
    this.#forceEndFallbackTimer.unref?.();
  };

  mute = (muted: boolean): void => {
    try {
      this.engine.setMute(muted);
    } catch {}
  };

  waitForEnd = (): Promise<string> => this.#endPromise;

  pushAudio = (samples: Float32Array): void => {
    this._feeder?.push?.(samples);
  };

  flushAudio = (): void => {
    this._feeder?.flush?.();
  };

  _getSuggestedEndReason = (isRemote = false): string => {
    if (this.#endReason) return this.#endReason;
    if (this.#timeoutRequested) return 'timeout';
    if (this.#endingRequested) return 'hangup';
    if (this._wasActive) return isRemote ? 'remote_end' : 'ended';
    return 'rejected';
  };

  _updateState = (state: number): void => {
    if (this.#ended) return;
    this.#state = state as CallState;
    this.emit('state', this.#state);
    if (state === CallState.PreacceptReceived) this.emit('ringing');
    else if (state === CallState.Active) {
      this._wasActive = true;
      this.emit('connected');
    } else if (state === CallState.Idle || state === CallState.Ending) {
      this._forceEnd(this._getSuggestedEndReason());
    }
  };

  _emitAudio = (pcm: Float32Array): void => {
    this.emit('audio', pcm);
  };

  _forceEnd = (reason: string): void => {
    if (this.#ended) return;
    this.#ended = true;
    this.#endReason = reason;
    if (this.#endTimer) {
      clearTimeout(this.#endTimer);
      this.#endTimer = null;
    }
    if (this.#forceEndFallbackTimer) {
      clearTimeout(this.#forceEndFallbackTimer);
      this.#forceEndFallbackTimer = null;
    }
    this.emit('ended', reason);
    this.#endResolver(reason);
  };
}

export type RemoteVoipClientOptions = {
  feederOptions?: PushAudioFeederOptions;
  feederFactory?: AudioFeederFactory;
  wasmConfig?: Omit<WasmEngineConfig, 'callbacks'>;
};

/**
 * Baileys-free VoIP engine client that executes WASM + WebRTC media transport
 * locally while delegating WhatsApp XMPP/Signal signaling to a RemoteSignalingTransport.
 */
export class RemoteVoipClient {
  readonly #options: RemoteVoipClientOptions;
  #engine: WasmEngine | null = null;
  #relay: RelayRtcTransport | null = null;
  #transport: RemoteSignalingTransport | null = null;
  #identity: VoipIdentity | null = null;
  #activeCall: ActiveCall | null = null;
  #initPromise: Promise<void> | null = null;
  #initializedIdentityKey: string | null = null;
  #attachEpoch = 0;

  #capturePtr = 0;
  #captureSampleRate = 16000;
  #captureChannels = 1;
  #captureFramesPerChunk = 320;
  #feeder: AudioFeederLike | null = null;

  constructor(options: RemoteVoipClientOptions = {}) {
    this.#options = options;
  }

  isTransportAttached = (): boolean =>
    Boolean(this.#transport && this.#identity?.selfPnJid);

  isEngineReady = (): boolean =>
    Boolean(this.#engine?.isInitialized() && this.#engine?.isVoipStackReady());

  isReady = (): boolean =>
    this.isTransportAttached() && this.isEngineReady();

  attachSignaling = async (
    transport: RemoteSignalingTransport,
    identity: VoipIdentity,
    opts: { eagerInit?: boolean } = {},
  ): Promise<void> => {
    this.#attachEpoch += 1;
    this.#transport = transport;
    this.#identity = identity;
    if (opts.eagerInit !== false) {
      await this.ensureEngineReady();
    }
  };

  detachSignaling = (reason = 'disconnect'): void => {
    this.#attachEpoch += 1;
    this.#activeCall?._forceEnd(reason);
    this.#activeCall = null;
    this.#handleAudioCaptureStop();
    void this.#relay?.closeAll();
    this.#transport = null;
  };

  ensureEngineReady = async (): Promise<void> => {
    const identity = this.#identity;
    if (!identity?.selfPnJid) {
      throw new Error('WhatsApp identity is not available from Chat Backend.');
    }

    const identityKey = `${identity.selfPnJid}|${identity.selfLidJid ?? ''}`;
    if (
      this.#engine &&
      this.#initializedIdentityKey &&
      this.#initializedIdentityKey !== identityKey &&
      !this.#activeCall
    ) {
      this.#engine.destroy();
      this.#engine = null;
      void this.#relay?.closeAll();
      this.#relay = null;
      this.#initializedIdentityKey = null;
      this.#initPromise = null;
    }

    if (
      this.isEngineReady() &&
      this.#initializedIdentityKey === identityKey
    ) {
      return;
    }

    if (this.#initPromise) {
      await this.#initPromise;
      if (
        this.isEngineReady() &&
        this.#initializedIdentityKey === identityKey
      ) {
        return;
      }
    }

    const epoch = this.#attachEpoch;
    const run = async (): Promise<void> => {
      if (!this.#relay) {
        this.#relay = this.#createRelayTransport();
      }

      if (!this.#engine || !this.#engine.isInitialized()) {
        const engine = new WasmEngine({
          ...this.#options.wasmConfig,
          callbacks: this.#createEngineCallbacks(),
        });
        this.#engine = engine;
        await engine.initialize();
        if (this.#attachEpoch !== epoch) return;

        engine.initVoipStack(
          identity.selfPnJid,
          toBareJid(identity.selfPnJid),
          identity.selfLidJid ?? '',
        );
        this.#initializedIdentityKey = identityKey;
        await engine.waitForVoipStackReady();
        if (this.#attachEpoch !== epoch) return;
        try {
          engine.updateNetworkMedium(2, 0);
        } catch {}
      } else if (!this.#engine.isVoipStackReady()) {
        await this.#engine.waitForVoipStackReady();
      }
    };

    const promise = run();
    this.#initPromise = promise;
    try {
      await promise;
    } finally {
      if (this.#initPromise === promise) {
        this.#initPromise = null;
      }
    }
  };

  call = async (
    phoneNumber: string,
    opts: { audioSource?: string; durationMs?: number } = {},
  ): Promise<ActiveCall> => {
    if (!this.#transport || !this.#identity?.selfPnJid) {
      throw new Error('WhatsApp Chat signaling bridge is not connected.');
    }
    if (this.#activeCall) {
      throw new Error('A call is already active.');
    }

    await this.ensureEngineReady();
    if (!this.#engine || !this.#transport) {
      throw new Error('VoIP engine is not ready.');
    }

    const targetNumber = phoneNumber.replace(/\D/g, '');
    const durationMs = opts.durationMs ?? 120_000;
    const audioSource = opts.audioSource ?? 'silence';

    const prep = await this.#transport.prepareOutgoingCall(targetNumber);
    const callId = (
      '00' + randomBytes(16).toString('hex').slice(2)
    ).toUpperCase();

    const call = new ActiveCall(callId, this.#engine, durationMs);
    call._audioSource = audioSource;
    this.#activeCall = call;

    call.once('ended', () => {
      if (this.#activeCall === call) {
        this.#activeCall = null;
      }
      void this.#transport?.clearCallState(call.callId).catch(() => {});
      this.#handleAudioCaptureStop();
      void this.#relay?.closeAll();
    });

    try {
      this.#engine.startCall({
        peerJid: prep.peerLid,
        peerPn: prep.peerPn,
        peerList: prep.deviceList,
        callId,
        isVideo: false,
        isLidCall: true,
        isFromDialer: false,
        extraData: prep.tcTokenB64
          ? Buffer.from(prep.tcTokenB64, 'base64')
          : undefined,
      });
    } catch (err) {
      if (this.#activeCall === call) {
        this.#activeCall = null;
      }
      call._forceEnd('error');
      throw err;
    }

    return call;
  };

  handleRemoteCallNode = (event: RemoteCallNodeEvent): void => {
    if (!this.#engine) return;
    const activeCall = this.#activeCall;
    if (activeCall && event.callId && event.callId !== activeCall.callId) {
      return;
    }

    const tcToken = event.tcTokenB64
      ? Buffer.from(event.tcTokenB64, 'base64')
      : undefined;

    switch (event.tag) {
      case 'offer':
        this.#engine.handleSignalingOffer({
          payload: event.payloadB64,
          peerPlatform: Number(event.peerPlatform || 0),
          peerAppVersion: event.peerAppVersion,
          epochId: event.epochId,
          timestamp: event.timestamp,
          isOffline: event.isOffline,
          isOfferNotContact: false,
          peerJid: event.peerJid,
          tcToken,
        });
        break;
      case 'ack':
        this.#engine.handleSignalingAck({
          payload: event.payloadB64,
          ackError: event.ackError ?? '0',
          msgType: event.msgType ?? '',
          peerJid: event.peerJid,
          extraData: tcToken,
        });
        break;
      default:
        try {
          this.#engine.handleSignalingMessage({
            payload: event.payloadB64,
            peerPlatform: event.peerPlatform,
            peerAppVersion: event.peerAppVersion,
            epochId: event.epochId,
            timestamp: event.timestamp,
            isOffline: event.isOffline,
            peerJid: event.peerJid,
            tcToken,
          });
        } catch (err) {
          if (!event.isTerminate && !event.isReject) throw err;
        }
        if ((event.isTerminate || event.isReject) && !event.isEncRetry) {
          this.#handleRemoteTerminateSignal(event);
        }
        break;
    }
  };

  handleRemoteCallReceipt = (event: RemoteCallReceiptEvent): void => {
    if (!this.#engine) return;
    if (
      this.#activeCall &&
      event.callId &&
      event.callId !== this.#activeCall.callId
    ) {
      return;
    }
    const tcToken = event.tcTokenB64
      ? Buffer.from(event.tcTokenB64, 'base64')
      : undefined;
    this.#engine.handleSignalingReceipt({
      payload: event.payloadB64,
      peerJid: event.peerJid,
      tcToken,
    });
  };

  handleRemoteCallAck = (event: RemoteCallAckEvent): void => {
    if (!this.#engine) return;
    if (
      this.#activeCall &&
      event.callId &&
      event.callId !== this.#activeCall.callId
    ) {
      return;
    }
    const tcToken = event.tcTokenB64
      ? Buffer.from(event.tcTokenB64, 'base64')
      : undefined;
    this.#engine.handleSignalingAck({
      payload: event.payloadB64,
      ackError: event.ackError ?? '0',
      msgType: event.msgType ?? '',
      peerJid: event.peerJid,
      extraData: tcToken,
    });
  };

  destroyEngine = (): void => {
    this.#attachEpoch += 1;
    this.#activeCall?._forceEnd('shutdown');
    this.#activeCall = null;
    this.#handleAudioCaptureStop();
    void this.#relay?.closeAll();
    this.#engine?.destroy();
    this.#engine = null;
    this.#relay = null;
    this.#initializedIdentityKey = null;
    this.#initPromise = null;
  };

  disconnect = (): void => {
    this.destroyEngine();
    this.#transport = null;
    this.#identity = null;
  };

  #createRelayTransport = (): RelayRtcTransport =>
    new RelayRtcTransport({
      onTransportMessage: (data, ip, port) =>
        this.#engine?.handleOnTransportMessage(data, ip, port),
      onIceRtt: (rttMs, ip, port) =>
        this.#engine?.updateIceRtt(rttMs, ip, port),
    });

  #createEngineCallbacks = (): WasmEngineCallbacks => ({
    onSignalingXmpp: (peerJid, callId, xmlPayload) => {
      const b64 = Buffer.from(xmlPayload).toString('base64');
      void this.#transport?.sendSignaling(peerJid, callId, b64).catch((err) => {
        console.warn(
          `[RemoteVoipClient] sendSignaling failed [callId=${callId} peerJid=${peerJid}]: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    },
    onCallEvent: (eventType, eventData) =>
      this.#handleCallEvent(eventType, eventData),
    sendDataToRelay: (data, ip, port) => {
      if (!this.#activeCall || !this.#relay) return 0;
      return this.#relay.send(data, ip, port);
    },
    onAudioCaptureInit: (config) => this.#handleAudioCaptureInit(config),
    onAudioCaptureStart: () => this.#handleAudioCaptureStart(),
    onAudioCaptureStop: () => this.#handleAudioCaptureStop(),
    onAudioPlaybackData: (audioData) => this.#activeCall?._emitAudio(audioData),
    cryptoHkdf: computeHkdf,
    hmacSha256: computeHmacSha256,
  });

  #handleRemoteTerminateSignal = (event: RemoteCallNodeEvent): void => {
    const activeCall = this.#activeCall;
    if (!activeCall || activeCall.ended) return;
    if (event.callId && activeCall.callId && event.callId !== activeCall.callId) {
      return;
    }

    let endReason: string;
    const reason = event.terminateReason;
    if (activeCall.endingRequested) {
      endReason = activeCall._getSuggestedEndReason();
    } else if (event.isReject) {
      endReason =
        reason === 'timeout'
          ? 'timeout'
          : reason === 'busy'
            ? 'busy'
            : 'rejected';
    } else {
      if (reason === 'timeout') {
        endReason = 'timeout';
      } else if (reason === 'busy') {
        endReason = 'busy';
      } else if (
        reason === 'reject' ||
        reason === 'rejected' ||
        reason === 'decline' ||
        !activeCall._wasActive
      ) {
        endReason = 'rejected';
      } else {
        endReason = 'ended';
      }
    }

    activeCall._forceEnd(endReason);
    try {
      this.#engine?.endCall(0, false);
    } catch {}
  };

  #parseEventJson = (eventData?: string): any | null => {
    if (!eventData) return null;
    try {
      return JSON.parse(eventData);
    } catch {
      return null;
    }
  };

  #extractEventCallId = (parsed: any): string =>
    String(
      parsed?.call_info?.call_id ??
        parsed?.call_info?.callId ??
        parsed?.callInfo?.call_id ??
        parsed?.callInfo?.callId ??
        parsed?.call_ended_stats?.call_id ??
        parsed?.call_id ??
        parsed?.callId ??
        '',
    );

  #handleCallEvent = (eventType: number, eventData?: string): void => {
    if (process.env.DEBUG_CALL_EVENTS) {
      console.log(
        `[call-event] type=${eventType} data=${eventData ? eventData.slice(0, 200) : '(none)'}`,
      );
    }
    const activeCall = this.#activeCall;
    if (!activeCall) return;

    if (eventType === 16) {
      const parsed = this.#parseEventJson(eventData);
      if (!parsed) return;
      const eventCallId = this.#extractEventCallId(parsed);
      if (eventCallId && eventCallId !== activeCall.callId) return;
      const info = parsed.call_info ?? parsed.callInfo ?? {};
      const callState = Number(info.call_state ?? info.callState ?? 0);
      activeCall._updateState(callState);
    } else if (eventType === 156) {
      const update = this.#parseEventJson(
        eventData,
      ) as RelayListUpdatePayload | null;
      if (update) {
        this.#relay?.updateRelayList(update);
      }
    } else if (eventType === 2) {
      const parsed = this.#parseEventJson(eventData);
      const eventCallId = this.#extractEventCallId(parsed);
      if (eventCallId && eventCallId !== activeCall.callId) return;
      activeCall._forceEnd(activeCall._getSuggestedEndReason(true));
    } else if (eventType === 71) {
      const parsed = this.#parseEventJson(eventData);
      if (!parsed) return;
      const eventCallId = this.#extractEventCallId(parsed);
      if (eventCallId && eventCallId !== activeCall.callId) return;
      if (
        parsed.is_last_field_stats_report === true ||
        parsed.call_ended_stats != null
      ) {
        activeCall._forceEnd(activeCall._getSuggestedEndReason());
      }
    } else if (eventType === 38) {
      const parsed = this.#parseEventJson(eventData);
      if (!parsed) return;
      const eventCallId = this.#extractEventCallId(parsed);
      if (eventCallId && eventCallId === activeCall.callId) {
        activeCall._forceEnd(activeCall._getSuggestedEndReason());
      }
    }
  };

  #handleAudioCaptureInit = (config: {
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    framesPerChunk: number;
  }): void => {
    if (!this.#engine) return;
    this.#captureSampleRate = config.sampleRate || 16000;
    this.#captureChannels = config.channels || 1;
    this.#captureFramesPerChunk = config.framesPerChunk || 320;
    const chunkSamples = this.#captureFramesPerChunk * this.#captureChannels;
    const chunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
    this.#capturePtr = this.#engine.malloc(chunkBytes);
  };

  #handleAudioCaptureStart = (): void => {
    if (!this.#engine || !this.#capturePtr) return;
    const audioSource = this.#activeCall?._audioSource ?? 'silence';
    const onChunk = (chunk: Float32Array) => {
      if (this.#engine && this.#capturePtr) {
        this.#engine.sendAudioData(chunk, this.#capturePtr);
      }
    };

    if (this.#options.feederFactory) {
      this.#feeder = this.#options.feederFactory({
        sampleRate: this.#captureSampleRate,
        channels: this.#captureChannels,
        framesPerChunk: this.#captureFramesPerChunk,
        onChunk,
        audioSource,
      });
    } else {
      this.#feeder = new PushAudioFeeder(
        this.#captureSampleRate,
        this.#captureChannels,
        this.#captureFramesPerChunk,
        onChunk,
        this.#options.feederOptions,
      );
    }

    if (this.#activeCall) this.#activeCall._feeder = this.#feeder;
    this.#feeder?.start();
  };

  #handleAudioCaptureStop = (): void => {
    this.#feeder?.stop();
    this.#feeder = null;
    if (this.#engine && this.#capturePtr) {
      try {
        this.#engine.free(this.#capturePtr);
      } catch {}
      this.#capturePtr = 0;
    }
  };
}

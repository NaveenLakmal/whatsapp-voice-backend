export type AudioConfig = {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  framesPerChunk: number;
};

export interface AudioFeederLike {
  start: () => void;
  stop: () => void;
  push?: (samples: Float32Array) => void;
  flush?: () => void;
}

export type PushAudioFeederOptions = {
  bufferSeconds?: number;
  debug?: boolean;
};

export type AudioFeederFactory = (params: {
  sampleRate: number;
  channels: number;
  framesPerChunk: number;
  onChunk: (chunk: Float32Array) => void;
  audioSource: string;
}) => AudioFeederLike;

export type CallOptions = {
  audioSource?: string;
  durationMs?: number;
};

export const CallState = {
  Idle: 0,
  Calling: 1,
  PreacceptReceived: 2,
  ReceivedCall: 3,
  AcceptSent: 4,
  AcceptReceived: 5,
  Active: 6,
  ActiveElsewhere: 7,
  Ending: 13,
} as const;
export type CallState = (typeof CallState)[keyof typeof CallState];

export type PreparedOutgoingCall = {
  peerLid: string;
  peerPn: string;
  deviceList: string[];
  tcTokenB64?: string;
  selfPnJid: string;
  selfLidJid?: string | null;
};

export type RemoteCallNodeEvent = {
  tag: string;
  callId: string;
  payloadB64: string;
  peerPlatform: string;
  peerAppVersion: string;
  epochId: string;
  timestamp: string;
  isOffline: boolean;
  peerJid: string;
  tcTokenB64?: string;
  ackError?: string;
  msgType?: string;
  isTerminate: boolean;
  isReject: boolean;
  isEncRetry: boolean;
  terminateReason: string;
  fromJid: string;
};

export type RemoteCallReceiptEvent = {
  callId: string;
  payloadB64: string;
  peerJid: string;
  tcTokenB64?: string;
};

export type RemoteCallAckEvent = {
  callId: string;
  payloadB64: string;
  ackError: string;
  msgType: string;
  peerJid: string;
  tcTokenB64?: string;
};

export interface RemoteSignalingTransport {
  prepareOutgoingCall(targetNumber: string): Promise<PreparedOutgoingCall>;
  sendSignaling(
    peerJid: string,
    callId: string,
    xmlPayloadB64: string,
  ): Promise<void>;
  clearCallState(callId: string): Promise<void>;
}

export type VoipIdentity = {
  selfPnJid: string;
  selfLidJid?: string | null;
};

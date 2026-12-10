export const FIXED_CALL_RECIPIENT_NUMBER = '94789418306';
export const FIXED_CALL_RECIPIENT_DISPLAY = '+94 78 941 8306';
export const FIXED_CALL_RECIPIENT_NAME = 'Naveen Lakmal';

export const PCM_SAMPLE_RATE = 16000;
export const PCM_CHANNELS = 1;
export const MAX_AUDIO_CHUNK_BYTES = 32768;

export type CallLifecycleState =
  | 'idle'
  | 'initializing'
  | 'calling'
  | 'ringing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'ending'
  | 'ended'
  | 'failed';

export interface CallStatusPayload {
  callId?: string;
  state: CallLifecycleState;
  reason?: string;
  error?: string;
  muted?: boolean;
  connectedAt?: string;
  timestamp: string;
}

export interface CallingStatusEvent {
  ownerSocketId: string;
  status: CallStatusPayload;
}

export interface CallingAudioInEvent {
  ownerSocketId: string;
  callId: string;
  audio: Buffer;
}

export interface CallActionResult {
  ok: boolean;
  callId?: string;
  state?: CallLifecycleState;
  muted?: boolean;
  code?: string;
  error?: string;
}

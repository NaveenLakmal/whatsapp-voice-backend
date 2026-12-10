import type {
  PreparedOutgoingCall,
  RemoteCallAckEvent,
  RemoteCallNodeEvent,
  RemoteCallReceiptEvent,
} from 'voip-engine';

export interface WhatsAppBridgeState {
  connected: boolean;
  selfPnJid: string | null;
  selfLidJid: string | null;
  reason?: string;
}

export interface VisitorSessionValidationResult {
  valid: boolean;
  sessionId?: string;
  visitorId?: string;
  expiresAt?: string;
}

export interface BridgeRpcRequest {
  type: 'rpc_req';
  id: string;
  method:
    | 'auth.validateVisitorSession'
    | 'call.prepare'
    | 'signaling.send'
    | 'call.clearState'
    | 'call.terminate';
  params: Record<string, unknown>;
}

export interface BridgeRpcResponse {
  type: 'rpc_res';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

export type BridgeEventMessage =
  | {
      type: 'event';
      event: 'wa.state';
      payload: WhatsAppBridgeState;
    }
  | {
      type: 'event';
      event: 'wa.call.node';
      payload: RemoteCallNodeEvent;
    }
  | {
      type: 'event';
      event: 'wa.call.receipt';
      payload: RemoteCallReceiptEvent;
    }
  | {
      type: 'event';
      event: 'wa.call.ack';
      payload: RemoteCallAckEvent;
    };

export type BridgeWireMessage =
  BridgeRpcRequest | BridgeRpcResponse | BridgeEventMessage;

export type {
  PreparedOutgoingCall,
  RemoteCallAckEvent,
  RemoteCallNodeEvent,
  RemoteCallReceiptEvent,
};
